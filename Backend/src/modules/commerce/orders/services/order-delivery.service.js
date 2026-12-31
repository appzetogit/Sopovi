import { deliveryMilestone, riderAssigned } from '../../shared/notificationCopy.js';
import { assertPickupOtp, pickupOtpAppliesTo } from './pickupOtp.service.js';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { deleteStoredFile, saveImageFile } from '../../../../services/storage.service.js';
import { Order } from '../models/order.model.js';
import { Seller } from '../../seller/models/seller.model.js';
import { OrderTransaction } from '../models/orderTransaction.model.js';
import { DeliveryPartner } from '../../delivery/models/deliveryPartner.model.js';
import { DeliveryWallet } from '../../delivery/models/deliveryWallet.model.js';
import { DeliveryCashLimit } from '../../admin/models/deliveryCashLimit.model.js';
import {
  ValidationError,
  ForbiddenError,
  NotFoundError,
} from '../../../../core/auth/errors.js';
import { buildPaginatedResult, buildPaginationOptions } from '../../../../utils/helpers.js';
import { logger } from '../../../../utils/logger.js';
import { getIO, rooms } from '../../../../config/socket.js';
import { getFirebaseDB } from '../../../../config/firebase.js';
import { fetchDrivingRoute } from '../utils/googleMaps.js';

import * as orderTransactionService from './orderTransaction.service.js';
import * as dispatchService from './order-dispatch.service.js';
import * as paymentService from './order-payment.service.js';

import {
  buildOrderIdentityFilter,
  emitDeliveryDropOtpToUser,
  enqueueOrderEvent,
  generateFourDigitDeliveryOtp,
  haversineKm,
  notifyOwnerSafely,
  notifyOwnersSafely,
  partnerHasActiveDelivery,
  pushStatusHistory,
  sanitizeOrderForDeliveryPartner,
  TERMINAL_ORDER_STATUSES,
  isStatusAdvance,
  withoutDeliveryPhotos,
} from './order.helpers.js';
const DELIVERY_ORDER_BASE_SELECT = [
  '_id',
  'order_id',
  'orderId',
  'userId',
  'sellerId',
  'deliveryAddress',
  'customerName',
  'customerPhone',
  'items',
  'pricing',
  'payment',
  'orderStatus',
  'dispatch',
  'deliveryState',
  'note',
  'deliveryInstructions',
  'createdAt',
  'updatedAt',
  'riderEarning',
  'tripDistanceKm',
  'tripDurationMins',
  'lastRiderLocation',
  'deliveryFleet',
  'ratings'
].join(' ');

const DELIVERY_USER_POPULATE = {
  path: 'userId',
  select: 'name phone email',
};

const DELIVERY_SELLER_POPULATE = {
  path: 'sellerId',
  // The image fields let the rider visually identify the premises at pickup. All four
  // are included because the seller model carries two separate pairs and onboarding
  // does not consistently fill the same one: coverImage is the single hero (documented
  // as falling back to coverImages[0]), and galleryImages/menuImages are distinct
  // arrays. Selecting only one pair returns empty for sellers that filled the other.
  // phone/ownerPhone back the tap-to-call button; location gives the exact pin.
  select:
    'sellerName name phone ownerPhone location addressLine1 area city state pincode landmark profileImage coverImage coverImages galleryImages menuImages',
};

const DELIVERY_TRANSACTION_SELECT = 'orderId payment paymentMethod pricing amounts status';

function mergeTransactionIntoOrder(orderDoc, txDoc) {
  if (!txDoc) return orderDoc;
  return {
    ...orderDoc,
    paymentMethod: txDoc.payment?.method || txDoc.paymentMethod || orderDoc.paymentMethod,
    payment: txDoc.payment || orderDoc.payment,
    pricing: txDoc.pricing || orderDoc.pricing,
    amounts: txDoc.amounts || orderDoc.amounts,
    transactionStatus: txDoc.status || orderDoc.transactionStatus,
  };
}

function emitOrderUpdate(order, deliveryPartnerId) {
  try {
    const io = getIO();
    if (io) {
      const dv =
        order.deliveryVerification?.toObject?.() || order.deliveryVerification;
      const payload = {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        orderStatus: order.orderStatus,
        deliveryState: withoutDeliveryPhotos(order.deliveryState),
        deliveryVerification: dv,
      };
      // The rider's app keeps its own photos; the store and customer never get them.
      io.to(rooms.delivery(deliveryPartnerId)).emit(
        'order_status_update',
        { ...payload, deliveryState: order.deliveryState },
      );
      io.to(rooms.seller(order.sellerId)).emit(
        'order_status_update',
        payload,
      );
      io.to(rooms.user(order.userId)).emit('order_status_update', payload);
    }

    // Only send push notifications for key delivery milestones
    const status = order.orderStatus;
    if (!['picked_up', 'reached_drop', 'delivered'].includes(status)) return;

    const orderId = order._id.toString();
    const data = {
      type: 'order_status_update',
      orderId,
      orderMongoId: order._id?.toString?.() || '',
      orderStatus: status,
    };

    // Each person gets their own wording (the store used to get the customer's).
    void (async () => {
      const rider = deliveryPartnerId
        ? await DeliveryPartner.findById(deliveryPartnerId).select('name').lean().catch(() => null)
        : null;
      const copy = deliveryMilestone(order, status, { riderName: rider?.name });
      if (!copy) return;
      if (copy.customer) {
        // Visible banner (notification block) + data for deep-linking. Without the
        // notification block these key milestones stay silent when the app is backgrounded.
        await notifyOwnerSafely({ ownerType: 'USER', ownerId: order.userId }, { ...copy.customer, data });
      }
      if (copy.store) {
        await notifyOwnerSafely({ ownerType: 'SELLER', ownerId: order.sellerId }, { ...copy.store, data });
      }
      if (copy.rider && deliveryPartnerId) {
        await notifyOwnerSafely(
          { ownerType: 'DELIVERY_PARTNER', ownerId: deliveryPartnerId },
          {
            ...copy.rider,
            data: {
              ...data,
              type: status === 'delivered' ? 'order_completed' : 'order_status_update',
              paymentMethod: order.payment?.method || order.paymentMethod,
              amountCollected: String(order.pricing?.total || order.amounts?.totalCustomerPaid || 0),
            },
          },
        );
      }
    })();
  } catch (error) {
    logger.error(`Error emitting delivery order update: ${error?.message || error}`);
  }
}



// Lazy wrapper to avoid circular ESM init race condition
async function syncRazorpayQrPayment(orderDoc) {
  return paymentService.syncRazorpayQrPayment(orderDoc);
}




/** Order statuses a rider is still working on. */
const RIDER_IN_PROGRESS_STATUSES = [
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'reached_pickup',
  'picked_up',
  'reached_drop',
];

/**
 * Every order a rider is carrying, oldest assignment first. Admins can put
 * several orders on one rider; automatic dispatch still gives one at a time.
 */
export async function listActiveOrdersDelivery(deliveryPartnerId) {
  if (!deliveryPartnerId) {
    throw new ValidationError('Delivery partner ID required');
  }

  const partnerId = new mongoose.Types.ObjectId(deliveryPartnerId);
  const orders = await Order.find({
    'dispatch.deliveryPartnerId': partnerId,
    'dispatch.status': 'accepted',
    orderStatus: { $in: RIDER_IN_PROGRESS_STATUSES },
  })
    .select(DELIVERY_ORDER_BASE_SELECT)
    .populate(DELIVERY_SELLER_POPULATE)
    .populate({ path: 'userId', select: 'name phone' })
    .sort({ 'dispatch.acceptedAt': 1, createdAt: 1 })
    .limit(20)
    .lean();

  if (!orders.length) return [];

  const txRows = await OrderTransaction.find({ orderId: { $in: orders.map((o) => o._id) } })
    .select(DELIVERY_TRANSACTION_SELECT)
    .lean();
  const txByOrder = new Map(txRows.map((tx) => [String(tx.orderId), tx]));

  return Promise.all(orders.map(async (order) => ({
    ...sanitizeOrderForDeliveryPartner(mergeTransactionIntoOrder(order, txByOrder.get(String(order._id)) || null)),
    // So the app still asks for the store's code after a restart.
    pickupOtpRequired: await pickupOtpAppliesTo(order),
  })));
}

/** The rider's first active order; kept for apps that show one order at a time. */
export async function getCurrentTripDelivery(deliveryPartnerId) {
  const orders = await listActiveOrdersDelivery(deliveryPartnerId);
  return orders[0] || null;
}

export async function listOrdersAvailableDelivery(deliveryPartnerId, query) {
  const { page, limit, skip } = buildPaginationOptions(query);
  const partnerId = new mongoose.Types.ObjectId(deliveryPartnerId);
  const hasActiveDelivery = await partnerHasActiveDelivery(deliveryPartnerId);

  const filter = hasActiveDelivery
    ? {
        'dispatch.deliveryPartnerId': partnerId,
        'dispatch.status': 'accepted',
        orderStatus: { $nin: TERMINAL_ORDER_STATUSES },
      }
    : {
        $or: [
          {
            'dispatch.status': 'unassigned',
            'dispatch.offeredTo': {
              $not: {
                $elemMatch: {
                  partnerId,
                  action: 'deassigned',
                },
              },
            },
            orderStatus: { $in: ['confirmed', 'preparing', 'ready_for_pickup'] },
            fulfilmentMode: { $ne: 'standard' },
          },
          {
            'dispatch.deliveryPartnerId': partnerId,
            'dispatch.status': { $in: ['assigned', 'accepted'] },
            orderStatus: { $nin: TERMINAL_ORDER_STATUSES },
          },
        ],
      };

  // For idle partners, pull a wider candidate set then proximity-filter in memory.
  // Avoids returning another city's orders that the poll hydrate could lock into the modal.
  const queryLimit = hasActiveDelivery ? limit : Math.max(limit * 5, 50);

  const docs = await Order.find(filter)
    .select(DELIVERY_ORDER_BASE_SELECT)
    .sort({ createdAt: -1 })
    .limit(queryLimit)
    .populate(DELIVERY_USER_POPULATE)
    .populate(DELIVERY_SELLER_POPULATE)
    .lean();

  const orderIds = docs.map((doc) => doc?._id).filter(Boolean);
  const txRows = orderIds.length
    ? await OrderTransaction.find({ orderId: { $in: orderIds } })
        .select(DELIVERY_TRANSACTION_SELECT)
        .lean()
    : [];
  const txByOrderId = new Map(txRows.map((tx) => [String(tx.orderId), tx]));

  let enriched = docs.map((doc) =>
    sanitizeOrderForDeliveryPartner(
      mergeTransactionIntoOrder(doc, txByOrderId.get(String(doc._id)) || null),
    ),
  );

  if (!hasActiveDelivery) {
    const partner = await DeliveryPartner.findById(partnerId)
      .select('lastLat lastLng lastLocationAt')
      .lean();

    const MAX_OFFER_KM = 20; // slightly wider than dispatch radius (15km)
    const partnerLat = partner?.lastLat;
    const partnerLng = partner?.lastLng;
    const hasPartnerGps =
      partnerLat != null &&
      partnerLng != null &&
      Number.isFinite(Number(partnerLat)) &&
      Number.isFinite(Number(partnerLng));

    const withMeta = enriched.map((order) => {
      const assignedToMe = Boolean(
        order?.dispatch?.deliveryPartnerId &&
          String(order.dispatch.deliveryPartnerId) === String(partnerId),
      );

      const offeredToMe = Array.isArray(order?.dispatch?.offeredTo)
        ? order.dispatch.offeredTo.some(
            (entry) => String(entry?.partnerId) === String(partnerId),
          )
        : false;

      let distanceKm = null;
      const coords = order?.sellerId?.location?.coordinates;
      if (hasPartnerGps && Array.isArray(coords) && coords.length >= 2) {
        const [rLng, rLat] = coords;
        const d = haversineKm(
          Number(partnerLat),
          Number(partnerLng),
          Number(rLat),
          Number(rLng),
        );
        if (Number.isFinite(d)) distanceKm = d;
      }

      return { order, assignedToMe, offeredToMe, distanceKm };
    });

    const kept = withMeta.filter(({ assignedToMe, offeredToMe, distanceKm }) => {
      if (assignedToMe) return true;

      // No partner GPS: only show orders already offered to this rider (safe vs global leak).
      if (!hasPartnerGps) return offeredToMe;

      // Missing/unresolvable seller coords: same offered-only rule.
      if (distanceKm == null) return offeredToMe;

      if (distanceKm <= MAX_OFFER_KM) return true;

      // Already offered to this rider: allow a small GPS-drift buffer, else drop.
      return offeredToMe && distanceKm <= MAX_OFFER_KM * 1.5;
    });

    // Rank the list so consumers that take its head (reconnect recovery, poll
    // hydrate in the rider app) surface the order this rider was actually
    // offered — not just the newest order in range, which could sit at a
    // different location than the offer the rider is expecting.
    kept.sort((a, b) => {
      if (a.assignedToMe !== b.assignedToMe) return a.assignedToMe ? -1 : 1;
      if (a.offeredToMe !== b.offeredToMe) return a.offeredToMe ? -1 : 1;
      const da = a.distanceKm == null ? Infinity : a.distanceKm;
      const db = b.distanceKm == null ? Infinity : b.distanceKm;
      return da - db;
    });

    // Surface the rider → seller distance already computed for filtering. The socket
    // offer (new_order_available) carries pickupDistanceKm, so REST must too — otherwise a
    // rider polling (or opening the app fresh) sees the earning without the travel distance.
    enriched = kept.map(({ order, distanceKm }) => ({
      ...order,
      pickupDistanceKm:
        distanceKm == null ? null : Number(Number(distanceKm).toFixed(2)),
    }));
  }

  const total = enriched.length;
  const paged = hasActiveDelivery
    ? enriched.slice(0, limit)
    : enriched.slice(skip, skip + limit);

  return buildPaginatedResult({ docs: paged, total, page, limit });
}

/**
 * Rejects an accept when the rider is already at their cash ceiling.
 *
 * Dispatch skips over-limit riders, but an offer sent a moment BEFORE they crossed
 * the line is still sitting on their phone — and a client-side block would be
 * trivially bypassed anyway. This is the authoritative check.
 *
 * Prepaid orders are unaffected: they add nothing to the rider's float.
 *
 * A limit of 0 means no limit, matching the schema default, so installs that never
 * configured this are untouched.
 */
export async function assertCashLimitAllows(deliveryPartnerId, order) {
  const method = String(order?.payment?.method || order?.paymentMethod || '').toLowerCase();
  if (method !== 'cash' && method !== 'razorpay_qr') return;

  const [settings, wallet] = await Promise.all([
    DeliveryCashLimit.findOne({ isActive: true }).select('deliveryCashLimit').lean(),
    DeliveryWallet.findOne({ deliveryPartnerId }).select('cashInHand').lean(),
  ]);

  const limit = Number(settings?.deliveryCashLimit) || 0;
  if (limit <= 0) return;

  const inHand = Number(wallet?.cashInHand) || 0;
  if (inHand >= limit) {
    throw new ValidationError(
      `You are holding ₹${inHand} in cash, which is at your ₹${limit} limit. ` +
        'Deposit your cash to keep accepting cash orders.',
    );
  }
}

export async function acceptOrderDelivery(orderId, deliveryPartnerId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError('Order id required');

  const partnerId = new mongoose.Types.ObjectId(deliveryPartnerId);
  const now = new Date();
  const acceptedStatuses = ['created', 'confirmed', 'preparing', 'ready_for_pickup', 'picked_up'];
  const cancellableStatuses = [
    'cancelled_by_user',
    'cancelled_by_seller',
    'cancelled_by_admin',
  ];

  const alreadyOnTrip = await partnerHasActiveDelivery(deliveryPartnerId);
  if (alreadyOnTrip) {
    const existingActive = await Order.findOne({
      'dispatch.deliveryPartnerId': partnerId,
      'dispatch.status': 'accepted',
      orderStatus: { $nin: TERMINAL_ORDER_STATUSES },
    })
      .select('_id order_id orderId')
      .lean();

    const activeOrderKey = String(existingActive?._id || '');
    const requestedOrder = await Order.findOne(identity).select('_id').lean();
    const requestedOrderKey = String(requestedOrder?._id || '');

    if (activeOrderKey && requestedOrderKey && activeOrderKey === requestedOrderKey) {
      const acceptedOrder = await Order.findOne(identity).populate('sellerId userId');
      return acceptedOrder ? sanitizeOrderForDeliveryPartner(acceptedOrder) : null;
    }

    throw new ValidationError(
      'You already have an active delivery. Complete it before accepting another order.',
    );
  }

  const statusHistoryEntry = {
    byRole: 'DELIVERY_PARTNER',
    byId: partnerId,
    from: 'dispatchable',
    to: 'accepted',
    note: 'Delivery partner accepted order',
    at: now,
  };

  // Refuse before claiming the order, not after: a rider who is already at their
  // cash ceiling must not end up holding a cash trip they cannot be given.
  {
    const pending = await Order.findOne(identity)
      .select('payment paymentMethod')
      .lean();
    if (pending) await assertCashLimitAllows(partnerId, pending);
  }

  const order = await Order.findOneAndUpdate(
    {
      ...identity,
      orderStatus: { $in: acceptedStatuses },
      // Shop orders go by courier; a rider can never take one.
      fulfilmentMode: { $ne: 'standard' },
      $or: [
        {
          'dispatch.status': 'unassigned',
          'dispatch.offeredTo': {
            $not: {
              $elemMatch: {
                partnerId,
                action: 'deassigned',
              },
            },
          },
        },
        {
          'dispatch.status': 'assigned',
          'dispatch.deliveryPartnerId': partnerId,
        },
      ],
    },
    {
      $set: {
        'dispatch.deliveryPartnerId': partnerId,
        'dispatch.status': 'accepted',
        'dispatch.assignedAt': now,
        'dispatch.acceptedAt': now,
      },
      $push: {
        statusHistory: statusHistoryEntry,
      },
    },
    { new: true },
  ).populate('sellerId userId');

  if (!order) {
    const existing = await Order.findOne(identity)
      .select('orderStatus dispatch')
      .lean();

    if (!existing) throw new NotFoundError('Order not found');
    if (cancellableStatuses.includes(existing.orderStatus)) {
      throw new ValidationError('Order was cancelled');
    }
    if (existing.orderStatus === 'delivered') {
      throw new ValidationError('Order already delivered');
    }
    if (!acceptedStatuses.includes(existing.orderStatus)) {
      throw new ValidationError('Order not ready for delivery assignment');
    }
    if (
      existing.dispatch?.status === 'accepted' &&
      String(existing.dispatch?.deliveryPartnerId || '') === String(deliveryPartnerId)
    ) {
      const acceptedOrder = await Order.findOne(identity)
        .populate('sellerId userId');
      return acceptedOrder
        ? sanitizeOrderForDeliveryPartner(acceptedOrder)
        : null;
    }
    if (
      existing.dispatch?.status === 'accepted' &&
      String(existing.dispatch?.deliveryPartnerId || '') !== String(deliveryPartnerId)
    ) {
      throw new ForbiddenError('Order already accepted by another partner');
    }

    throw new ValidationError('Order is no longer available to accept');
  }

  const responseOrder = sanitizeOrderForDeliveryPartner(order);
  void runDeliveryAcceptedEffects(order, deliveryPartnerId);
  return responseOrder;
}

/**
 * Everything that follows an order landing on a rider, whether the rider
 * accepted an offer or an admin assigned it: live tracking, the payment
 * record, withdrawing the offer from other riders, and telling the customer
 * and the store. `order` must have sellerId and userId populated.
 */
export async function runDeliveryAcceptedEffects(order, deliveryPartnerId, { assignedByAdmin = false } = {}) {
  try {
    const rest = order.sellerId;
    const userLoc = order.deliveryAddress?.location?.coordinates;
    const restLoc = rest?.location?.coordinates;

    if (restLoc?.[0] && userLoc?.[0]) {
      const route = await fetchDrivingRoute(
        { lat: restLoc[1], lng: restLoc[0] },
        { lat: userLoc[1], lng: userLoc[0] },
      );
      const polyline = route.polyline || '';

      if (route.distanceKm != null) {
        const tripDurationMins =
          route.durationSeconds != null
            ? Math.ceil(route.durationSeconds / 60)
            : null;
        Order.updateOne(
          { _id: order._id },
          {
            $set: {
              tripDistanceKm: route.distanceKm,
              tripDurationMins,
              'pricing.roadDistanceKm': route.distanceKm,
              'pricing.roadDurationMins': tripDurationMins,
            },
          },
        ).catch(() => {});
      }

      const db = getFirebaseDB();
      if (db) {
        const orderRef = db.ref(`active_orders/${order._id.toString()}`);
        await orderRef
          .set({
            polyline,
            lat: restLoc[1],
            lng: restLoc[0],
            boy_lat: restLoc[1],
            boy_lng: restLoc[0],
            seller_lat: restLoc[1],
            seller_lng: restLoc[0],
            customer_lat: userLoc[1],
            customer_lng: userLoc[0],
            status: 'accepted',
            last_updated: Date.now(),
          })
          .catch((error) =>
            logger.error(`Firebase orderRef set error: ${error.message}`),
          );
      }
    }
  } catch (error) {
    logger.error(
      `Error initializing Firebase order tracking: ${error?.message || error}`,
    );
  }

  try {
    await orderTransactionService.updateTransactionRider(order._id, deliveryPartnerId);
  } catch (error) {
    logger.error(
      `Error updating delivery rider transaction for ${order._id}: ${
        error?.message || error
      }`,
    );
  }

  // Everyone who was offered this order and did not win it. Deduped: a partner
  // can appear once per re-offer round, and pushing the same withdrawal three
  // times is just noise.
  const winner = deliveryPartnerId.toString();
  const losingPartnerIds = [
    ...new Set(
      (order.dispatch?.offeredTo || [])
        .map((offer) => offer.partnerId?.toString?.())
        .filter((pid) => pid && pid !== winner),
    ),
  ];

  const claimedPayload = {
    orderId: order._id.toString(),
    orderMongoId: order._id?.toString?.(),
    claimedBy: winner,
  };

  try {
    const io = getIO();
    if (io) {
      const payload = {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        orderStatus: order.orderStatus,
        dispatchStatus: order.dispatch?.status,
      };
      io.to(rooms.delivery(deliveryPartnerId)).emit('order_status_update', payload);
      io.to(rooms.seller(order.sellerId)).emit('order_status_update', payload);
      io.to(rooms.user(order.userId)).emit('order_status_update', payload);

      for (const pid of losingPartnerIds) {
        io.to(rooms.delivery(pid)).emit('order_claimed', claimedPayload);
      }
      logger.info(
        `[DeliveryDispatch] Broadcast order_claimed to ${losingPartnerIds.length} other partners for order ${order._id.toString()}`,
      );
    }

    // The socket emit above only reaches riders whose app is open and connected.
    // The offer itself is delivered by a data-only push that the app raises as a
    // full-screen alert from its background isolate, so the rider most likely to
    // still be staring at a dead offer is exactly the one the socket cannot reach.
    // Withdraw over the same transport the offer arrived on.
    if (losingPartnerIds.length > 0) {
      try {
        await notifyOwnersSafely(
          losingPartnerIds.map((pid) => ({
            ownerType: 'DELIVERY_PARTNER',
            ownerId: pid,
          })),
          {
            title: 'Order taken',
            body: 'Another partner accepted this order.',
            // Data-only, like the offer: this must dismiss a UI, never add one.
            dataOnly: true,
            data: {
              type: 'order_taken',
              orderId: order._id.toString(),
              orderMongoId: order._id?.toString?.() || '',
            },
          },
        );
      } catch (err) {
        logger.warn(
          `order_taken push failed for order ${order._id}: ${err.message}`,
        );
      }
    }

    const riderDoc = await DeliveryPartner.findById(deliveryPartnerId).select('name').lean().catch(() => null);
    const assignedCopy = riderAssigned(order, { riderName: riderDoc?.name });
    const acceptedData = {
      type: 'delivery_accepted',
      orderId: order._id.toString(),
      orderMongoId: order._id?.toString?.() || '',
      dispatchStatus: order.dispatch?.status,
      link: '/orders',
    };
    await notifyOwnerSafely({ ownerType: 'USER', ownerId: order.userId }, { ...assignedCopy.customer, data: acceptedData });
    await notifyOwnerSafely({ ownerType: 'SELLER', ownerId: order.sellerId }, { ...assignedCopy.store, data: acceptedData });
    if (!assignedByAdmin) {
      await notifyOwnerSafely({ ownerType: 'DELIVERY_PARTNER', ownerId: deliveryPartnerId }, { ...assignedCopy.rider, data: acceptedData });
    }
  } catch (error) {
    logger.error(
      `Error notifying delivery acceptance for ${order._id}: ${
        error?.message || error
      }`,
    );
  }

  enqueueOrderEvent('delivery_accepted', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    deliveryPartnerId,
    dispatchStatus: order.dispatch?.status,
    orderStatus: order.orderStatus,
    assignedByAdmin,
  });
}

export async function rejectOrderDelivery(orderId, deliveryPartnerId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError('Order id required');

  const order = await Order.findOne(identity).select('+deliveryOtp');
  if (!order) throw new NotFoundError('Order not found');
  if (order.dispatch.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()) {
    throw new ForbiddenError('Not your order');
  }

  // Only an order that hasn't been collected may be rejected. Without this a rider could
  // pick the food up and then reject: the order was re-dispatched to someone else while
  // rider #1 still held it, and every earnings/cash aggregation keyed on
  // dispatch.deliveryPartnerId lost the order — including the COD cash he was carrying.
  if (Boolean(order.deliveryState?.pickedUpAt) ||
      ['picked_up', 'reached_drop', 'delivered'].includes(String(order.orderStatus || ''))) {
    throw new ValidationError(
      'This order has already been picked up and cannot be rejected. Use emergency reassignment instead.'
    );
  }
  if (TERMINAL_ORDER_STATUSES.includes(String(order.orderStatus || ''))) {
    throw new ValidationError('This order is already closed');
  }

  const offer = order.dispatch.offeredTo.find(
    (item) =>
      String(item.partnerId) === String(deliveryPartnerId) &&
      item.action === 'offered',
  );
  if (offer) offer.action = 'rejected';

  order.dispatch.status = 'unassigned';
  order.dispatch.deliveryPartnerId = undefined;
  order.dispatch.assignedAt = undefined;
  order.dispatch.acceptedAt = undefined;
  pushStatusHistory(order, {
    byRole: 'DELIVERY_PARTNER',
    byId: deliveryPartnerId,
    from: 'assigned',
    to: 'unassigned',
    note: 'Rejected',
  });
  await order.save();

  enqueueOrderEvent('delivery_rejected', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    deliveryPartnerId,
  });

  void dispatchService
    .tryAutoAssign(order._id)
    .catch((error) =>
      logger.error(`SmartDispatch: Auto-assign after reject failed: ${error.message}`),
    );

  return order.toObject();
}

export async function confirmReachedPickupDelivery(orderId, deliveryPartnerId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError('Order id required');

  const order = await Order.findOne(identity).select('+deliveryOtp');
  if (!order) throw new NotFoundError('Order not found');
  if (
    order.dispatch?.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()
  ) {
    throw new ForbiddenError('Not your order');
  }
  if (order.orderStatus === 'delivered') {
    throw new ValidationError('Order already delivered');
  }

  const forRider = async () => ({ ...sanitizeOrderForDeliveryPartner(order), pickupOtpRequired: await pickupOtpAppliesTo(order) });

  const currentPhase = order.deliveryState?.currentPhase || '';
  const currentStatus = order.deliveryState?.status || '';
  if (currentPhase === 'at_pickup' || currentStatus === 'reached_pickup') {
    return forRider();
  }

  const from = currentStatus || currentPhase || order.orderStatus;
  order.deliveryState = {
    ...(order.deliveryState?.toObject?.() || order.deliveryState || {}),
    currentPhase: 'at_pickup',
    status: 'reached_pickup',
    reachedPickupAt: order.deliveryState?.reachedPickupAt || new Date(),
  };
  pushStatusHistory(order, {
    byRole: 'DELIVERY_PARTNER',
    byId: deliveryPartnerId,
    from,
    to: 'reached_pickup',
    note: 'Reached pickup location',
  });
  await order.save();

  emitOrderUpdate(order, deliveryPartnerId);

  try {
    const seller = await Seller.findById(order.sellerId)
      .select('sellerName')
      .lean();
    const partner = await DeliveryPartner.findById(deliveryPartnerId)
      .select('name')
      .lean();

    await notifyOwnersSafely(
      [{ ownerType: 'SELLER', ownerId: order.sellerId }],
      {
        title: 'Rider arrived!',
        body: `${partner?.name || 'The delivery partner'} has arrived at ${
          seller?.sellerName || 'your seller'
        } to pick up Order .`,
        // #${order._id.toString()}
        data: {
          type: 'rider_arrived',
          // orderId: String(order._id.toString()),
          orderMongoId: String(order._id),
          partnerName: partner?.name || '',
        },
      },
    );
  } catch (error) {
    logger.error(
      `Error notifying seller about rider arrival for ${order._id}: ${
        error?.message || error
      }`,
    );
  }

  enqueueOrderEvent('reached_pickup', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    deliveryPartnerId,
    orderStatus: order.orderStatus,
    deliveryPhase: order.deliveryState?.currentPhase,
    deliveryStatus: order.deliveryState?.status,
  });
  return forRider();
}

export async function confirmPickupDelivery(orderId, deliveryPartnerId, billImageUrl, otp) {
  const identity = buildOrderIdentityFilter(orderId);
  const order = await Order.findOne(identity).select('+deliveryOtp');
  if (!order) throw new NotFoundError('Order not found');
  if (
    order.dispatch?.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()
  ) {
    throw new ForbiddenError('Not your order');
  }

  const from = order.orderStatus;
  const nextStatus = 'picked_up';
  if (!isStatusAdvance(from, nextStatus)) {
      throw new ValidationError(`Order is already at status '${from}'. Cannot re-mark as '${nextStatus}'.`);
  }
  await assertPickupOtp(order, otp);
  order.orderStatus = nextStatus;
  order.deliveryState = {
    ...(order.deliveryState?.toObject?.() || order.deliveryState || {}),
    currentPhase: 'en_route_to_delivery',
    status: 'picked_up',
    pickedUpAt: new Date(),
    billImageUrl,
  };

  // Pre-generate handover OTP so user can see it as soon as food is on the way
  const existingOtp = String(order.deliveryOtp || '').trim();
  if (!existingOtp) {
    order.deliveryOtp = generateFourDigitDeliveryOtp();
    order.deliveryVerification = {
      ...(order.deliveryVerification?.toObject?.() ||
        order.deliveryVerification ||
        {}),
      dropOtp: { required: true, verified: false },
    };
  }

  emitDeliveryDropOtpToUser(order, String(order.deliveryOtp || "").trim());

  pushStatusHistory(order, {
    byRole: 'DELIVERY_PARTNER',
    byId: deliveryPartnerId,
    from,
    to: 'picked_up',
    note: 'Order picked up',
  });
  await order.save();

  emitOrderUpdate(order, deliveryPartnerId);
  enqueueOrderEvent('picked_up', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    deliveryPartnerId,
    billImageUrl: billImageUrl || null,
  });
  // Not the raw order: it holds the customer's handover code.
  return sanitizeOrderForDeliveryPartner(order);
}

export async function confirmReachedDropDelivery(orderId, deliveryPartnerId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError('Order id required');

  const order = await Order.findOne(identity).select('+deliveryOtp');
  if (!order) throw new NotFoundError('Order not found');
  if (
    order.dispatch?.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()
  ) {
    throw new ForbiddenError('Not your order');
  }

  if (order.deliveryVerification?.dropOtp?.verified) {
    emitOrderUpdate(order, deliveryPartnerId);
    return sanitizeOrderForDeliveryPartner(order);
  }

  const alreadyAtDrop =
    order.deliveryState?.currentPhase === 'at_drop' ||
    order.deliveryState?.status === 'reached_drop';
  const fromPhase =
    order.deliveryState?.status ||
    order.deliveryState?.currentPhase ||
    order.orderStatus ||
    '';

  // Never regenerate an OTP the customer may already be displaying. It is issued at
  // pickup (getDropOtpUser exposes it from 'picked_up' onwards), so re-rolling it here
  // invalidated the code the customer reads out — the rider then got "Invalid OTP".
  const existingOtp = String(order.deliveryOtp || '').trim();
  if (!existingOtp) {
    order.deliveryOtp = generateFourDigitDeliveryOtp();
  }
  // Arm the OTP gate at drop regardless (early-return above covers already-verified).
  order.deliveryVerification = {
    ...(order.deliveryVerification?.toObject?.() ||
      order.deliveryVerification ||
      {}),
    dropOtp: { required: true, verified: false },
  };

  // Field by field: rewriting the whole object would undo a photo upload saved meanwhile.
  order.set({
    'deliveryState.currentPhase': 'at_drop',
    'deliveryState.status': 'reached_drop',
    'deliveryState.reachedDropAt': order.deliveryState?.reachedDropAt || new Date(),
  });

  if (!alreadyAtDrop) {
    pushStatusHistory(order, {
      byRole: 'DELIVERY_PARTNER',
      byId: deliveryPartnerId,
      from: fromPhase,
      to: 'reached_drop',
      note: 'Reached drop location',
    });
  }

  await order.save();

  emitDeliveryDropOtpToUser(order, String(order.deliveryOtp || '').trim());
  emitOrderUpdate(order, deliveryPartnerId);
  enqueueOrderEvent('reached_drop', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    deliveryPartnerId,
    dropOtpRequired: order.deliveryVerification?.dropOtp?.required ?? true,
    dropOtpVerified: order.deliveryVerification?.dropOtp?.verified ?? false,
  });
  return sanitizeOrderForDeliveryPartner(order);
}

export async function verifyDropOtpDelivery(orderId, deliveryPartnerId, otp) {
  const identity = buildOrderIdentityFilter(orderId);
  const order = await Order.findOne(identity).select('+deliveryOtp');
  if (!order) throw new NotFoundError('Order not found');
  if (
    order.dispatch?.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()
  ) {
    throw new ForbiddenError('Not your order');
  }

  if (order.deliveryVerification?.dropOtp?.verified) {
    return { order: sanitizeOrderForDeliveryPartner(order) };
  }

  const otpStr = String(otp || '').trim();
  if (!otpStr) throw new ValidationError('OTP is required');

  if (!order.deliveryVerification?.dropOtp?.required) {
    throw new ValidationError(
      'OTP verification is not active for this order. Confirm reached drop first.',
    );
  }

  const expected = String(order.deliveryOtp || '').trim();
  if (!expected || expected !== otpStr) {
    throw new ValidationError(
      'Invalid OTP. Ask the customer for the code shown in their app.',
    );
  }

  if (!order.deliveryVerification) order.deliveryVerification = { dropOtp: {} };
  order.deliveryVerification.dropOtp.verified = true;
  order.markModified('deliveryVerification.dropOtp.verified');
  await order.save();

  emitOrderUpdate(order, deliveryPartnerId);
  enqueueOrderEvent('drop_otp_verified', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    deliveryPartnerId,
  });
  return { order: sanitizeOrderForDeliveryPartner(order) };
}

const DELIVERY_PHOTO_FOLDER = 'delivery/proof';
export const MAX_DELIVERY_PHOTOS = 5;

/** The photo's real type, read from its bytes: the type a phone sends may be missing or wrong. */
async function readPhotoType(file) {
  const format = await sharp(file.buffer).metadata().then((m) => m.format, () => null);
  if (format !== 'jpeg' && format !== 'png') {
    throw new ValidationError('Only JPEG and PNG images are allowed.');
  }
  return `image/${format}`;
}

/** Removes photo files that no order points at any more. Never throws. */
async function removeDeliveryPhotoFiles(urls = []) {
  await Promise.all(urls.map(async (url) => {
    const name = String(url || '').match(/\/delivery\/proof\/([\w.-]+)$/)?.[1];
    if (!name) return;
    await deleteStoredFile(`${DELIVERY_PHOTO_FOLDER}/${name}`)
      .catch((err) => logger.warn(`Old delivery photo ${name} not removed: ${err?.message || err}`));
  }));
}

function assertCanAddDeliveryPhotos(order, deliveryPartnerId) {
  if (!order) throw new NotFoundError('Order not found');
  if (order.dispatch?.deliveryPartnerId?.toString() !== String(deliveryPartnerId)) {
    throw new ForbiddenError('Not your order');
  }
  if (TERMINAL_ORDER_STATUSES.includes(order.orderStatus)) {
    throw new ValidationError('This order is already closed.');
  }
  if (order.deliveryState?.currentPhase !== 'at_drop') {
    throw new ValidationError('Confirm that you have reached the customer first.');
  }
}

/**
 * Saves the rider's photos of the products at the customer's door. The new set
 * replaces the old one, so an app that sends the same photos twice is harmless.
 */
export async function saveDeliveryPhotos(orderId, deliveryPartnerId, files = []) {
  const identity = buildOrderIdentityFilter(orderId);
  const loadOrder = () => (identity
    ? Order.findOne(identity).select('orderStatus dispatch.deliveryPartnerId deliveryState').lean()
    : null);
  const order = await loadOrder();
  assertCanAddDeliveryPhotos(order, deliveryPartnerId);

  if (!files.length) throw new ValidationError('Please add a photo of the products.');
  if (files.length > MAX_DELIVERY_PHOTOS) {
    throw new ValidationError(`You can upload up to ${MAX_DELIVERY_PHOTOS} photos.`);
  }
  // All are checked before any is written.
  const types = await Promise.all(files.map(readPhotoType));

  const results = await Promise.allSettled(
    files.map((file, i) => saveImageFile({ ...file, mimetype: types[i] }, DELIVERY_PHOTO_FOLDER)),
  );
  const photos = results.filter((r) => r.status === 'fulfilled').map((r) => r.value.url);

  let previous;
  try {
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;

    // Saving takes a moment, so the order is checked again as part of the write.
    previous = await Order.findOneAndUpdate(
      {
        _id: order._id,
        'dispatch.deliveryPartnerId': order.dispatch.deliveryPartnerId,
        orderStatus: { $nin: TERMINAL_ORDER_STATUSES },
        'deliveryState.currentPhase': 'at_drop',
      },
      { $set: { 'deliveryState.deliveryPhotos': photos, 'deliveryState.deliveryPhotosAt': new Date() } },
      { new: false },
    ).select('deliveryState').lean();
    if (!previous) {
      assertCanAddDeliveryPhotos(await loadOrder(), deliveryPartnerId);
      throw new ValidationError('The order just changed. Please try again.');
    }
  } catch (err) {
    await removeDeliveryPhotoFiles(photos);
    throw err;
  }

  await removeDeliveryPhotoFiles(previous.deliveryState?.deliveryPhotos);
  return photos;
}

/**
 * With REQUIRE_DELIVERY_PHOTO=true a rider cannot finish without a photo. Off
 * until riders have the app that takes them: the old one could finish nothing.
 */
function assertDeliveryPhotoTaken(order) {
  if (process.env.REQUIRE_DELIVERY_PHOTO === 'true' && !order.deliveryState?.deliveryPhotos?.length) {
    throw new ValidationError('Upload a photo of the products before completing delivery.');
  }
}

export async function completeDelivery(orderId, deliveryPartnerId, body = {}) {
  const identity = buildOrderIdentityFilter(orderId);
  const order = await Order.findOne(identity).select('+deliveryOtp');
  if (!order) throw new NotFoundError('Order not found');
  if (
    order.dispatch?.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()
  ) {
    throw new ForbiddenError('Not your order');
  }

  const { otp, ratings } = body;
  logger.info(`[DeliveryComplete] Attempting to complete order ${order._id} for partner ${deliveryPartnerId}. Status: ${order.orderStatus}`);

  // Pickup must have happened. dropOtp.required is only set at pickup/reached-drop, so
  // completing straight after accept skipped BOTH OTP guards below and still paid the
  // rider, credited totalDeliveries and marked COD collected — for food never collected.
  const hasPickedUp =
    Boolean(order.deliveryState?.pickedUpAt) ||
    ['picked_up', 'reached_drop'].includes(String(order.orderStatus || ''));
  if (!hasPickedUp) {
    throw new ValidationError('Confirm pickup before completing this delivery.');
  }

  if (
    otp &&
    order.deliveryVerification?.dropOtp?.required &&
    !order.deliveryVerification?.dropOtp?.verified
  ) {
    const orderWithSecret = await Order.findById(order._id).select('+deliveryOtp');
    const expected = String(orderWithSecret?.deliveryOtp || '').trim();
    if (expected && expected === String(otp).trim()) {
      order.deliveryVerification.dropOtp.verified = true;
      order.markModified('deliveryVerification.dropOtp.verified');
      logger.info(`[DeliveryComplete] OTP verified during completion call for ${order._id}`);
    } else {
      throw new ValidationError('Invalid handover OTP provided.');
    }
  }

  if (
    order.deliveryVerification?.dropOtp?.required &&
    !order.deliveryVerification?.dropOtp?.verified &&
    !otp
  ) {
    throw new ValidationError(
      'Customer handover OTP is required. Verify the OTP from the customer before completing delivery.',
    );
  }

  assertDeliveryPhotoTaken(order);

  const from = order.orderStatus;
  const nextStatus = 'delivered';
  if (!isStatusAdvance(from, nextStatus)) {
      logger.warn(`[DeliveryComplete] Status advance check failed for ${order._id}. Current: ${from}`);
      throw new ValidationError(`Order is already at status '${from}'. Cannot re-mark as '${nextStatus}'.`);
  }
  
  const tx = await OrderTransaction.findOne({ orderId: order._id }).lean();
  const prevPayStatus = String(tx?.payment?.status || order?.payment?.status || 'unpaid').toLowerCase();
  const payMethod = String(tx?.payment?.method || order?.payment?.method || order?.paymentMethod || 'cash').toLowerCase();

  logger.info(`[DeliveryComplete] Order ${order._id} payment: ${payMethod}, status: ${prevPayStatus}`);

  if (payMethod === 'razorpay_qr') {
    const syncedPayment = await syncRazorpayQrPayment(order);
    if (String(syncedPayment?.status || '').toLowerCase() !== 'paid') {
      throw new ValidationError('QR payment not verified yet');
    }
  }

  order.orderStatus = 'delivered';
  // Field by field: rewriting the whole object would undo a photo upload saved meanwhile.
  order.set({
    'deliveryState.currentPhase': 'delivered',
    'deliveryState.status': 'delivered',
    'deliveryState.deliveredAt': new Date(),
  });

  if (ratings) {
    order.ratings = {
      ...(order.ratings?.toObject?.() || order.ratings || {}),
      ...ratings,
    };
  }

  pushStatusHistory(order, {
    byRole: 'DELIVERY_PARTNER',
    byId: deliveryPartnerId,
    from,
    to: 'delivered',
    note: 'Delivery completed successfully',
  });

  // Mark payment as paid for COD orders upon delivery
  if (payMethod === 'cash' && order.payment && order.payment.status === 'cod_pending') {
    order.payment.status = 'paid';
    logger.info(`[DeliveryComplete] COD order ${order._id} marked as paid upon delivery.`);
  }

  await order.save();

  // Increment the rider's lifetime completed-delivery counter (best-effort).
  DeliveryPartner.updateOne(
    { _id: deliveryPartnerId },
    { $inc: { totalDeliveries: 1 } }
  ).catch((e) => logger.warn(`totalDeliveries increment failed: ${e?.message || e}`));

  // Referral reward: pays the rider who referred THIS rider, once they complete their
  // first delivery. Idempotent (unique index on referral log), never throws.
  import('../../delivery/services/deliveryReferral.service.js')
    .then(({ creditDeliveryReferralOnFirstDelivery }) =>
      creditDeliveryReferralOnFirstDelivery(String(deliveryPartnerId)),
    )
    .catch((e) => logger.warn(`referral credit hook failed: ${e?.message || e}`));

  // Customer cashback on the delivered order. Idempotent per order, never throws.
  import('../../user/services/cashback.service.js')
    .then(({ awardOrderCashback }) => awardOrderCashback(String(order._id)))
    .catch((e) => logger.warn(`cashback award hook failed: ${e?.message || e}`));

  const ledgerKind =
    payMethod === 'cash' && prevPayStatus === 'cod_pending'
      ? 'cod_marked_paid_on_delivery'
      : 'payment_snapshot_sync';

  await orderTransactionService.updateTransactionStatus(order._id, ledgerKind, {
    status: 'captured',
    recordedByRole: 'DELIVERY_PARTNER',
    recordedById: deliveryPartnerId,
    note: `Delivery completed. Prev status: ${prevPayStatus}`,
  });

  emitOrderUpdate(order, deliveryPartnerId);
  enqueueOrderEvent('delivery_completed', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    deliveryPartnerId,
    payMethod,
    prevPayStatus,
    paymentStatus: order.payment?.status,
  });
  return sanitizeOrderForDeliveryPartner(order);
}

export async function updateOrderStatusDelivery(orderId, deliveryPartnerId, orderStatus) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError('Order id required');

  const order = await Order.findOne(identity).select('+deliveryOtp');
  if (!order) throw new NotFoundError('Order not found');
  if (order.dispatch.deliveryPartnerId?.toString() !== deliveryPartnerId.toString()) {
    throw new ForbiddenError('Not your order');
  }

  const from = order.orderStatus;
  if (!isStatusAdvance(from, orderStatus)) {
      throw new ValidationError(`Current order status '${from}' is further ahead than '${orderStatus}'. Order cannot be moved backwards.`);
  }
  if (orderStatus === 'delivered') assertDeliveryPhotoTaken(order);
  order.orderStatus = orderStatus;
  pushStatusHistory(order, {
    byRole: 'DELIVERY_PARTNER',
    byId: deliveryPartnerId,
    from,
    to: orderStatus,
  });
  await order.save();

  enqueueOrderEvent('delivery_status_updated', {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    deliveryPartnerId,
    from,
    to: orderStatus,
  });
  return order.toObject();
}


/**
 * Driving route from the rider's current position to the next stop, for the active-trip map.
 *
 * `target` picks the destination; when omitted it is inferred from the trip phase — the
 * seller before pickup, the customer after. `orderId` accepts either the display id or
 * the Mongo _id. Returns empty-but-valid fields rather than throwing when Directions has
 * nothing to give, so the client can degrade instead of erroring.
 */
async function loadOrderForRoute(orderId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError('Order id required');

  const order = await Order.findOne(identity)
    .select('userId dispatch deliveryState deliveryAddress sellerId lastRiderLocation orderStatus')
    .populate('sellerId', 'location addressLine1 sellerName')
    // Deliberately NOT populating dispatch.deliveryPartnerId: the rider ownership
    // check below compares it with String(), which a populated document would turn
    // into "[object Object]" and reject every rider. computeOrderRoute looks the
    // partner up separately, and only when it needs a fallback origin.
    .lean();
  if (!order) throw new NotFoundError('Order not found');
  return order;
}

export async function getOrderRouteForDelivery(orderId, deliveryPartnerId, query = {}) {
  const order = await loadOrderForRoute(orderId);

  if (String(order.dispatch?.deliveryPartnerId || '') !== String(deliveryPartnerId)) {
    throw new ForbiddenError('Not your order');
  }

  return computeOrderRoute(order, query);
}

/**
 * Customer-facing twin of the rider's route endpoint.
 *
 * The tracking map previously drew the RTDB polyline, which is computed ONCE at
 * accept time as seller→customer and never re-cut. So before pickup it drew a
 * route the rider isn't on, and after pickup it never followed them. The rider app
 * looks correct precisely because it calls the route endpoint with a live origin,
 * so this gives the customer the same thing.
 *
 * Unlike the rider's version this ignores any client lat/lng and always uses the
 * rider's server-side last known position. Letting the customer pass arbitrary
 * coordinates would make this an open Directions proxy billed to us, and would
 * leak nothing useful anyway — they want the rider's route, not their own.
 */
export async function getOrderRouteForUser(orderId, userId, query = {}) {
  const order = await loadOrderForRoute(orderId);

  if (String(order.userId || '') !== String(userId)) {
    throw new ForbiddenError('Not your order');
  }

  return computeOrderRoute(order, { target: query?.target });
}

async function computeOrderRoute(order, query = {}) {
  // Origin: the rider's live position from the query, else their last known ping.
  const qLat = Number(query.lat);
  const qLng = Number(query.lng);
  const hasQueryOrigin = Number.isFinite(qLat) && Number.isFinite(qLng);
  const lastCoords = order.lastRiderLocation?.coordinates;
  let origin = hasQueryOrigin
    ? { lat: qLat, lng: qLng }
    : Array.isArray(lastCoords) && lastCoords.length >= 2
      ? { lat: Number(lastCoords[1]), lng: Number(lastCoords[0]) }
      : null;

  // Fall back to the partner's own last known position.
  //
  // order.lastRiderLocation is only written when the rider emits a socket
  // location-update FOR THIS ORDER, which before pickup has usually not happened
  // yet. The rider app never noticed because it passes its live coordinates in the
  // query; the customer app cannot, so every pre-pickup call returned an empty
  // polyline in ~15ms without ever reaching Directions — no line on the map.
  // The partner's lastLat/lastLng is refreshed by the availability ping regardless
  // of any order, so it is the right fallback.
  if (!origin) {
    const partnerId = order.dispatch?.deliveryPartnerId;
    if (partnerId) {
      const partner = await DeliveryPartner.findById(partnerId)
        .select('lastLat lastLng')
        .lean();
      const pLat = Number(partner?.lastLat);
      const pLng = Number(partner?.lastLng);
      if (Number.isFinite(pLat) && Number.isFinite(pLng)) {
        origin = { lat: pLat, lng: pLng };
      }
    }
  }

  const pickedUp =
    Boolean(order.deliveryState?.pickedUpAt) ||
    ['picked_up', 'reached_drop'].includes(String(order.orderStatus || ''));
  const target = ['seller', 'customer'].includes(String(query.target || ''))
    ? String(query.target)
    : pickedUp
      ? 'customer'
      : 'seller';

  const restCoords = order.sellerId?.location?.coordinates;
  const custCoords = order.deliveryAddress?.location?.coordinates;
  const pick = target === 'customer' ? custCoords : restCoords;
  const destination =
    Array.isArray(pick) && pick.length >= 2
      ? { lat: Number(pick[1]), lng: Number(pick[0]) }
      : null;

  const empty = {
    polyline: '',
    distanceMeters: null,
    distanceKm: null,
    durationSeconds: null,
    durationMins: null,
    target,
    origin,
    destination,
  };
  if (!origin || !destination) return empty;

  const route = await fetchDrivingRoute(origin, destination);
  const durationSeconds = Number.isFinite(Number(route?.durationSeconds))
    ? Number(route.durationSeconds)
    : null;

  return {
    polyline: route?.polyline || '',
    distanceMeters: route?.distanceMeters ?? null,
    distanceKm: route?.distanceKm ?? null,
    durationSeconds,
    durationMins: durationSeconds != null ? Math.max(1, Math.ceil(durationSeconds / 60)) : null,
    target,
    origin,
    destination,
  };
}
