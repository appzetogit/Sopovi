import {
  orderPlacedForCustomer,
  statusForCustomer,
  statusForStore,
  statusForRider,
  deliveredBySupport,
  cancelledByCustomer,
  orderNo,
} from '../../shared/notificationCopy.js';
import mongoose from 'mongoose';
import { Order, DispatchSettings } from '../models/order.model.js';
// import { paymentSnapshotFromOrder } from './orderPaymentLedger.service.js';
import { logger } from '../../../../utils/logger.js';
import { cancelHyperlocalOrderIfAny, hasActiveHyperlocal } from '../../delivery/services/shipping/shadowfaxFlash.service.js';
import { User } from '../../../../core/users/user.model.js';
import { Product } from '../../admin/models/product.model.js';
import { orderFulfilmentModeFilter } from '../../admin/validators/adminPanel.validator.js';
import { Seller } from '../../seller/models/seller.model.js';
import { DeliveryPartner } from '../../delivery/models/deliveryPartner.model.js';
import { Zone } from '../../admin/models/zone.model.js';
import { ValidationError, ForbiddenError, NotFoundError } from '../../../../core/auth/errors.js';
import { reserveStockForItems, releaseReservations, restoreOrderStock } from './inventory.service.js';
import { channelForMode } from '../../shared/channels.js';
import { findZoneForPoint, readAddressPoint } from '../../shared/zoneServiceability.js';
import { buildPaginationOptions, buildPaginatedResult } from '../../../../utils/helpers.js';
import { Offer } from '../../admin/models/offer.model.js';
import { OfferUsage } from '../../admin/models/offerUsage.model.js';
import { DeliveryCommissionRule } from '../../admin/models/deliveryCommissionRule.model.js';
import { SellerCommission } from '../../admin/models/sellerCommission.model.js';
import { BusinessSettings } from '../../admin/models/businessSettings.model.js';
import { OrderTransaction } from '../models/orderTransaction.model.js';
import { audited } from '../../../../core/audit/audit.service.js';
import { ReturnRequest } from '../models/returnRequest.model.js';
import { SupportTicket } from '../../user/models/supportTicket.model.js';
import { config } from '../../../../config/env.js';
import {
    createRazorpayOrder,
    verifyPaymentSignature,
    getRazorpayKeyId,
    isRazorpayConfigured,
    initiateRazorpayRefund,
    fetchRazorpayPayment
} from '../helpers/razorpay.helper.js';
import { cashOnDeliveryEnabled, onlinePaymentsEnabled } from '../../../../core/payments/paymentSwitches.js';
import { getIO, rooms } from '../../../../config/socket.js';
import { addOrderJob } from '../../../../queues/producers/order.producer.js';
import { fetchPolyline } from '../utils/googleMaps.js';
import { getFirebaseDB } from '../../../../config/firebase.js';
import * as orderTransactionService from './orderTransaction.service.js';
import * as userWalletService from '../../user/services/userWallet.service.js';
import {
  applyCheckoutShare,
  calculateOrderPricing,
  calculateRiderEarning,
  estimateDeliveryPromiseMinutes,
  getDeliveryDistanceKm,
  loadActiveFeeSettings,
  loadSellerForOrdering,
  assertSellerOpenForOrdering,
} from './order-pricing.service.js';
import { claimFirstOrder, releaseFirstOrderClaim, releaseFirstOrderClaimIfVoid, recordPaymentFingerprint } from './firstOrderGuard.service.js';
import { normalizeDeliveryAddress } from '../../shared/geo.utils.js';
import * as dispatchService from './order-dispatch.service.js';
import * as deliveryService from './order-delivery.service.js';
import * as paymentService from './order-payment.service.js';
import {
  enqueueOrderEvent,
  haversineKm,
  generateFourDigitDeliveryOtp,
  sanitizeOrderForExternal,
  sanitizeOrderForDeliveryPartner,
  emitDeliveryDropOtpToUser,
  notifyOwnersSafely,
  notifyOwnerSafely,
  buildOrderIdentityFilter,
  toGeoPoint,
  pushStatusHistory,
  normalizeOrderForClient,
  applyAggregateRating,
  buildDeliverySocketPayload,
  notifySellerNewOrder,
  canExposeOrderToSeller,
  isStatusAdvance,
  STATUS_PRIORITY,
} from './order.helpers.js';
import { getShippingProvider, getShippingProviderFor } from '../../delivery/services/shipping/index.js';
import { orderDimensions, orderWeightGrams, parseDimensionsOverride, parseWeightOverride } from './shipmentWeight.js';




const COMMISSION_CACHE_MS = 10 * 1000;
let commissionRulesCache = null;
let commissionRulesLoadedAt = 0;
const ORDER_ACCEPTANCE_WINDOW_SECONDS = 240;

function normalizeAcceptanceWindowSeconds(minutes) {
  const numeric = Number(minutes);
  if (!Number.isFinite(numeric)) return ORDER_ACCEPTANCE_WINDOW_SECONDS;
  const roundedMinutes = Math.round(numeric);
  if (roundedMinutes < 1 || roundedMinutes > 20) return ORDER_ACCEPTANCE_WINDOW_SECONDS;
  return roundedMinutes * 60;
}

async function getOrderAcceptanceWindowSeconds() {
  try {
    const settings = await BusinessSettings.findOne()
      .select('orderAcceptanceTimeMinutes')
      .lean();
    return normalizeAcceptanceWindowSeconds(settings?.orderAcceptanceTimeMinutes);
  } catch (err) {
    logger.warn(`Failed to load order acceptance setting: ${err?.message || err}`);
    return ORDER_ACCEPTANCE_WINDOW_SECONDS;
  }
}

const PENDING_PAYMENT_TTL_MS = 30 * 60 * 1000;

function isAwaitingOnlinePaymentMethod(paymentMethod) {
  const method = String(paymentMethod || "").toLowerCase();
  return method === "razorpay" || method === "card";
}

export async function incrementCouponUsageForOrder(order, userId) {
  const couponCode = order?.pricing?.couponCode
    ? String(order.pricing.couponCode).trim().toUpperCase()
    : "";
  if (!couponCode) return;
  // A stored code with no applied discount means the coupon was rejected at
  // pricing time — don't consume the user's/offer's usage allowance for it.
  if (!(Number(order?.pricing?.discount) > 0)) return;

  try {
    const offer = await Offer.findOne({ couponCode }).lean();
    if (offer) {
      // Conditional increment so concurrent orders cannot push usedCount past usageLimit.
      const incrementResult = await Offer.updateOne(
        {
          _id: offer._id,
          $or: [
            { usageLimit: { $in: [0, null] } },
            { usageLimit: { $exists: false } },
            { $expr: { $lt: [{ $ifNull: ["$usedCount", 0] }, "$usageLimit"] } },
          ],
        },
        { $inc: { usedCount: 1 } },
      );
      if (incrementResult.modifiedCount === 0 && Number(offer.usageLimit) > 0) {
        // Payment is already processed at this point, so honor the discount but flag the overflow.
        logger.warn(
          `Coupon ${couponCode} reached usage limit before increment for order ${order?._id}; discount honored.`,
        );
      }
      await OfferUsage.updateOne(
        { offerId: offer._id, userId: toObjectId(userId, "User ID") },
        { $inc: { count: 1 }, $set: { lastUsedAt: new Date() } },
        { upsert: true },
      );
    }
  } catch (err) {
    logger.error(`Coupon usage update failed: ${err.message}`);
  }
}

export async function deletePendingPaymentOrder(orderLike) {
  if (!orderLike?._id) return false;
  if (String(orderLike.orderStatus || "").toLowerCase() !== "pending_payment") return false;

  const payStatus = String(orderLike.payment?.status || "").toLowerCase();
  if (payStatus === "paid" || payStatus === "refunded") return false;

  // An abandoned payment must not hold units forever. Restocked before the
  // delete, since the order rows are what say how much to give back.
  await restoreOrderStock(orderLike);

  await Promise.all([
    SupportTicket.updateMany(
      { orderId: orderLike._id },
      { $set: { orderId: null } },
    ),
    OrderTransaction.deleteOne({
      $or: [
        { orderId: orderLike._id },
        { orderReadableId: String(orderLike._id.toString()) },
      ],
    }),
    Order.deleteOne({ _id: orderLike._id }),
  ]);

  // Part of a split checkout: give back this order's coins, and once none of
  // the checkout's orders are left, close the checkout and return the rest.
  if (orderLike.checkoutId) {
    try {
      const { returnRedeemedCoins, reverseRedemption } = await import('../../coins/services/coin.service.js');
      if (Number(orderLike.coinsUsed) > 0) {
        await returnRedeemedCoins({
          redemptionId: orderLike.checkoutId,
          coins: orderLike.coinsUsed,
          refId: `order:${orderLike._id}`,
          note: 'Payment not completed',
        });
      }
      const left = await Order.countDocuments({ checkoutId: orderLike.checkoutId });
      if (left === 0) {
        const { Checkout } = await import('../models/checkout.model.js');
        await Checkout.updateOne(
          { _id: orderLike.checkoutId, 'payment.status': { $ne: 'paid' } },
          { $set: { status: 'cancelled', 'payment.status': 'failed' } },
        );
        await reverseRedemption(orderLike.checkoutId, { note: 'Payment not completed' });
      }
    } catch (err) {
      logger.error(`Returning coins for abandoned order ${orderLike._id} failed: ${err?.message || err}`);
    }
  }
  return true;
}

let lastExpiredCleanupAt = 0;
const EXPIRE_CLEANUP_INTERVAL_MS = 60_000;

/**
 * Confirms the address being delivered to is somewhere the seller serves.
 *
 * Nothing checked this before: the client detected a zone once, at whatever
 * location the customer happened to be standing in, and passed the id down with
 * the order. Picking a different saved address at checkout never re-ran the
 * detection, so an order could be placed to an address outside the zone
 * entirely -- and outside a delivery radius is exactly where a quick-commerce
 * promise stops being deliverable.
 *
 * Returns the verified zone so the order stores what the server resolved rather
 * than what the client claimed.
 */
async function resolveServiceableZone(seller, deliveryAddress) {
  const point = readAddressPoint(deliveryAddress);
  // Addresses saved before coordinates were captured cannot be tested. Refusing
  // them would block real customers over missing data they never entered.
  if (!point) return null;

  const zone = await findZoneForPoint(point.lat, point.lng);
  if (!zone) {
    throw new ValidationError("We don't deliver to this address yet");
  }

  const sellerZoneId = seller?.zoneId ? String(seller.zoneId) : '';
  if (sellerZoneId && sellerZoneId !== String(zone._id)) {
    throw new ValidationError('This seller does not deliver to the selected address');
  }

  return zone;
}

async function expireStalePendingPaymentOrders() {
  const now = Date.now();
  if (now - lastExpiredCleanupAt < EXPIRE_CLEANUP_INTERVAL_MS) return;
  lastExpiredCleanupAt = now;

  const cutoff = new Date(Date.now() - PENDING_PAYMENT_TTL_MS);
  const stale = await Order.find({
    orderStatus: "pending_payment",
    // 'failed' covers orders rejected by payment amount verification.
    "payment.status": { $in: ["created", "pending", "failed"] },
    createdAt: { $lte: cutoff },
  })
    .select("_id orderStatus payment stockReservedAt stockRestoredAt checkoutId coinsUsed")
    .lean();

  for (const doc of stale) {
    try {
      await deletePendingPaymentOrder(doc);
    } catch (err) {
      logger.warn(
        `expireStalePendingPaymentOrders cleanup failed for ${doc._id}: ${err?.message || err}`,
      );
    }
  }
}

/**
 * Only Quick orders race a clock: a store that does not answer within minutes
 * is cancelled so the customer can order elsewhere. A Shop (courier) order
 * waits on the store however long it takes; the store is reminded instead
 * (shopOrderReminders.service.js).
 */
export const hasAcceptanceDeadline = (fulfilmentMode) => String(fulfilmentMode || "quick") !== "standard";

/** What a store picks when it rejects an order, as the customer is told it. */
export const SELLER_REJECT_REASONS = {
  out_of_stock: "Out of stock",
  size_unavailable: "Size not available",
  cannot_ship: "Can't ship to this address",
  other: "Other",
};

function buildAcceptanceDeadline(date = new Date(), windowSeconds = ORDER_ACCEPTANCE_WINDOW_SECONDS) {
  const seconds = Number(windowSeconds);
  return new Date(date.getTime() + (Number.isFinite(seconds) && seconds > 0 ? seconds : ORDER_ACCEPTANCE_WINDOW_SECONDS) * 1000);
}

function buildCancellationRefundDescription(order, cancelledBy = 'system') {
  const orderReadableId = order?.order_id || order?._id;
  switch (String(cancelledBy || '').toLowerCase()) {
    case 'user':
      return `Refund for cancelled order #${orderReadableId}`;
    case 'seller':
      return `Refund for order #${orderReadableId} cancelled by seller`;
    case 'admin':
      return `Refund for order #${orderReadableId} cancelled by admin`;
    case 'auto_cancel':
    case 'timeout':
    case 'system':
      return `Refund for order #${orderReadableId} auto-cancelled by system`;
    default:
      return `Refund for cancelled order #${orderReadableId}`;
  }
}

/** The refund line a customer is told when a store or support cancels a paid order. */
function cancellationRefundDetail(order) {
  const status = String(order?.payment?.status || '').toLowerCase();
  if (status !== 'paid' && status !== 'refunded') return '';
  const amount = `₹${order.pricing?.total}`;
  const method = String(order.payment?.method || '').toLowerCase();
  if (method === 'wallet') return ` ${amount} has been credited back to your wallet.`;
  if (method === 'razorpay') return ` Your refund of ${amount} is being processed and will reach your original payment method in 5-7 working days.`;
  return '';
}

/**
 * `partial` (returns): refunds `refundAmount` without marking the whole payment
 * refunded, gives back `coinsToReturn` coins instead of all spent, and keys the
 * coin / wallet credits by `refKey` so each return refunds once.
 */
export async function applyCancellationRefund(order, { cancelledBy = 'system', refundAmount, refundTo, partial = false, refKey, coinsToReturn, description } = {}) {
  if (!order?.payment) {
    return { attempted: false, processed: false, reason: 'missing_payment' };
  }

  const paymentMethod = String(order.payment?.method || 'cash').toLowerCase();
  const paymentStatus = String(order.payment?.status || 'cod_pending').toLowerCase();
  const refundStatus = String(order.payment?.refund?.status || 'none').toLowerCase();
  const amount = Number(refundAmount ?? order?.pricing?.total ?? order?.payment?.amountDue ?? 0);

  if (!Number.isFinite(amount) || amount <= 0) {
    return { attempted: false, processed: false, reason: 'invalid_amount' };
  }

  // A partial refund adds to what was refunded and leaves the payment 'paid'.
  const markRefund = (extra) => {
    if (!partial) order.payment.status = 'refunded';
    const before = partial ? Number(order.payment.refund?.amount) || 0 : 0;
    order.payment.refund = { ...extra, amount: before + amount, processedAt: new Date() };
  };

  // Coins spent on this order come back whatever the payment method. A split
  // checkout spent them once under the checkout's id, so only this order's
  // share is returned; keyed to the order, so a second cancel path returns nothing.
  const coinsBack = partial ? Number(coinsToReturn) || 0 : order.coinsUsed;
  if (coinsBack > 0) {
    try {
      const { returnRedeemedCoins } = await import('../../coins/services/coin.service.js');
      await returnRedeemedCoins({
        redemptionId: order.checkoutId || order._id,
        coins: coinsBack,
        refId: refKey ? `${refKey}:coins` : `order:${order._id}`,
        note: `Order #${order.order_id || order._id} cancelled`,
      });
    } catch (coinErr) {
      logger.error(`Coin return failed for cancelled order ${order._id}: ${coinErr?.message || coinErr}`);
    }
  }

  // A refund to coins, when asked for: credited in full, of which the redeem
  // percentage (80% by default) can be spent.
  if (refundTo === 'coins' && paymentStatus === 'paid') {
    try {
      const { creditCoins } = await import('../../coins/services/coin.service.js');
      await creditCoins({
        userId: order.userId,
        amount: Math.round(amount),
        source: 'refund',
        refId: refKey || `ref-${order._id}`,
        note: description || `Refund for cancelled order #${order.order_id || order._id}`,
      });
      markRefund({ status: 'processed', method: 'coins' });
      return { attempted: true, processed: true, method: 'coins' };
    } catch (coinRefundErr) {
      logger.error(`Coin refund failed for order ${order._id}: ${coinRefundErr?.message || coinRefundErr}`);
    }
  }

  if (paymentMethod === 'cash' || paymentMethod === 'cod') {
    return { attempted: false, processed: false, reason: 'cash_payment' };
  }

  if (!partial && (paymentStatus === 'refunded' || refundStatus === 'processed')) {
    return { attempted: false, processed: true, reason: 'already_refunded', method: paymentMethod };
  }

  if (paymentStatus !== 'paid') {
    return { attempted: false, processed: false, reason: `payment_status_${paymentStatus || 'unknown'}`, method: paymentMethod };
  }

  if (paymentMethod === 'razorpay') {
    const paymentId = String(order.payment?.razorpay?.paymentId || '').trim();
    if (!paymentId) {
      order.payment.refund = {
        status: 'failed',
        amount,
      };
      return { attempted: true, processed: false, reason: 'missing_razorpay_payment_id', method: paymentMethod };
    }

    const refundResult = await initiateRazorpayRefund(paymentId, amount);
    if (refundResult.success) {
      markRefund({ status: 'processed', refundId: refundResult.refundId });
      return { attempted: true, processed: true, method: paymentMethod, refundId: refundResult.refundId };
    }

    order.payment.refund = {
      status: 'failed',
      amount,
    };
    return {
      attempted: true,
      processed: false,
      reason: refundResult.error || 'razorpay_refund_failed',
      method: paymentMethod,
    };
  }

  if (paymentMethod === 'wallet') {
    await userWalletService.refundWalletBalance(
      order.userId,
      amount,
      description || buildCancellationRefundDescription(order, cancelledBy),
      { orderId: refKey || order._id, cancelledBy }
    );
    markRefund({ status: 'processed' });
    return { attempted: true, processed: true, method: paymentMethod };
  }

  return { attempted: false, processed: false, reason: `unsupported_method_${paymentMethod}`, method: paymentMethod };
}

async function expireUnacceptedOrders(filter = {}) {
  const now = new Date();
  const baseFilter = {
    orderStatus: { $in: ["created", "confirmed"] },
    acceptanceDeadlineAt: { $ne: null, $lte: now },
    ...filter,
    fulfilmentMode: { $ne: "standard" },
  };

  const docs = await Order.find(baseFilter).select("_id orderStatus").lean();
  if (!docs.length) return 0;

  for (const doc of docs) {
    const from = String(doc.orderStatus || "created");
    const updated = await Order.findOneAndUpdate(
      {
        _id: doc._id,
        orderStatus: { $in: ["created", "confirmed"] },
        acceptanceDeadlineAt: { $ne: null, $lte: now },
        fulfilmentMode: { $ne: "standard" },
      },
      {
        $set: {
          orderStatus: "cancelled_by_seller",
          note: "Not accepted by seller",
        },
        $push: {
          statusHistory: {
            at: now,
            byRole: "SYSTEM",
            from,
            to: "cancelled_by_seller",
            note: "Not accepted by seller",
          },
        },
      },
      { new: true },
    );

    if (!updated) continue;

    await cancelHyperlocalOrderIfAny(updated, "Not accepted by the store", "Seller");
    await restoreOrderStock(updated);

    try {
      await applyCancellationRefund(updated, { cancelledBy: 'auto_cancel' });
      await updated.save();
    } catch (err) {
      logger.warn(`expireUnacceptedOrders refund failed for ${updated._id}: ${err?.message || err}`);
    }

    try {
      const io = getIO();
      if (io) {
        const payload = {
          orderMongoId: updated._id?.toString?.(),
          orderId: updated._id.toString(),
          orderStatus: updated.orderStatus,
          note: "Not accepted by seller",
          message: "Order was not accepted by store in time.",
        };
        io.to(rooms.user(updated.userId)).emit("order_status_update", payload);
        io.to(rooms.seller(updated.sellerId)).emit("order_status_update", payload);
      }
    } catch (err) {
      logger.warn(`expireUnacceptedOrders socket emit failed: ${err?.message || err}`);
    }
  }

  return docs.length;
}

export async function expireUnacceptedOrderById(orderMongoId) {
  if (!orderMongoId || !mongoose.Types.ObjectId.isValid(String(orderMongoId))) {
    return 0;
  }
  return expireUnacceptedOrders({ _id: new mongoose.Types.ObjectId(String(orderMongoId)) });
}

async function getActiveCommissionRules() {
  const now = Date.now();
  if (
    commissionRulesCache &&
    now - commissionRulesLoadedAt < COMMISSION_CACHE_MS
  ) {
    return commissionRulesCache;
  }
  const list = await DeliveryCommissionRule.find({
    status: { $ne: false },
  }).lean();
  commissionRulesCache = list || [];
  commissionRulesLoadedAt = now;
  return commissionRulesCache;
}

// 🗑️ Moved to orderTransaction.service.js to centralize finance logic.


// Rider earnings use deliveryBoyBasePay / deliveryBoyPerKm from admin fee ranges (see order-pricing.service.js).

/** Append-only order_payments row; never blocks main flow on failure */
// 🗑️ Deprecated in favor of OrderTransaction system.

// ----- Settings -----
export async function getDispatchSettings() {
  return dispatchService.getDispatchSettings();
}

export async function updateDispatchSettings(patch, adminId) {
  return dispatchService.updateDispatchSettings(patch, adminId);
}

// ----- Calculate (validation + return pricing from payload) -----
export async function calculateOrder(userId, dto) {
  const at = dto.scheduledAt ? new Date(dto.scheduledAt) : new Date();
  return calculateOrderPricing(userId, dto, {
    at: Number.isNaN(at.getTime()) ? new Date() : at,
  });
}

// Helper to safely convert string to ObjectId or throw ValidationError (400)
function toObjectId(id, fieldName = 'ID') {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (typeof id !== 'string' || !/^[0-9a-fA-F]{24}$/.test(id)) {
    throw new ValidationError(`Invalid ${fieldName} format`);
  }
  return new mongoose.Types.ObjectId(id);
}

// ----- Create order -----
/**
 * Places one store's order.
 *
 * `options.checkout` makes it one of several orders placed together by a
 * split checkout. The checkout owns the money: the order carries its share of
 * the checkout's coupon and coins, never creates its own payment, and unless
 * it is cash on delivery it waits in pending_payment until the checkout is
 * paid and releases it (releasePaidOrder).
 */
export async function createOrder(userId, dto, options = {}) {
  const checkout = options.checkout || null;
  try {
    const sellerId = toObjectId(dto.sellerId, 'Seller ID');
    const seller = await loadSellerForOrdering(sellerId);

    const orderAt = dto.scheduledAt ? new Date(dto.scheduledAt) : new Date();
    if (dto.scheduledAt && Number.isNaN(orderAt.getTime())) {
      throw new ValidationError('Invalid scheduled time');
    }
    assertSellerOpenForOrdering(seller, orderAt, checkout?.fulfilmentMode || dto.fulfilmentMode || "quick");

    const settings = await getDispatchSettings();
    const dispatchMode = settings.dispatchMode;

    const deliveryAddress = normalizeDeliveryAddress({
      label: dto.address?.label || "Home",
      name: dto.address?.name || dto.address?.fullName || dto.customerName || "",
      fullName: dto.address?.fullName || dto.address?.name || dto.customerName || "",
      street: dto.address?.street || "",
      additionalDetails: dto.address?.additionalDetails || "",
      city: dto.address?.city || "",
      state: dto.address?.state || "",
      zipCode: dto.address?.zipCode || "",
      phone: dto.address?.phone || "",
      ...(dto.address || {}),
    });

    // Without coordinates the row cannot be written at all: the 2dsphere index
    // on the address rejects a Point with no position, and the driver's error
    // ("Can't extract geo keys") reaches the customer as a failed checkout with
    // no idea what to fix. Catching it here also stops an unlocatable address
    // slipping past the serviceability test, which cannot judge what it cannot
    // place.
    if (!readAddressPoint(deliveryAddress)) {
      throw new ValidationError(
        'This address has no location saved. Please re-select it on the map.',
      );
    }

    // Zones bound rider delivery only; a Shop (courier) order ships anywhere.
    const serviceableZone =
      (checkout?.fulfilmentMode || dto.fulfilmentMode || "quick") === "quick"
        ? await resolveServiceableZone(seller, deliveryAddress)
        : null;

    const paymentMethod =
      dto.paymentMethod === "card" ? "razorpay" : dto.paymentMethod;
    // COD was hard-disabled here. It is back on by default and kept behind a switch
    // so it can be turned off again without a deploy — everything downstream already
    // supports it (payment.status 'cod_pending' is the schema default, the seller
    // order-list filter and canExposeOrderToSeller both include 'cash', and rider
    // cash collection, deposits and cashInHand are all live).
    if (paymentMethod === "cash" && !(await cashOnDeliveryEnabled())) {
      throw new ValidationError("Cash on Delivery is no longer available. Please pay online.");
    }
    if (paymentMethod === "razorpay" && !(await onlinePaymentsEnabled())) {
      throw new ValidationError("Online payment is not available right now. Please choose Cash on Delivery.");
    }
    const isCash = paymentMethod === "cash";
    const isWallet = paymentMethod === "wallet";

    const pricingResult = await calculateOrderPricing(
      userId,
      {
        sellerId: String(sellerId),
        items: dto.items || [],
        deliveryAddress,
        couponCode: dto.pricing?.couponCode || undefined,
        deliveryMode: dto.deliveryMode || "basic",
        fulfilmentMode: checkout?.fulfilmentMode || dto.fulfilmentMode || "quick",
        deviceId: dto.deviceId,
      },
      { at: orderAt, seller, skipAvailabilityCheck: true, skipCoupons: Boolean(checkout) },
    );

    const resolvedItems = pricingResult.items || [];
    if (checkout) {
      const { gstRate } = await loadActiveFeeSettings();
      pricingResult.pricing = applyCheckoutShare(pricingResult.pricing, resolvedItems, {
        couponShare: checkout.couponShare,
        coinsDiscount: checkout.coinsDiscount,
        couponCode: checkout.couponCode,
        fallbackRate: Number(gstRate || 0),
      });
    }
    const normalizedPricing = {
      subtotal: Number(pricingResult.pricing?.subtotal) || 0,
      tax: Number(pricingResult.pricing?.tax) || 0,
      packagingFee: Number(pricingResult.pricing?.packagingFee) || 0,
      deliveryFee: Number(pricingResult.pricing?.deliveryFee) || 0,
      deliveryFeeGst: Number(pricingResult.pricing?.deliveryFeeGst) || 0,
      platformFee: Number(pricingResult.pricing?.platformFee) || 0,
      quickDeliveryFee: Number(pricingResult.pricing?.quickDeliveryFee) || 0,
      deliveryMode:
        pricingResult.pricing?.deliveryMode === "quick" || dto.deliveryMode === "quick"
          ? "quick"
          : "basic",
      discount: Number(pricingResult.pricing?.discount) || 0,
      couponCode: pricingResult.pricing?.couponCode
        ? String(pricingResult.pricing.couponCode).trim().toUpperCase()
        : null,
      total: Number(pricingResult.pricing?.total) || 0,
      coinsDiscount: Number(pricingResult.pricing?.coinsDiscount) || 0,
      currency: String(pricingResult.pricing?.currency || "INR"),
      // Same road distance source as cart preview / delivery Rest→User.
      distanceKm: Number.isFinite(Number(pricingResult.pricing?.distanceKm))
        ? Number(pricingResult.pricing.distanceKm)
        : null,
      roadDistanceKm: Number.isFinite(Number(pricingResult.pricing?.roadDistanceKm))
        ? Number(pricingResult.pricing.roadDistanceKm)
        : null,
      straightLineDistanceKm: Number.isFinite(
        Number(pricingResult.pricing?.straightLineDistanceKm),
      )
        ? Number(pricingResult.pricing.straightLineDistanceKm)
        : null,
    };

    if (!Number.isFinite(normalizedPricing.total) || normalizedPricing.total <= 0) {
      throw new ValidationError("Order total must be greater than zero");
    }

    normalizedPricing.total = Math.round(normalizedPricing.total * 100) / 100;

    // Held for a checkout: the checkout takes the money and then releases it.
    const heldForCheckout = Boolean(checkout) && !isCash;
    const payment = {
      method: paymentMethod,
      status: isCash ? "cod_pending" : isWallet && !heldForCheckout ? "paid" : "created",
      amountDue: normalizedPricing.total || 0,
      razorpay: {},
      qr: {},
    };

    // Reuse pricing distance (already road-preferred) — do not call Directions again.
    let distanceKm = Number.isFinite(Number(normalizedPricing.distanceKm))
      ? Number(normalizedPricing.distanceKm)
      : await getDeliveryDistanceKm(seller, deliveryAddress);
    if (Number.isFinite(distanceKm)) {
      distanceKm = Number(distanceKm.toFixed(2));
    } else {
      distanceKm = null;
    }
    if (Number.isFinite(distanceKm)) {
      normalizedPricing.distanceKm = distanceKm;
      normalizedPricing.roadDistanceKm = distanceKm;
    }

    const feeSettings = await loadActiveFeeSettings();
    const riderEarning = calculateRiderEarning(feeSettings, distanceKm) || 0;
    
    // Calculate seller commission from subtotal
    let sellerCommission = 0;
    try {
      const snapshot = await orderTransactionService.getSellerCommissionSnapshot({
        pricing: normalizedPricing,
        sellerId: sellerId
      });
      sellerCommission = Number(snapshot?.commissionAmount) || 0;
    } catch (err) {
      logger.error(`Commission calculation failed for order: ${err.message}`);
    }

    normalizedPricing.sellerCommission = sellerCommission;

    // Provisional value; synced to the transaction's platformNetProfit (which also
    // accounts for the admin discount share) once the initial transaction is created.
    const platformProfit =
      (Number.isFinite(normalizedPricing.deliveryFee) ? normalizedPricing.deliveryFee : 0) +
      (Number.isFinite(normalizedPricing.deliveryFeeGst) ? normalizedPricing.deliveryFeeGst : 0) +
      (Number.isFinite(normalizedPricing.platformFee) ? normalizedPricing.platformFee : 0) +
      sellerCommission -
      riderEarning;

    const isAwaitingOnlinePayment = isAwaitingOnlinePaymentMethod(paymentMethod) || heldForCheckout;
    // A trusted seller's order is confirmed on arrival: no window, no timeout
    // job, and the rider hunt starts now rather than after somebody taps a
    // tablet. Orders still awaiting payment are never auto-confirmed -- money
    // first, always.
    const autoAccept = seller?.autoAcceptOrders === true && !isAwaitingOnlinePayment;
    const initialStatus = isAwaitingOnlinePayment
      ? "pending_payment"
      : autoAccept
        ? "confirmed"
        : "created";
    const acceptanceWindowSeconds = await getOrderAcceptanceWindowSeconds();

    // Snapshot the quick-delivery promise the customer was quoted, so the SLA
    // report measures against it: the checkout quote, else the same
    // packing-plus-ride estimate, else the store's advertised delivery time.
    // Standard orders are measured against shipment.etd instead.
    const orderFulfilmentMode = checkout?.fulfilmentMode || dto.fulfilmentMode || "quick";
    const promisedEtaMinutes =
      orderFulfilmentMode === "quick"
        ? [
          pricingResult.pricing?.deliveryPromiseMinutes,
          estimateDeliveryPromiseMinutes(distanceKm),
          seller?.estimatedDeliveryTimeMinutes,
        ].map(Number).find((n) => Number.isFinite(n) && n > 0) ?? null
        : null;

    const order = new Order({
      promisedEtaMinutes,
      userId: toObjectId(userId, 'User ID'),
      sellerId: sellerId,
      // Server-resolved zone wins over the client's: it is the one that was
      // actually tested against the delivery address.
      zoneId: serviceableZone?._id
        ? toObjectId(serviceableZone._id, 'Zone ID')
        : dto.zoneId
          ? toObjectId(dto.zoneId, 'Zone ID')
          : toObjectId(seller.zoneId, 'Seller Zone ID'),
      items: resolvedItems.map(item => ({
        ...item,
        itemId: toObjectId(item.itemId, 'Item ID')
      })),
      deliveryAddress,
      customerName: String(dto.customerName || deliveryAddress.fullName || ""),
      customerPhone: String(dto.customerPhone || deliveryAddress.phone || ""),
      pricing: normalizedPricing,
      payment,
      orderStatus: initialStatus,
      acceptanceWindowSeconds,
      // Only an order actually waiting on a seller carries a deadline. Leaving
      // one on an auto-confirmed order would let the timeout sweep cancel an
      // order nobody was waiting for.
      acceptanceDeadlineAt:
        initialStatus === "created" && hasAcceptanceDeadline(orderFulfilmentMode)
          ? buildAcceptanceDeadline(new Date(), acceptanceWindowSeconds)
          : null,
      awaitingSellerSince: initialStatus === "created" ? new Date() : null,
      dispatch: { modeAtCreation: dispatchMode, status: "unassigned" },
      statusHistory: [
        {
          at: new Date(),
          byRole: "SYSTEM",
          from: "",
          to: initialStatus,
          note: initialStatus === "pending_payment" ? "Order created, awaiting payment" : "Order placed",
        },
      ],
      note: String(dto.note || ""),
      deliveryInstructions: String(dto.deliveryInstructions || ""),
      deliveryFleet: String(dto.deliveryFleet || "standard"),
      scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : null,
      riderEarning: Number(riderEarning) || 0,
      platformProfit: Number(platformProfit) || 0,
      fulfilmentMode: orderFulfilmentMode,
      ...(checkout
        ? {
          checkoutId: checkout.checkoutId,
          orderGroupId: checkout.orderGroupId,
          coinsUsed: Number(checkout.coinsUsed) || 0,
          coinsDiscount: normalizedPricing.coinsDiscount,
        }
        : {}),
    });

    let razorpayPayload = null;

    if (paymentMethod === "razorpay" && isRazorpayConfigured() && !checkout) {
      const amountPaise = Math.round((normalizedPricing.total || 0) * 100);
      if (amountPaise < 100)
        throw new ValidationError("Amount too low for online payment");
      try {
        const rzOrder = await createRazorpayOrder(amountPaise, "INR", order._id.toString());
        razorpayPayload = {
          key: getRazorpayKeyId(),
          orderId: rzOrder.id,
          amount: rzOrder.amount,
          currency: rzOrder.currency || "INR",
        };
        payment.razorpay = { orderId: rzOrder.id, paymentId: "", signature: "" };
        payment.status = "created";
        // Update order payment state before saving
        order.payment = payment;
      } catch (err) {
        logger.error(`Razorpay order creation failed: ${err.message}`);
        throw new ValidationError(err?.message || "Payment gateway error");
      }
    }

    // Stock is claimed before the order exists, including for orders still
    // awaiting online payment: the units have to be held while the customer is
    // on the payment sheet, or two people pay for the same last unit. The
    // pending-payment cleanup gives them back.
    const reservation = await reserveStockForItems(resolvedItems, {
      channel: channelForMode(orderFulfilmentMode),
    });
    if (reservation.length > 0) {
      order.stockReservedAt = new Date();
      order.stockReservations = reservation;
    }

    // A single order's first-order offer: claimed once per person, atomically.
    const firstOrderClaimed = !checkout && Boolean(pricingResult.pricing?.appliedCoupon?.firstOrder);
    if (firstOrderClaimed) {
      try {
        await claimFirstOrder({ userId, deviceId: dto.deviceId, orderId: order._id, offerCode: pricingResult.pricing.appliedCoupon.code });
      } catch (err) {
        await releaseReservations(reservation);
        throw err;
      }
    }

    try {
      await order.save();
    } catch (err) {
      await releaseReservations(reservation);
      if (firstOrderClaimed) await releaseFirstOrderClaim({ orderId: order._id }).catch(() => {});
      throw err;
    }

    // Reseller link: credit the reseller whose link brought this customer (never blocks the order).
    if (dto.resellerRef) {
      const { attributeOrder } = await import("../../../../core/reseller/reseller.service.js");
      await attributeOrder(order, { resellerRef: dto.resellerRef, deviceId: dto.deviceId });
    }

    // An auto-confirmed order has nobody to wait for, so no timeout is armed;
    // nor does a Shop order, which waits on the store without one.
    if (!isAwaitingOnlinePayment && !autoAccept && hasAcceptanceDeadline(orderFulfilmentMode)) {
      void addOrderJob(
        {
          action: "ORDER_ACCEPTANCE_TIMEOUT_CHECK",
          orderMongoId: order._id?.toString?.(),
          orderId: order._id.toString(),
        },
        {
          delay: acceptanceWindowSeconds * 1000,
          removeOnComplete: true,
          removeOnFail: true,
          jobId: `order-accept-timeout-${order._id?.toString?.()}`,
        },
      ).catch((err) => {
        logger.warn(`Failed to enqueue acceptance timeout check: ${err?.message || err}`);
      });
    }

    if (isWallet && !heldForCheckout) {
      try {
        await userWalletService.deductWalletBalance(userId, order.pricing.total, `Payment for order #${order.order_id || order._id}`, { orderId: order._id });
      } catch (err) {
        await restoreOrderStock(order);
        await Order.deleteOne({ _id: order._id });
        throw err;
      }
    }

    // Phase 2: Create initial transaction after payment is confirmed (online) or immediately (cash/wallet).
    if (!isAwaitingOnlinePayment) {
      try {
        const transaction = await orderTransactionService.createInitialTransaction(order);
        if (transaction && Number.isFinite(Number(transaction.amounts?.platformNetProfit))) {
          order.platformProfit = Number(transaction.amounts.platformNetProfit);
          await Order.updateOne(
            { _id: order._id },
            { $set: { platformProfit: order.platformProfit } },
          );
        }
      } catch (err) {
        logger.error(`[CRITICAL] Initial transaction failed for order ${order._id}: ${err.message}`);
      }
    }

    // Realtime + push notifications.
    try {
      // Nothing is pushed for an order still awaiting online payment.
      //
      // That push fired the instant the order record was created — while the
      // customer was sitting on the Razorpay sheet actually paying. Telling
      // someone to complete a payment they are in the middle of completing is
      // pure interruption, and it landed mid-transaction where it is most
      // likely to make them abandon.
      //
      // The customer cannot miss this state either: they are in the app, on the
      // payment screen, and an abandoned order is already handled by
      // abandonOnlinePaymentOrder. A push adds nothing a screen they are
      // looking at does not already say.
      if (!isAwaitingOnlinePayment) {
        await notifyOwnersSafely([{ ownerType: "USER", ownerId: userId }], {
          ...orderPlacedForCustomer(order, seller),
          image: config.brand.notificationImage,
          data: {
            type: "order_created",
            orderId: String(order._id),
            orderMongoId: order._id.toString(),
            link: `/orders/${order._id.toString()}`,
          },
        });
      }

      if (!isAwaitingOnlinePayment) {
        await notifySellerNewOrder(order);
      }
    } catch (err) {
      logger.warn(`Notifications failed for order ${order._id}: ${err.message}`);
    }

    // A checkout counts its coupon once, not once per store.
    if (!isAwaitingOnlinePayment && !checkout) {
      await incrementCouponUsageForOrder(order, userId);
    }

    // Normally the rider hunt starts when the seller taps Accept. Auto-accepted
    // orders have no such moment, so it starts here -- and it starts now rather
    // than after picking, because the ride to the seller and the picking happen
    // at the same time. Waiting for one to finish before starting the other is
    // the difference between a promise in minutes and one in half-hours.
    //
    // Fire-and-forget, exactly as the accept path does it: a dispatch failure
    // must not fail an order the customer has already paid for.
    if (autoAccept) {
      void tryAutoAssign(order._id).catch((err) => {
        logger.warn(`Auto-dispatch failed for ${order._id}: ${err?.message || err}`);
      });
    }

    const saved = normalizeOrderForClient(order);
    return { order: saved, razorpay: razorpayPayload };
  } catch (err) {
    logger.error(`Order placement error: ${err.message}`, { stack: err.stack, userId, dto });
    if (err instanceof ValidationError || err instanceof ForbiddenError || err instanceof NotFoundError) {
      throw err;
    }
    // Transform system errors to Generic validation error with 500 logging
    throw new ValidationError(err.message || "Something went wrong while placing your order. Please try again.");
  }
}

/**
 * An order whose payment has just cleared goes live: paid, waiting on the
 * seller with the acceptance clock running, recorded in the ledger, and the
 * seller told. Used for a single order's Razorpay payment and for every order
 * of a split checkout once the checkout is paid.
 *
 * `countCoupon: false` when a checkout counts its coupon itself.
 */
export async function releasePaidOrder(order, {
  byRole = "SYSTEM",
  byId = null,
  razorpayPaymentId = "",
  razorpaySignature = "",
  note = "Payment verified, order confirmed",
  countCoupon = true,
} = {}) {
  order.payment.status = "paid";
  if (razorpayPaymentId) {
    order.payment.razorpay = {
      ...(order.payment.razorpay || {}),
      paymentId: razorpayPaymentId,
      signature: razorpaySignature,
    };
  }

  const from = order.orderStatus;
  const acceptanceWindowSeconds = await getOrderAcceptanceWindowSeconds();
  const timed = hasAcceptanceDeadline(order.fulfilmentMode);
  order.orderStatus = "created";
  order.acceptanceWindowSeconds = acceptanceWindowSeconds;
  order.acceptanceDeadlineAt = timed ? buildAcceptanceDeadline(new Date(), acceptanceWindowSeconds) : null;
  order.awaitingSellerSince = new Date();

  pushStatusHistory(order, { byRole, byId, from, to: "created", note });
  await order.save();
  if (timed) {
    void addOrderJob(
      {
        action: "ORDER_ACCEPTANCE_TIMEOUT_CHECK",
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
      },
      {
        delay: acceptanceWindowSeconds * 1000,
        removeOnComplete: true,
        removeOnFail: true,
        jobId: `order-accept-timeout-${order._id?.toString?.()}`,
      },
    ).catch((err) => {
      logger.warn(`Failed to enqueue acceptance timeout check: ${err?.message || err}`);
    });
  }

  try {
    const transaction = await orderTransactionService.createInitialTransaction(order);
    if (transaction && Number.isFinite(Number(transaction.amounts?.platformNetProfit))) {
      order.platformProfit = Number(transaction.amounts.platformNetProfit);
      await Order.updateOne(
        { _id: order._id },
        { $set: { platformProfit: order.platformProfit } },
      );
    }
  } catch (err) {
    logger.error(`[CRITICAL] Initial transaction failed for order ${order._id}: ${err.message}`);
  }

  if (countCoupon) {
    await incrementCouponUsageForOrder(order, order.userId);
  }

  if (razorpayPaymentId) {
    await orderTransactionService.updateTransactionStatus(order._id, 'captured', {
      status: 'captured',
      razorpayPaymentId,
      razorpaySignature,
      recordedByRole: byRole,
      recordedById: byId && mongoose.Types.ObjectId.isValid(String(byId)) ? new mongoose.Types.ObjectId(String(byId)) : null,
    });
  }

  await notifySellerNewOrder(order);
  return order;
}

// ----- Verify payment -----
export async function verifyPayment(userId, dto) {
  const identity = buildOrderIdentityFilter(dto.orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await Order.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  });
  if (!order) throw new NotFoundError("Order not found");
  if (order.payment.status === "paid")
    return { order: normalizeOrderForClient(order), payment: order.payment };

  if (String(dto.razorpayOrderId) !== String(order.payment?.razorpay?.orderId || "")) {
    throw new ValidationError("Payment verification failed");
  }

  const valid = verifyPaymentSignature(
    dto.razorpayOrderId,
    dto.razorpayPaymentId,
    dto.razorpaySignature,
  );
  if (!valid) throw new ValidationError("Payment verification failed");

  // Cross-check the actual captured payment against the order: correct Razorpay
  // order linkage, an acceptable status, and the exact amount in paise.
  // Fail closed — the webhook remains the recovery path for transient errors.
  let rzPayment;
  try {
    rzPayment = await fetchRazorpayPayment(dto.razorpayPaymentId);
  } catch (err) {
    logger.error(`Razorpay payment fetch failed for order ${order._id}: ${err?.message || err}`);
    throw new ValidationError("Payment verification failed. Please retry in a moment.");
  }
  const expectedPaise = Math.round((Number(order.pricing?.total) || 0) * 100);
  const paidPaise = Number(rzPayment?.amount);
  const rzStatus = String(rzPayment?.status || "").toLowerCase();
  if (
    String(rzPayment?.order_id || "") !== String(order.payment.razorpay.orderId) ||
    !["captured", "authorized"].includes(rzStatus) ||
    !Number.isFinite(paidPaise) ||
    paidPaise !== expectedPaise
  ) {
    order.payment.status = "failed";
    pushStatusHistory(order, {
      byRole: "SYSTEM",
      byId: null,
      from: order.orderStatus,
      to: order.orderStatus,
      note: `Payment rejected: amount/order mismatch (paid ${paidPaise} paise, expected ${expectedPaise} paise, status ${rzStatus})`,
    });
    await order.save();
    logger.error(
      `Payment amount mismatch for order ${order._id}: paid ${paidPaise} paise, expected ${expectedPaise} paise, rz order ${rzPayment?.order_id}, status ${rzStatus}`,
    );
    throw new ValidationError("Payment verification failed");
  }

  // The paying card/UPI joins the order's first-order claim (if any). Never
  // fails a paid order: a clash only flags the claim for review.
  await recordPaymentFingerprint({ orderId: order._id, payment: rzPayment }).catch((err) =>
    logger.warn(`First-order payment fingerprint for order ${order._id} failed: ${err?.message || err}`));

  await releasePaidOrder(order, {
    byRole: "USER",
    byId: userId,
    razorpayPaymentId: dto.razorpayPaymentId,
    razorpaySignature: dto.razorpaySignature,
  });

  // No "Payment Successful" push.
  //
  // This can only ever fire while the customer is watching the confirmation
  // screen that says the same thing — verification happens in the same request
  // that returns them to it. Between this and the pending-payment prompt above,
  // a single online checkout produced three notifications before the seller
  // had even seen the order.
  //
  // The pushes that survive are the ones a customer genuinely cannot see
  // without them: the seller accepting, the rider collecting, and delivery.
  // Those arrive minutes later, when the app is likely closed.

  return { order: normalizeOrderForClient(order), payment: order.payment };
}

export async function abandonOnlinePaymentOrder(userId, orderId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await Order.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  });
  if (!order) throw new NotFoundError("Order not found");
  if (String(order.orderStatus || "").toLowerCase() !== "pending_payment") {
    throw new ValidationError("Order is not awaiting payment");
  }

  const deleted = await deletePendingPaymentOrder(order);
  if (!deleted) throw new ValidationError("Could not abandon payment");

  return { deleted: true, orderId: order._id.toString() };
}

// ----- Auto-assign -----

/**
 * Start or continue a smart cascading dispatch.
 * @param {string} orderId - Mongo ID of the order.
 * @param {object} options - Options (retry count, etc)
 */
export async function tryAutoAssign(orderId, options = {}) {
    return dispatchService.tryAutoAssign(orderId, options);
}

/**
 * Triggered by worker after 60 seconds of zero response.
 */
export async function processDispatchTimeout(orderId, partnerId, options = {}) {
    return dispatchService.processDispatchTimeout(orderId, partnerId, options);
}

// ----- User: list, get, cancel -----
export async function listOrdersUser(userId, query) {
  await expireStalePendingPaymentOrders();
  await expireUnacceptedOrders();
  const { page, limit, skip } = buildPaginationOptions(query);
  // Unpaid orders still inside their hold are listed so the customer can
  // finish paying; the sweep above has already released the expired ones.
  const filter = { userId: new mongoose.Types.ObjectId(userId) };
  const [docs, total] = await Promise.all([
    Order.find(filter)
      .populate(
        "sellerId",
        "sellerName profileImage area city location rating totalRatings",
      )
      .populate("dispatch.deliveryPartnerId", "name fullName phone phoneNumber rating totalRatings profilePhoto vehicleType vehicleName vehicleNumber totalDeliveries")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);
  // The latest return on each order, for the customer's "Returns" tab.
  const returns = docs.length
    ? await ReturnRequest.find({ orderId: { $in: docs.map((d) => d._id) } })
        .select("orderId status resolution createdAt")
        .sort({ createdAt: -1 })
        .lean()
    : [];
  const latestReturn = new Map();
  for (const r of returns) {
    const key = String(r.orderId);
    if (!latestReturn.has(key)) latestReturn.set(key, { status: r.status, resolution: r.resolution || "refund", requestedAt: r.createdAt });
  }
  return buildPaginatedResult({
    docs: docs.map((doc) => ({
      ...normalizeOrderForClient(doc),
      latestReturn: latestReturn.get(String(doc._id)) || null,
    })),
    total,
    page,
    limit,
  });
}

/**
 * Full money split + audit history for the admin order detail view.
 * Sourced from OrderTransaction (queried by orderId — the order backlink is best-effort).
 */
async function buildAdminTransactionView(orderMongoId) {
  try {
    const tx = await OrderTransaction.findOne({ orderId: orderMongoId }).lean();
    if (!tx) return null;
    return {
      status: tx.status || null,
      paymentMethod: tx.paymentMethod || tx.payment?.method || null,
      amounts: tx.amounts || null,
      settlement: tx.settlement || null,
      history: Array.isArray(tx.history)
        ? tx.history.map((entry) => ({
            kind: entry.kind,
            amount: entry.amount ?? null,
            at: entry.at || null,
            note: entry.note || "",
            byRole: entry.recordedBy?.role || null,
          }))
        : [],
    };
  } catch (err) {
    logger.warn(`buildAdminTransactionView failed for order ${orderMongoId}: ${err?.message || err}`);
    return null;
  }
}

/**
 * Seller-safe earnings breakdown for the seller order detail view.
 * Never includes platform economics (platformNetProfit, riderShare, adminDiscountShare).
 */
function buildSellerFinanceViewSync(order, tx = null) {
  const pricing = order?.pricing || {};
  const subtotal = Number(pricing.subtotal) || 0;
  const packagingFee = Number(pricing.packagingFee) || 0;

  if (tx?.amounts) {
    return {
      itemTotal: subtotal,
      packagingFee,
      commission: Number(tx.amounts.sellerCommission) || 0,
      sellerDiscountShare: Number(tx.amounts.sellerDiscountShare) || 0,
      discount: Number(pricing.discount) || 0,
      taxAmount: Number(tx.amounts.taxAmount ?? pricing.tax) || 0,
      totalCustomerPaid: Number(tx.amounts.totalCustomerPaid ?? pricing.total) || 0,
      netPayout: Number(tx.amounts.sellerShare) || 0,
      isSettled: Boolean(tx.settlement?.isSellerSettled),
      settledAt: tx.settlement?.sellerSettledAt || null,
    };
  }

  const commission = Number(pricing.sellerCommission) || 0;
  const netPayout = Math.max(0, Math.round((subtotal + packagingFee - commission) * 100) / 100);
  return {
    itemTotal: subtotal,
    packagingFee,
    commission,
    sellerDiscountShare: 0,
    discount: Number(pricing.discount) || 0,
    taxAmount: Number(pricing.tax) || 0,
    totalCustomerPaid: Number(pricing.total) || 0,
    netPayout,
    isSettled: false,
    settledAt: null,
  };
}

async function buildSellerFinanceView(order) {
  try {
    const tx = await OrderTransaction.findOne({ orderId: order._id }).lean();
    return buildSellerFinanceViewSync(order, tx);
  } catch (err) {
    logger.warn(`buildSellerFinanceView failed for order ${order?._id}: ${err?.message || err}`);
    return buildSellerFinanceViewSync(order, null);
  }
}

export async function getOrderById(
  orderId,
  { userId, sellerId, deliveryPartnerId, admin } = {},
) {
  await expireUnacceptedOrders();
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");
  const order = await Order.findOne(identity)
    .populate(
      "sellerId",
      "sellerName ownerPhone profileImage area city location rating totalRatings primaryContactNumber",
    )
    .populate("dispatch.deliveryPartnerId", "name fullName phone phoneNumber rating totalRatings profilePhoto vehicleType vehicleName vehicleNumber totalDeliveries lastLat lastLng lastLocationAt")
    .populate("userId", "name fullName phone email")
    .select("+deliveryOtp")
    .lean();
  if (!order) throw new NotFoundError("Order not found");

  if (admin) {
    const out = normalizeOrderForClient(order);
    out.transaction = await buildAdminTransactionView(order._id);
    return out;
  }

  const orderUserId = order.userId?._id?.toString() || order.userId?.toString();
  const orderSellerId = order.sellerId?._id?.toString() || order.sellerId?.toString();
  const orderPartnerId = order.dispatch?.deliveryPartnerId?._id?.toString() || order.dispatch?.deliveryPartnerId?.toString();

  if (userId && orderUserId !== userId.toString())
    throw new ForbiddenError("Not your order");
  if (sellerId && orderSellerId !== sellerId.toString())
    throw new ForbiddenError("Not your seller order");
  if (deliveryPartnerId && orderPartnerId !== deliveryPartnerId.toString())
    throw new ForbiddenError("Not assigned to you");

  if (sellerId) {
    const out = sanitizeOrderForExternal(order);
    out.finance = await buildSellerFinanceView(order);
    return out;
  }

  if (deliveryPartnerId) {
    return sanitizeOrderForDeliveryPartner(order);
  }

  if (userId) {
    const drop = order.deliveryVerification?.dropOtp || {};
    const secret = String(order.deliveryOtp || "").trim();
    const out = normalizeOrderForClient(order);
    delete out.deliveryOtp;
    out.deliveryVerification = {
      ...(order.deliveryVerification || {}),
      dropOtp: {
        required: Boolean(drop.required),
        verified: Boolean(drop.verified),
      },
    };
    if (!drop.verified && secret) {
      out.handoverOtp = secret;
    }

    // deliveryState.currentLocation is derived from order.lastRiderLocation, which
    // is only written once the rider emits a location-update FOR THIS ORDER — so
    // before pickup it is null and every customer-side screen reading riderLat
    // silently fell back to the seller's coordinates. The assigned partner's
    // own last ping is a real position, so use it when we have nothing better.
    const partner = order.dispatch?.deliveryPartnerId;
    if (!out.deliveryState?.currentLocation && partner?._id) {
      const pLat = Number(partner.lastLat);
      const pLng = Number(partner.lastLng);
      if (Number.isFinite(pLat) && Number.isFinite(pLng)) {
        out.deliveryState = {
          ...(out.deliveryState || {}),
          currentLocation: { lat: pLat, lng: pLng },
          currentLocationAt: partner.lastLocationAt || null,
        };
      }
    }

    return out;
  }

  return sanitizeOrderForExternal(order);
}

export async function getDropOtpUser(orderId, userId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");
  const order = await Order.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  }).select("+deliveryOtp");
  if (!order) throw new NotFoundError("Order not found");

  const phase = order.deliveryState?.currentPhase;
  const status = order.orderStatus;
  const eligiblePhases = ["at_drop", "en_route_to_delivery"];
  const isEligible = eligiblePhases.includes(phase) || status === "picked_up";

  if (!isEligible) {
    throw new ValidationError(
      "Rider is still at the store. Wait for them to pick up your order to see the OTP."
    );
  }

  return { otp: order.deliveryOtp };
}

/**
 * Watchdog: Recovers orders stuck in 'assigned' or 'preparing' status for too long.
 * Should be called on server startup.
 */
/**
 * Closes trips that were picked up but never completed.
 *
 * Riders forget to tap "delivered", or lose the app mid-trip, and the order then
 * sits open forever: it blocks them from taking another job, keeps showing as live
 * to the customer, and never reaches the seller's completed list.
 *
 * DELIBERATELY LIMITED TO POST-PICKUP STATES. Marking any four-hour-old order
 * delivered would sweep up ones that were never accepted, never cooked and never
 * paid for, and record them as fulfilled — which feeds seller payouts and rider
 * earnings for food that does not exist. Orders still in created/confirmed/preparing
 * were never picked up; those are the acceptance-window expiry's job to cancel, not
 * this one's to complete.
 *
 * Marks the order only. Settlement is left alone on purpose: an auto-closed trip is
 * unverified — nobody confirmed the customer received anything — so paying it out
 * automatically would make a guess irreversible. Each one is logged so it can be
 * reviewed.
 */
export async function autoDeliverStaleOrders() {
  const cutoffHours = Number(process.env.AUTO_DELIVER_AFTER_HOURS) || 4;
  const cutoff = new Date(Date.now() - cutoffHours * 60 * 60 * 1000);

  const stale = await Order.find({
    orderStatus: { $in: ['picked_up', 'reached_drop'] },
    // A parcel with a courier takes days, and the courier's own tracking
    // marks it delivered; this watchdog is for rider trips only.
    'shipment.awb': { $in: [null, ''] },
    // Age from the pickup, not order creation: a trip picked up 10 minutes ago on a
    // five-hour-old scheduled order is perfectly healthy.
    $or: [
      { 'deliveryState.pickedUpAt': { $lte: cutoff } },
      { 'deliveryState.pickedUpAt': null, updatedAt: { $lte: cutoff } },
    ],
  })
    .select('_id order_id orderStatus deliveryState userId sellerId dispatch')
    .limit(200)
    .lean();

  if (!stale.length) return 0;

  let closed = 0;
  for (const order of stale) {
    try {
      const now = new Date();
      // Guard on the status inside the update so a rider completing the trip in
      // this same moment wins, rather than being overwritten by the sweep.
      const updated = await Order.findOneAndUpdate(
        { _id: order._id, orderStatus: { $in: ['picked_up', 'reached_drop'] } },
        {
          $set: {
            orderStatus: 'delivered',
            'deliveryState.deliveredAt': order.deliveryState?.deliveredAt || now,
          },
          $push: {
            statusHistory: {
              at: now,
              byRole: 'ADMIN',
              from: order.orderStatus,
              to: 'delivered',
              note: `Auto-closed after ${cutoffHours}h without completion`,
            },
          },
        },
        { new: true },
      ).lean();

      if (!updated) continue;
      closed += 1;
      logger.warn(
        `[AutoDeliver] Order ${updated.order_id || updated._id} closed automatically ` +
          `after ${cutoffHours}h in '${order.orderStatus}'. Settlement NOT run — review manually.`,
      );

      enqueueOrderEvent('order_auto_delivered', {
        orderMongoId: updated._id?.toString?.(),
        orderId: updated._id.toString(),
        previousStatus: order.orderStatus,
      });
    } catch (err) {
      logger.error(`[AutoDeliver] Failed to close order ${order._id}: ${err?.message || err}`);
    }
  }

  if (closed > 0) logger.warn(`[AutoDeliver] Closed ${closed} stale trip(s).`);
  return closed;
}

export async function recoverStuckOrders() {
  const now = new Date();
  const FIVE_MIN = 5 * 60 * 1000;
  const TWO_MIN = 2 * 60 * 1000;

  try {
    // 1. Stuck in 'assigned' (partner never accepted) for > 2m
    const stuckAssigned = await Order.find({
      'dispatch.status': 'assigned',
      'dispatch.acceptedAt': { $exists: false },
      'dispatch.assignedAt': { $lt: new Date(now - TWO_MIN) },
      orderStatus: { $nin: ['delivered', 'cancelled_by_user', 'cancelled_by_seller'] }
    });

    if (stuckAssigned.length > 0) {
      logger.info(`Watchdog: Healing ${stuckAssigned.length} stuck assigned orders.`);
      for (const order of stuckAssigned) {
        // Reset status to unassigned and re-trigger auto-assign
        order.dispatch.status = 'unassigned';
        order.dispatch.deliveryPartnerId = null;
        await order.save();
        await tryAutoAssign(order._id);
      }
    }

    // 2. Clear old dispatching locks (cleanup in case of crash)
    await Order.updateMany(
      { 'dispatch.dispatchingAt': { $lt: new Date(now - FIVE_MIN) } },
      { $unset: { 'dispatch.dispatchingAt': '' } }
    );

  } catch (err) {
    logger.error(`Watchdog recovery error: ${err.message}`);
  }
}

/**
 * Status push to the people in `targets`, each in their own words (customer,
 * store, rider). `refundDetail` is added to the customer's cancellation text.
 */
function notifyStatusPerAudience(order, status, targets, { seller, note = '', bySupport = false, storeRejected = false, refundDetail = '', data = {}, image } = {}) {
  for (const target of targets) {
    let copy = null;
    if (target.ownerType === 'USER') {
      copy = statusForCustomer(order, status, { seller, note, bySupport, storeRejected });
      if (copy && refundDetail && String(status).includes('cancel') && (storeRejected || bySupport || !String(note || '').trim())) {
        copy = { ...copy, body: `${copy.body}${refundDetail}` };
      }
    } else if (target.ownerType === 'SELLER') {
      copy = statusForStore(order, status);
    } else if (target.ownerType === 'DELIVERY_PARTNER') {
      copy = statusForRider(order, status);
    }
    if (copy) void notifyOwnerSafely(target, { ...copy, ...(image ? { image } : {}), data });
  }
}

export async function resyncState(userId, role) {
  if (role === "USER") {
    const order = await Order.findOne({
      userId: new mongoose.Types.ObjectId(userId),
      orderStatus: {
        $nin: [
          "delivered",
          "cancelled_by_user",
          "cancelled_by_seller",
          "cancelled_by_admin",
        ],
      },
    })
      .select("+deliveryOtp")
      .sort({ createdAt: -1 })
      .lean();

    if (order) {
      const out = normalizeOrderForClient(order);
      // Re-add handover OTP if order is picked up
      if (
        (order.deliveryState?.currentPhase === "at_drop" || order.orderStatus === "picked_up") &&
        !order.deliveryVerification?.dropOtp?.verified &&
        order.deliveryOtp
      ) {
        out.handoverOtp = order.deliveryOtp;
      }
      return { activeOrder: out };
    }
    return { activeOrder: null };
  }

  if (role === "DELIVERY_PARTNER") {
    const orders = await Order.find({
      "dispatch.deliveryPartnerId": new mongoose.Types.ObjectId(userId),
      "dispatch.status": { $in: ["assigned", "accepted"] },
      orderStatus: {
        $nin: ["delivered", "cancelled_by_user", "cancelled_by_seller", "cancelled_by_admin"],
      },
    })
      .populate("sellerId")
      .sort({ "dispatch.acceptedAt": 1, createdAt: 1 })
      .limit(20)
      .lean();
    const activeOrders = orders.map((o) => sanitizeOrderForDeliveryPartner(o));
    return { activeOrder: activeOrders[0] || null, activeOrders };
  }

  return {};
}

/**
 * A customer can cancel until the order leaves the store: before the rider
 * picks it up (Quick) or before it is handed to the courier (Shop). After that
 * it can only be returned once delivered.
 */
export const USER_CANCELLABLE_STATUSES = [
  "pending_payment",
  "created",
  "confirmed",
  "preparing",
  "ready_for_pickup",
  "reached_pickup",
];

export async function cancelOrder(orderId, userId, reason) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");
  const reasonText = String(reason || "").trim().slice(0, 300);
  if (!reasonText) throw new ValidationError("Tell us why you are cancelling");

  const current = await Order.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  })
    .select("orderStatus shipment")
    .lean();
  if (!current) throw new NotFoundError("Order not found");
  if (String(current.orderStatus).startsWith("cancelled")) {
    throw new ValidationError("This order is already cancelled");
  }
  if (current.orderStatus === "delivered") {
    throw new ValidationError("This order has been delivered. You can return it instead.");
  }
  if (current.shipment?.awb) {
    throw new ValidationError("This order is already with the courier. Once it arrives you can return it.");
  }
  if (!USER_CANCELLABLE_STATUSES.includes(current.orderStatus)) {
    throw new ValidationError("This order has left the store and can no longer be cancelled.");
  }

  // Claimed with a conditional update, so a pickup or courier booking at the
  // same moment wins or loses cleanly instead of both happening.
  const from = current.orderStatus;
  const now = new Date();
  const order = await Order.findOneAndUpdate(
    {
      _id: current._id,
      orderStatus: from,
      $or: [{ "shipment.awb": { $exists: false } }, { "shipment.awb": null }, { "shipment.awb": "" }],
    },
    { $set: { orderStatus: "cancelled_by_user", cancellationReason: reasonText, cancelledBy: "user", cancelledAt: now } },
    { new: true },
  );
  if (!order) {
    throw new ValidationError("Your order just moved on and can no longer be cancelled. Please refresh.");
  }
  pushStatusHistory(order, {
    byRole: "USER",
    byId: userId,
    from,
    to: "cancelled_by_user",
    note: reasonText,
  });

  // A rider already on the way is released and told.
  const riderId = order.dispatch?.deliveryPartnerId ? String(order.dispatch.deliveryPartnerId) : "";
  if (riderId && ["assigned", "accepted"].includes(order.dispatch?.status)) {
    order.dispatch.status = "cancelled";
    try {
      const io = getIO();
      if (io) {
        io.to(rooms.delivery(riderId)).emit("order_status_update", {
          orderMongoId: String(order._id),
          orderId: String(order._id),
          orderStatus: "cancelled_by_user",
          message: `Order #${order.order_id || order._id} was cancelled by the customer. No pickup needed.`,
        });
      }
    } catch (err) {
      logger.warn(`cancelOrder rider notify failed: ${err?.message || err}`);
    }
  }
  await cancelHyperlocalOrderIfAny(order, reasonText, 'Customer');

  await restoreOrderStock(order);

  const paymentMethod = String(order.payment?.method || "cash").toLowerCase();
  const paymentStatus = String(order.payment?.status || "cod_pending").toLowerCase();
  try {
    await applyCancellationRefund(order, { cancelledBy: 'user' });
  } catch (err) {
    console.error(`Refund processing error for Order ${orderId}:`, err);
    order.payment.refund = { status: "failed", amount: order.pricing.total };
  }

  await order.save();

  // Cancelled before dispatch: the first-order offer can be used again.
  void releaseFirstOrderClaimIfVoid(order.checkoutId ? { checkoutId: order.checkoutId } : { orderId: order._id }).catch(() => {});

  enqueueOrderEvent("order_cancelled_by_user", {
    orderMongoId: order._id?.toString?.(),
    orderId: order._id.toString(),
    userId,
    reason: reasonText,
  });

  // Sync transaction status
  try {
    const finalPaymentMethod = String(order.payment?.method || paymentMethod || "cash").toLowerCase();
    const finalPaymentStatus = String(order.payment?.status || paymentStatus || "cod_pending").toLowerCase();
    const isOnlinePaid =
      finalPaymentMethod === "razorpay" &&
      (finalPaymentStatus === "paid" || finalPaymentStatus === "refunded");
    await orderTransactionService.updateTransactionStatus(order._id, 'cancelled_by_user', {
        status: isOnlinePaid ? 'refunded' : 'failed',
        note: `Order cancelled by user: ${reasonText}`,
        recordedByRole: 'USER',
        recordedById: userId
    });
  } catch (err) {
    logger.warn(`cancelOrder transaction sync failed: ${err?.message || err}`);
  }

  // Notify User and Seller about the cancellation
  const finalPaymentMethod = String(order.payment?.method || paymentMethod || "cash").toLowerCase();
  const finalPaymentStatus = String(order.payment?.status || paymentStatus || "cod_pending").toLowerCase();
  const isOnlinePaid =
    finalPaymentMethod === "razorpay" &&
    (finalPaymentStatus === "paid" || finalPaymentStatus === "refunded");
  const refundDetail = isOnlinePaid ? ` Your refund of ₹${order.pricing.total} is being processed and will be credited to your original payment method within 5-7 working days.` : "";
  
  await notifyOwnersSafely(
    [
      { ownerType: "USER", ownerId: userId },
      { ownerType: "SELLER", ownerId: order.sellerId },
    ],
    {
      ...cancelledByCustomer(order, refundDetail),
      image: config.brand.notificationImage,
      data: {
        type: "order_cancelled",
        orderId: String(order._id.toString()),
        orderMongoId: String(order._id),
      },
    },
  );

  // Real-time: status update via socket
  try {
    const io = getIO();
    if (io) {
      const payload = {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        orderStatus: order.orderStatus,
        message: `Order #${order.order_id || order._id} has been cancelled successfully.${refundDetail}`
      };
      io.to(rooms.user(userId)).emit("order_status_update", payload);
      io.to(rooms.seller(order.sellerId)).emit("order_status_update", payload);
    }
  } catch (err) {
    logger.warn(`cancelOrder socket emit failed: ${err?.message || err}`);
  }

  return normalizeOrderForClient(order);
}

export async function submitOrderRatings(orderId, userId, dto) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await Order.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  });
  if (!order) throw new NotFoundError("Order not found");
  if (String(order.orderStatus) !== "delivered") {
    throw new ValidationError("You can rate only delivered orders");
  }

  const hasDeliveryPartner = !!order.dispatch?.deliveryPartnerId;
  if (hasDeliveryPartner && !dto.deliveryPartnerRating) {
    throw new ValidationError("Delivery partner rating is required");
  }

  const sellerAlreadyRated = Number.isFinite(
    Number(order?.ratings?.seller?.rating),
  );
  const deliveryAlreadyRated = Number.isFinite(
    Number(order?.ratings?.deliveryPartner?.rating),
  );
  if (sellerAlreadyRated || (hasDeliveryPartner && deliveryAlreadyRated)) {
    throw new ValidationError("Ratings already submitted for this order");
  }

  const now = new Date();
  order.ratings = order.ratings || {};
  order.ratings.seller = {
    rating: dto.sellerRating,
    comment: dto.sellerComment || "",
    ratedAt: now,
  };

  if (hasDeliveryPartner) {
    order.ratings.deliveryPartner = {
      rating: dto.deliveryPartnerRating,
      comment: dto.deliveryPartnerComment || "",
      ratedAt: now,
    };
  }

  // Per-dish ratings. Only items actually on this order count — otherwise a
  // customer could rate any dish on the menu, from one cheap order.
  const orderedItems = new Map(
    (order.items || []).map((it) => [String(it.itemId), it]),
  );
  const itemRatings = Array.isArray(dto.itemRatings) ? dto.itemRatings : [];
  const seenItemIds = new Set();
  for (const entry of itemRatings) {
    const itemId = String(entry.itemId || "").trim();
    const ordered = orderedItems.get(itemId);
    if (!ordered) {
      throw new ValidationError("You can only rate items from this order");
    }
    if (seenItemIds.has(itemId)) {
      throw new ValidationError("Each item can be rated only once");
    }
    seenItemIds.add(itemId);
    order.ratings.items.push({
      itemId,
      name: ordered.name || "",
      rating: entry.rating,
      comment: entry.comment || "",
      ratedAt: now,
    });
  }

  await Promise.all([
    applyAggregateRating(
      Seller,
      order.sellerId,
      dto.sellerRating,
    ),
    hasDeliveryPartner
      ? applyAggregateRating(
          DeliveryPartner,
          order.dispatch.deliveryPartnerId,
          dto.deliveryPartnerRating,
        )
      : Promise.resolve(),
    // Product ratings come only from product reviews (reviews module), which
    // recompute them from source; a running average here would drift from it.
  ]);

    await order.save();
    enqueueOrderEvent('order_ratings_submitted', {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        userId,
        sellerRating: dto.sellerRating,
        deliveryPartnerRating: hasDeliveryPartner ? dto.deliveryPartnerRating : null
    });

    // The controller responds with { order }, so returning nothing shipped
    // `order: undefined` on every successful rating.
    return normalizeOrderForClient(order);
}

/**
 * Delivery partner rates the customer after handover.
 *
 * Kept separate from submitOrderRatings rather than folded into it: the two are
 * written by different roles at different times, and sharing the one-shot guard
 * would mean whichever side rated first locked the other out.
 */
export async function submitCustomerRating(orderId, deliveryPartnerId, dto) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await Order.findOne(identity);
  if (!order) throw new NotFoundError("Order not found");

  if (
    String(order.dispatch?.deliveryPartnerId || "") !==
    String(deliveryPartnerId)
  ) {
    throw new ForbiddenError("Not your order");
  }
  if (String(order.orderStatus) !== "delivered") {
    throw new ValidationError("You can rate only delivered orders");
  }
  if (Number.isFinite(Number(order?.ratings?.customer?.rating))) {
    throw new ValidationError("You have already rated this customer");
  }

  order.ratings = order.ratings || {};
  order.ratings.customer = {
    rating: dto.rating,
    comment: dto.comment || "",
    ratedAt: new Date(),
  };

  await applyAggregateRating(User, order.userId, dto.rating);
  await order.save();

  return {
    orderId: order.order_id || order._id.toString(),
    orderMongoId: order._id.toString(),
    customerRating: order.ratings.customer,
  };
}

export async function updateOrderInstructions(orderId, userId, instructions) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await Order.findOne({
    ...identity,
    userId: new mongoose.Types.ObjectId(userId),
  });
  if (!order) throw new NotFoundError("Order not found");
  
  const allowedStatuses = ['created', 'confirmed', 'preparing'];
  if (!allowedStatuses.includes(order.orderStatus)) {
    throw new ValidationError("Instructions can no longer be updated for this order");
  }

  order.deliveryInstructions = String(instructions || "").trim();
  await order.save();
  return order;
}

// ----- Seller -----
export async function listOrdersSeller(sellerId, query) {
  await expireUnacceptedOrders({
    sellerId: new mongoose.Types.ObjectId(sellerId),
  });
  const { page, limit, skip } = buildPaginationOptions(query);
  const filter = {
    sellerId: new mongoose.Types.ObjectId(sellerId),
    $or: [
      // razorpay_qr = collected at the door, same as cash — see canExposeOrderToSeller.
      { "payment.method": { $in: ["cash", "wallet", "razorpay_qr"] } },
      { "payment.status": { $in: ["paid", "authorized", "captured", "settled", "refunded"] } },
    ],
  };

  const startDateRaw = query?.startDate || query?.from;
  const endDateRaw = query?.endDate || query?.to;
  if (startDateRaw || endDateRaw) {
    const createdAt = {};
    const start = startDateRaw ? new Date(startDateRaw) : null;
    const end = endDateRaw ? new Date(endDateRaw) : null;
    if (start && !Number.isNaN(start.getTime())) {
      start.setHours(0, 0, 0, 0);
      createdAt.$gte = start;
    }
    if (end && !Number.isNaN(end.getTime())) {
      end.setHours(23, 59, 59, 999);
      createdAt.$lte = end;
    }
    if (Object.keys(createdAt).length > 0) {
      filter.createdAt = createdAt;
    }
  }

  const statusRaw = query?.orderStatus || query?.status;
  if (statusRaw) {
    const statuses = String(statusRaw)
      .split(",")
      .map((value) => String(value || "").trim().toLowerCase())
      .filter(Boolean);
    if (statuses.length > 0) {
      filter.orderStatus = { $in: statuses };
    }
  }

  const searchRaw = String(query?.search || query?.orderId || "").trim();
  if (searchRaw) {
    const escaped = searchRaw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$and = [
      ...(Array.isArray(filter.$and) ? filter.$and : []),
      {
        $or: [
          { orderId: { $regex: escaped, $options: "i" } },
          { order_id: { $regex: escaped, $options: "i" } },
        ],
      },
    ];
  }

  const [docs, total] = await Promise.all([
    Order.find(filter)
      .populate("userId", "name phone email profileImage")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);

  const orderIds = docs.map((doc) => doc._id);
  const transactions = orderIds.length > 0
    ? await OrderTransaction.find({ orderId: { $in: orderIds } })
        .select("orderId amounts settlement")
        .lean()
    : [];
  const txByOrderId = new Map(
    transactions.map((tx) => [String(tx.orderId), tx]),
  );

  const normalizedOrders = docs.map((doc) => {
    const out = normalizeOrderForClient(doc);
    out.finance = buildSellerFinanceViewSync(doc, txByOrderId.get(String(doc._id)) || null);
    return out;
  });

  const paginated = buildPaginatedResult({ docs: normalizedOrders, total, page, limit });
  return {
    ...paginated,
    orders: paginated.data,
    pagination: {
      page: paginated.meta.page,
      limit: paginated.meta.limit,
      total: paginated.meta.total,
      totalPages: paginated.meta.totalPages,
      pages: paginated.meta.totalPages,
    },
  };
}

/**
 * What a store may move an order to from where it is. isStatusAdvance alone
 * let a store take a brand-new order straight to "delivered" (customer told
 * it arrived, COD marked paid, counted toward payout).
 *
 * Shop orders: the store accepts or rejects, then packs; the courier and
 * support take it from there. Quick orders: nothing past the store's own
 * steps until the order has been accepted. Nobody cancels a parcel a courier
 * already has: that shipment has to be cancelled first.
 */
/**
 * Moves the stored status only if it is still `from`. The order was loaded a
 * moment ago; a customer cancelling in between must not have that cancel
 * overwritten by an accept, nor stock restored and money refunded twice.
 */
async function claimStatusChange(orderMongoId, from, to) {
  const res = await Order.updateOne({ _id: orderMongoId, orderStatus: from }, { $set: { orderStatus: to } });
  if (!res.matchedCount) {
    throw new ValidationError("This order was just updated by someone else. Refresh to see its current status.");
  }
}

const SHOP_SELLER_TRANSITIONS = {
  created: ["confirmed", "cancelled_by_seller"],
  confirmed: ["preparing", "ready_for_pickup", "cancelled_by_seller"],
  preparing: ["ready_for_pickup", "cancelled_by_seller"],
  ready_for_pickup: ["cancelled_by_seller"],
};

function assertSellerTransitionAllowed(order, targetStatus) {
  const from = String(order.orderStatus || "");
  if (targetStatus.includes("cancel") && order.shipment?.awb) {
    throw new ValidationError("A courier is already booked for this order. Cancel the shipment first.");
  }
  if (order.fulfilmentMode === "standard") {
    if (!(SHOP_SELLER_TRANSITIONS[from] || []).includes(targetStatus)) {
      throw new ValidationError(`A Shop order can't be moved from '${from}' to '${targetStatus}' by the store.`);
    }
    return;
  }
  if (from === "created" && ["ready_for_pickup", "picked_up", "delivered"].includes(targetStatus)) {
    throw new ValidationError("Accept the order before moving it on.");
  }
}

export async function updateOrderStatusSeller(
  orderId,
  sellerId,
  orderStatus,
  note = "",
  { reason = "" } = {},
) {
  await expireUnacceptedOrders({
    sellerId: new mongoose.Types.ObjectId(sellerId),
  });
  const identity = buildOrderIdentityFilter(orderId);
  let order = await Order.findOne({
    ...identity,
    sellerId: new mongoose.Types.ObjectId(sellerId),
  });
  if (!order) throw new NotFoundError("Order not found");

  // An unpaid order must never be actionable by the seller. pending_payment is absent
  // from STATUS_PRIORITY, so isStatusAdvance() treats it as 0 and lets ANY target status
  // through — a seller could walk an abandoned, never-paid order all the way to
  // 'delivered', which then counts toward its payout. Same gate the order list uses.
  if (!canExposeOrderToSeller(order)) {
    throw new ValidationError("This order is not payable yet and cannot be updated");
  }

  const targetStatus = String(orderStatus || "").toLowerCase();
  if (targetStatus === "preparing" || targetStatus === "confirmed") {
    const now = new Date();
    const deadline = order.acceptanceDeadlineAt ? new Date(order.acceptanceDeadlineAt) : null;
    if (deadline && deadline.getTime() <= now.getTime()) {
      await expireUnacceptedOrders({ _id: order._id });
      throw new ValidationError("Order acceptance window has expired");
    }
  }
  const from = order.orderStatus;
  if (!isStatusAdvance(from, orderStatus)) {
    throw new ValidationError(
      `Current order status '${from}' is further ahead than '${orderStatus}'. Order cannot be moved backwards.`
    );
  }
  assertSellerTransitionAllowed(order, targetStatus);

  // A store turning down a Shop order says why: the customer has waited for
  // it, possibly for days, and is told the reason along with the refund.
  const isCancel = targetStatus.includes("cancel");
  const reasonLabel = SELLER_REJECT_REASONS[String(reason || "")] || "";
  const freeText = String(note || "").trim().slice(0, 300);
  const storeRejected = isCancel && order.fulfilmentMode === "standard" && from === "created";
  if (storeRejected && !reasonLabel) {
    throw new ValidationError("Choose why you are rejecting this order");
  }
  if (reason === "other" && !freeText) {
    throw new ValidationError("Tell the customer why you are rejecting this order");
  }
  if (isCancel) {
    const why = [reasonLabel && reasonLabel !== "Other" ? reasonLabel : "", freeText].filter(Boolean).join(": ");
    if (why) order.cancellationReason = why.slice(0, 300);
    order.cancelledBy = "seller";
    order.cancelledAt = new Date();
    note = order.cancellationReason || freeText;
  }

  order.orderStatus = orderStatus;
  // The acceptance window exists only to auto-cancel orders the seller never acted
  // on. It was never cleared once they did, so expireUnacceptedOrders (which sweeps
  // 'created' AND 'confirmed') later cancelled confirmed, actively-dispatching orders as
  // "Not accepted by seller". Retire the deadline now that the seller has acted.
  order.acceptanceDeadlineAt = null;

  const normalizedPaymentMethod = String(order.payment?.method || "cash").toLowerCase();
  const prevPaymentStatus = String(order.payment?.status || "cod_pending").toLowerCase();
  if (String(orderStatus) === "delivered" && normalizedPaymentMethod === "cash" && prevPaymentStatus === "cod_pending") {
    // COD should become paid once delivery is completed, even in seller-managed status updates.
    order.payment.status = "paid";
  }

  pushStatusHistory(order, {
    byRole: "SELLER",
    byId: sellerId,
    from,
    to: orderStatus,
    note: note || "",
  });

  await claimStatusChange(order._id, from, orderStatus);
  if (String(orderStatus).includes("cancel")) {
    await restoreOrderStock(order);
  }

  await order.save();

  if (String(orderStatus) === "delivered") {
    try {
      const ledgerKind =
        normalizedPaymentMethod === "cash" && prevPaymentStatus === "cod_pending"
          ? "cod_marked_paid_on_delivery"
          : "payment_snapshot_sync";
      await orderTransactionService.updateTransactionStatus(order._id, ledgerKind, {
        status: "captured",
        recordedByRole: "SELLER",
        recordedById: sellerId,
        note: `Delivery completed from seller flow. Prev payment status: ${prevPaymentStatus}`,
      });
    } catch (err) {
      logger.warn(`updateOrderStatusSeller delivered transaction sync failed: ${err?.message || err}`);
    }
  }

  // Customer-facing wording, also sent with the socket update below.
  const sellerRefundDetail = String(orderStatus).includes("cancel")
    ? cancellationRefundDetail(order)
    : "";
  const customerCopy =
    statusForCustomer(order, orderStatus, { note, storeRejected }) ||
    { title: `Order ${orderNo(order)} updated`, body: `Status: ${String(orderStatus).replace(/_/g, " ")}.` };
  let title = customerCopy.title;
  let body = String(orderStatus).includes("cancel") && (storeRejected || !String(note || "").trim())
    ? `${customerCopy.body}${sellerRefundDetail}`
    : customerCopy.body;

  // Real-time: status update to seller room.
  try {
    const io = getIO();
    if (io) {
      console.log(
        `[DEBUG] Emitting status update to seller ${sellerId} and user ${order.userId}: ${orderStatus}`,
      );
      const payload = {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        orderStatus: order.orderStatus,
        note: order.note || "",
        statusNote: note || "",
        title,
        message: body,
      };
      
      const restRoom = rooms.seller(sellerId);
      const userRoom = rooms.user(order.userId);
      
      console.log(`[DEBUG] Emitting order_status_update to rooms: ${restRoom}, ${userRoom}`);
      io.to(restRoom).emit("order_status_update", payload);
      io.to(userRoom).emit("order_status_update", payload);
      
      // Notify assigned rider via socket if they exist
      const assignedRiderId = order.dispatch?.deliveryPartnerId;
      if (assignedRiderId) {
          const riderRoom = rooms.delivery(assignedRiderId);
          console.log(`[DEBUG] Emitting order_status_update to rider room: ${riderRoom}`);
          io.to(riderRoom).emit("order_status_update", payload);
      }
    }

    // Who actually needs telling about THIS status.
    //
    // Everyone used to be pushed for every transition, which meant a customer
    // got five notifications between paying and eating, and the seller got
    // pushed about a status it had just set itself on the screen it was looking
    // at. Volume like that trains people to swipe alerts away, which is how a
    // genuinely important one gets missed.
    const status = String(orderStatus || "");
    const isCancellation = status.includes("cancel");

    // ready_for_pickup and preparing are kitchen states. The customer already
    // knows the order was accepted and cannot act on either, so they are noise
    // to them — but they matter to the rider, who is being dispatched on them.
    const CUSTOMER_RELEVANT = ["confirmed", "picked_up", "delivered"];
    const notifyList = [];

    if (isCancellation || CUSTOMER_RELEVANT.includes(status)) {
      notifyList.push({ ownerType: "USER", ownerId: order.userId });
    }

    // The seller is the one making these changes; a push echoing its own tap
    // back at it is pure noise. A cancellation may come from support or the
    // customer, so that one it does need.
    if (isCancellation) {
      notifyList.push({ ownerType: "SELLER", ownerId: sellerId });
    }

    const assignedRiderId = order.dispatch?.deliveryPartnerId;
    if (assignedRiderId) {
      notifyList.push({ ownerType: "DELIVERY_PARTNER", ownerId: assignedRiderId });
    }


    let riderTitle = statusForRider(order, orderStatus).title;
    let riderBody = statusForRider(order, orderStatus).body;

    if (String(orderStatus).includes("cancel")) {
      riderTitle = statusForRider(order, orderStatus).title;
      riderBody = statusForRider(order, orderStatus).body;
      
      // Sync transaction status
      try {
        const isOnlinePaid = order.payment.method === "razorpay" && (order.payment.status === "paid" || order.payment.status === "refunded");
        await orderTransactionService.updateTransactionStatus(order._id, 'cancelled_by_seller', {
            status: isOnlinePaid ? 'refunded' : 'failed',
            note: `Order cancelled by seller/admin`,
            recordedByRole: 'SELLER',
            recordedById: sellerId
        });
      } catch (err) {
        logger.warn(`updateOrderStatusSeller transaction sync failed: ${err?.message || err}`);
      }
    }

    // Fire-and-forget: notifyOwnersSafely swallows its own failures, and a push
    // fans out to every device of every recipient with retries and backoff.
    // Awaiting it put Google's latency inside the seller's tap for no benefit
    // -- nothing in the response depends on it.
    //
    // Guarded rather than returned early: the delivery dispatch below this block
    // must still run for a status nobody is pushed about, or riders stop being
    // offered orders entirely.
    if (notifyList.length > 0) notifyStatusPerAudience(order, orderStatus, notifyList, {
      note,
      storeRejected,
      refundDetail: sellerRefundDetail,
      image: config.brand.notificationImage,
      data: {
        type: "order_status_update",
        orderId: order._id.toString(),
        orderMongoId: order._id?.toString?.() || "",
        orderStatus: String(orderStatus || ""),
        link: `/orders/${order._id?.toString?.() || ""}`,
      },
    });
  } catch (err) {
    console.error("[DEBUG] Error emitting status update to seller:", err);
  }

  // Real-time: delivery request / ready notifications.
  try {
    const io = getIO();
    // Dispatch must start even when the socket server isn't up; only the emits need it.
    {
      // On accept (confirmed or preparing) -> request delivery partners via central logic
      if (
        (String(orderStatus) === "preparing" || String(orderStatus) === "confirmed") && 
        (String(from) !== "preparing" && String(from) !== "confirmed")
      ) {
        console.log(
          `[DEBUG] Order ${order._id.toString()} status changed to '${orderStatus}'. Triggering central delivery dispatch.`,
        );
        
        // Dispatch runs in the background, not inside the request.
        //
        // tryAutoAssign does a geo query over online riders, a Google Directions
        // call for the trip distance, and an FCM batch to every eligible rider.
        // Awaiting all of that is what made accepting an order take up to 2.7s,
        // which reads as an unresponsive button.
        //
        // Nothing in the response needs it: the seller is told its own status
        // changed, and the rider assignment that follows reaches every client over
        // the order_status_update socket event and the next refetch. The returned
        // order simply will not carry dispatch details yet, which is accurate --
        // at that instant no rider has been offered it.
        void tryAutoAssign(order._id).catch((err) => {
            console.error(`[DEBUG] Auto-assign in updateOrderStatusSeller failed:`, err);
        });
      }

            // When ready for pickup -> ping assigned delivery partner.
            if (String(orderStatus) === 'ready_for_pickup' && String(from) !== 'ready_for_pickup') {
                console.log(`[DEBUG] Order ${order._id.toString()} changed to 'ready_for_pickup'.`);
                const assignedId = order.dispatch?.deliveryPartnerId?.toString?.() || order.dispatch?.deliveryPartnerId;
                if (assignedId) {
                    console.log(`[DEBUG] Notifying assigned partner ${assignedId} that order is ready.`);
                    const seller = await Seller.findById(order.sellerId).select('sellerName location addressLine1 area city state').lean();
                    const payload = buildDeliverySocketPayload(order, seller);
                    logger.info(
                      `[DeliveryDispatch] Emitting order_ready to ${rooms.delivery(assignedId)} for order ${order._id.toString()}`,
                    );
                    io?.to(rooms.delivery(assignedId)).emit('order_ready', payload);
                } else {
                    console.log(`[DEBUG] Order ${order._id.toString()} is ready but no partner assigned.`);
                }
            }
        }
    } catch (err) {
        console.error('[DEBUG] Error in delivery notification logic:', err);
    }

    enqueueOrderEvent('seller_order_status_updated', {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        sellerId,
        from,
        to: orderStatus
    });

    if (String(orderStatus).includes("cancel")) {
      await cancelHyperlocalOrderIfAny(order, note || 'Cancelled by seller', 'Seller');
      try {
        await applyCancellationRefund(order, { cancelledBy: 'seller' });
      } catch (err) {
        console.error(`Automated refund failed for Order ${order._id.toString()} (Seller Cancel):`, err);
        order.payment.refund = { status: "failed", amount: order.pricing.total };
      }
      await order.save();
    }

    return normalizeOrderForClient(order);
}

/**
 * Manually re-trigger delivery partner search for a seller order.
 * Only allowed if status is preparing/ready and no partner has accepted yet.
 */
export async function resendDeliveryNotificationSeller(orderId, sellerId) {
    return dispatchService.resendDeliveryNotificationSeller(orderId, sellerId);
}

export async function resendDeliveryNotificationAdmin(orderId) {
    return dispatchService.resendDeliveryNotificationAdmin(orderId);
}

export async function listActiveOrdersDelivery(deliveryPartnerId) {
  return deliveryService.listActiveOrdersDelivery(deliveryPartnerId);
}

export async function getCurrentTripDelivery(deliveryPartnerId) {
  return deliveryService.getCurrentTripDelivery(deliveryPartnerId);
}

// ----- Delivery: available, accept, reject, status -----
export async function listOrdersAvailableDelivery(deliveryPartnerId, query) {
  return deliveryService.listOrdersAvailableDelivery(deliveryPartnerId, query);
}

export async function getOrderRouteForDelivery(orderId, deliveryPartnerId, query) {
  return deliveryService.getOrderRouteForDelivery(orderId, deliveryPartnerId, query);
}

export async function getOrderRouteForUser(orderId, userId, query) {
  return deliveryService.getOrderRouteForUser(orderId, userId, query);
}

export async function acceptOrderDelivery(orderId, deliveryPartnerId) {
  return deliveryService.acceptOrderDelivery(orderId, deliveryPartnerId);
}

export async function rejectOrderDelivery(orderId, deliveryPartnerId) {
  return deliveryService.rejectOrderDelivery(orderId, deliveryPartnerId);
}

export async function confirmReachedPickupDelivery(orderId, deliveryPartnerId) {
  return deliveryService.confirmReachedPickupDelivery(orderId, deliveryPartnerId);
}

/**
 * Slide to confirm pickup (Bill uploaded)
 */
export async function confirmPickupDelivery(
  orderId,
  deliveryPartnerId,
  billImageUrl,
) {
  return deliveryService.confirmPickupDelivery(
    orderId,
    deliveryPartnerId,
    billImageUrl,
  );
}

export async function confirmReachedDropDelivery(orderId, deliveryPartnerId) {
  return deliveryService.confirmReachedDropDelivery(orderId, deliveryPartnerId);
}

export async function verifyDropOtpDelivery(orderId, deliveryPartnerId, otp) {
  return deliveryService.verifyDropOtpDelivery(orderId, deliveryPartnerId, otp);
}

export async function completeDelivery(orderId, deliveryPartnerId, body = {}) {
  return deliveryService.completeDelivery(orderId, deliveryPartnerId, body);
}



export async function updateOrderStatusDelivery(orderId, deliveryPartnerId, orderStatus) {
  return deliveryService.updateOrderStatusDelivery(orderId, deliveryPartnerId, orderStatus);
}

// ----- COD QR collection -----
export async function createCollectQr(
  orderId,
  deliveryPartnerId,
  customerInfo = {},
) {
  return paymentService.createCollectQr(orderId, deliveryPartnerId, customerInfo);
}


export async function getPaymentStatus(orderId, deliveryPartnerId) {
  return paymentService.getPaymentStatus(orderId, deliveryPartnerId);
}

export async function switchToCash(orderId, deliveryPartnerId) {
  return paymentService.switchToCash(orderId, deliveryPartnerId);
}


// ----- Admin -----

function escapeAdminSearchRegex(value) {
  return String(value || '').slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function appendAdminAndCondition(filter, condition) {
  if (!condition || Object.keys(condition).length === 0) return;
  if (!filter.$and) filter.$and = [];
  filter.$and.push(condition);
}

async function applyAdminOrderSearchFilter(filter, searchRaw) {
  const search = String(searchRaw || '').trim();
  if (!search) return;

  const escaped = escapeAdminSearchRegex(search);
  const phoneDigits = search.replace(/\D/g, '');
  const orConditions = [
    { orderId: { $regex: escaped, $options: 'i' } },
    { order_id: { $regex: escaped, $options: 'i' } },
    { customerName: { $regex: escaped, $options: 'i' } },
    { customerPhone: { $regex: escaped, $options: 'i' } },
  ];

  if (phoneDigits.length >= 4) {
    orConditions.push({ customerPhone: { $regex: phoneDigits } });
  }

  const matchingSellers = await Seller.find({
    sellerName: { $regex: escaped, $options: 'i' },
  })
    .select('_id')
    .lean();

  if (matchingSellers.length > 0) {
    orConditions.push({
      sellerId: { $in: matchingSellers.map((row) => row._id) },
    });
  }

  appendAdminAndCondition(filter, { $or: orConditions });
}

function applyAdminPaymentStatusFilter(filter, paymentStatusRaw) {
  const paymentStatus = String(paymentStatusRaw || '').trim().toLowerCase();
  if (!paymentStatus) return;

  if (paymentStatus === 'paid') {
    appendAdminAndCondition(filter, {
      $or: [
        { 'payment.status': { $in: ['paid', 'authorized'] } },
        {
          $and: [
            { 'payment.method': 'cash' },
            { orderStatus: 'delivered' },
          ],
        },
        {
          $and: [
            { 'payment.method': 'wallet' },
            { 'payment.status': { $nin: ['failed', 'refunded', 'created', 'cod_pending', 'pending_qr'] } },
          ],
        },
      ],
    });
    return;
  }

  if (paymentStatus === 'pending') {
    appendAdminAndCondition(filter, {
      $or: [
        { 'payment.status': { $in: ['created', 'cod_pending', 'pending_qr'] } },
        {
          $and: [
            { 'payment.method': 'cash' },
            { orderStatus: { $ne: 'delivered' } },
          ],
        },
      ],
    });
    return;
  }

  if (paymentStatus === 'failed') {
    filter['payment.status'] = 'failed';
    return;
  }

  if (paymentStatus === 'refunded') {
    filter['payment.status'] = 'refunded';
  }
}

function applyAdminAmountFilter(filter, minAmountRaw, maxAmountRaw) {
  const minAmount = Number(minAmountRaw);
  const maxAmount = Number(maxAmountRaw);
  const totalFilter = {};

  if (Number.isFinite(minAmount) && minAmount >= 0) {
    totalFilter.$gte = minAmount;
  }
  if (Number.isFinite(maxAmount) && maxAmount >= 0) {
    totalFilter.$lte = maxAmount;
  }
  if (Object.keys(totalFilter).length > 0) {
    filter['pricing.total'] = totalFilter;
  }
}

export async function listOrdersAdmin(query) {
  await expireStalePendingPaymentOrders();

  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 2000);
  const skip = (page - 1) * limit;
  const filter = {};

  const rawStatus =
    typeof query.status === "string" ? query.status.trim().toLowerCase() : "";
  const cancelledBy =
    typeof query.cancelledBy === "string"
      ? query.cancelledBy.trim().toLowerCase()
      : "";
  const sellerIdRaw =
    typeof query.sellerId === "string" ? query.sellerId.trim() : "";
  const zoneIdRaw =
    typeof query.zoneId === "string" ? query.zoneId.trim() : "";
  const startDateRaw =
    typeof query.startDate === "string" ? query.startDate.trim() : "";
  const endDateRaw =
    typeof query.endDate === "string" ? query.endDate.trim() : "";
  const searchRaw =
    typeof query.search === "string" ? query.search.trim() : "";
  const paymentStatusRaw =
    typeof query.paymentStatus === "string" ? query.paymentStatus.trim() : "";
  const minAmountRaw = query.minAmount;
  const maxAmountRaw = query.maxAmount;

  if (!rawStatus || rawStatus === "all") {
    filter.orderStatus = { $ne: "pending_payment" };
  }

  if (rawStatus && rawStatus !== "all") {
    const terminalCancelledStatuses = [
      "cancelled_by_user",
      "cancelled_by_seller",
      "cancelled_by_admin",
    ];

    switch (rawStatus) {
      case "pending":
        // Placed by customer; seller has not accepted yet.
        filter.orderStatus = "created";
        break;
      case "processing":
        // Active orders not delivered/cancelled, delivery partner not accepted yet.
        filter.orderStatus = {
          $nin: [
            "created",
            "delivered",
            "pending_payment",
            ...terminalCancelledStatuses,
          ],
        };
        filter.$or = [
          { "dispatch.status": { $ne: "accepted" } },
          { "dispatch.status": { $exists: false } },
          { dispatch: { $exists: false } },
        ];
        break;
      case "out-for-delivery":
        // Delivery partner accepted; not yet delivered.
        filter["dispatch.status"] = "accepted";
        filter.orderStatus = {
          $nin: ["delivered", ...terminalCancelledStatuses],
        };
        break;
      case "delivered":
        filter.orderStatus = "delivered";
        break;
      case "canceled":
      case "cancelled":
        filter.orderStatus = {
          $in: [
            "cancelled_by_user",
            "cancelled_by_seller",
            "cancelled_by_admin",
          ],
        };
        break;
      case "seller-cancelled":
        filter.orderStatus = "cancelled_by_seller";
        break;
      case "payment-failed":
        filter["payment.status"] = "failed";
        break;
      case "refunded":
        filter["payment.status"] = "refunded";
        break;
      case "offline-payments":
        filter["payment.method"] = "cash";
        filter.orderStatus = { $in: ["created", "confirmed", "delivered"] };
        break;
      default:
        break;
    }
  }

  if (cancelledBy) {
    if (cancelledBy === "seller") {
      filter.orderStatus = "cancelled_by_seller";
    } else if (cancelledBy === "user" || cancelledBy === "customer") {
      filter.orderStatus = "cancelled_by_user";
    }
  }

  if (sellerIdRaw && mongoose.Types.ObjectId.isValid(sellerIdRaw)) {
    filter.sellerId = new mongoose.Types.ObjectId(sellerIdRaw);
  }

  if (zoneIdRaw && mongoose.Types.ObjectId.isValid(zoneIdRaw)) {
    const zoneSellerIds = await Seller.find({
      zoneId: new mongoose.Types.ObjectId(zoneIdRaw),
    }).distinct("_id");
    if (filter.sellerId instanceof mongoose.Types.ObjectId) {
      filter.sellerId = {
        $in: zoneSellerIds.filter(
          (id) => String(id) === String(filter.sellerId),
        ),
      };
    } else {
      filter.sellerId = { $in: zoneSellerIds };
    }
  }

  if (startDateRaw || endDateRaw) {
    const createdAt = {};
    const start = startDateRaw ? new Date(startDateRaw) : null;
    const end = endDateRaw ? new Date(endDateRaw) : null;
    if (start && !Number.isNaN(start.getTime())) {
      createdAt.$gte = start;
    }
    if (end && !Number.isNaN(end.getTime())) {
      end.setHours(23, 59, 59, 999);
      createdAt.$lte = end;
    }
    if (Object.keys(createdAt).length > 0) {
      filter.createdAt = createdAt;
    }
  }

  await applyAdminOrderSearchFilter(filter, searchRaw);
  applyAdminPaymentStatusFilter(filter, paymentStatusRaw);
  applyAdminAmountFilter(filter, minAmountRaw, maxAmountRaw);
  Object.assign(filter, orderFulfilmentModeFilter(query.fulfilmentMode));

  const [docs, total] = await Promise.all([
    Order.find(filter)
      .select("+deliveryOtp")
      .populate("userId", "name phone email")
      .populate("sellerId", "sellerName area city ownerPhone zoneId")
      .populate("dispatch.deliveryPartnerId", "name fullName phone phoneNumber rating totalRatings profilePhoto vehicleType vehicleName vehicleNumber totalDeliveries")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);
  const paginated = buildPaginatedResult({ docs: docs.map(d => normalizeOrderForClient(d)), total, page, limit });
  return { ...paginated, orders: paginated.data };
}

export async function assignDeliveryPartnerAdmin(
  orderId,
  deliveryPartnerId,
  adminId,
) {
  const order = await Order.findById(orderId);
  if (!order) throw new NotFoundError("Order not found");
  if (hasActiveHyperlocal(order))
    throw new ValidationError("A Shadowfax rider is already booked for this order.");
  if (order.dispatch.status === "accepted")
    throw new ValidationError("Order already accepted by partner");

  const partner = await DeliveryPartner.findById(deliveryPartnerId)
    .select("status")
    .lean();
  if (!partner || partner.status !== "approved")
    throw new ValidationError("Delivery partner not available");

    order.dispatch.status = 'assigned';
    order.dispatch.deliveryPartnerId = new mongoose.Types.ObjectId(deliveryPartnerId);
    order.dispatch.assignedAt = new Date();
    pushStatusHistory(order, {
        byRole: 'ADMIN',
        byId: adminId,
        from: order.orderStatus,
        to: order.orderStatus,
        note: 'Delivery partner assigned by admin',
    });
    await order.save();
    enqueueOrderEvent('delivery_partner_assigned', {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        deliveryPartnerId,
        adminId
    });
    return normalizeOrderForClient(order);
}

async function deleteOrderAdmin__impl(orderId, adminId) {
  const identity = buildOrderIdentityFilter(orderId);
  if (!identity) throw new ValidationError("Order id required");

  const order = await Order.findOne(identity).lean();
  if (!order) throw new NotFoundError("Order not found");

  // Only an order that never reached the customer has stock to give back. A
  // delivered order's units left on a bike; restocking them because an admin
  // tidied up the record would invent inventory that was genuinely sold.
  if (String(order.orderStatus) !== 'delivered') {
    await cancelHyperlocalOrderIfAny(order, 'Order removed', 'Seller');
    await restoreOrderStock(order);
  }

  // Keep support tickets but detach deleted order reference.
  await Promise.all([
    SupportTicket.updateMany(
      { orderId: order._id },
      { $set: { orderId: null } },
    ),
    OrderTransaction.deleteOne({
      $or: [{ orderId: order._id }, { orderReadableId: String(order._id.toString()) }],
    }),
    Order.deleteOne({ _id: order._id }),
  ]);

  // Remove realtime tracking node if present.
  try {
    const db = getFirebaseDB();
    if (db && order?.orderId) {
      await db.ref(`active_orders/${order._id.toString()}`).remove();
    }
  } catch (err) {
    logger.warn(`Delete order firebase cleanup failed: ${err?.message || err}`);
  }

  // Notify connected apps so stale UI entries can disappear without refresh.
  try {
    const io = getIO();
    if (io) {
      const payload = {
        orderMongoId: String(order._id),
        orderId: String(order._id.toString() || ""),
        deletedBy: "ADMIN",
        adminId: adminId ? String(adminId) : null,
      };

      if (order.userId) io.to(rooms.user(order.userId)).emit("order_deleted", payload);
      if (order.sellerId) io.to(rooms.seller(order.sellerId)).emit("order_deleted", payload);
      if (order.dispatch?.deliveryPartnerId) {
        io.to(rooms.delivery(order.dispatch.deliveryPartnerId)).emit("order_deleted", payload);
      }
    }
  } catch (err) {
    logger.warn(`Delete order socket emit failed: ${err?.message || err}`);
  }

  enqueueOrderEvent("order_deleted_by_admin", {
    orderMongoId: String(order._id),
    orderId: String(order._id.toString() || ""),
    adminId: adminId ? String(adminId) : null,
  });

  return {
    deleted: true,
    orderId: String(order._id.toString() || ""),
    orderMongoId: String(order._id),
  };
}

export async function updateOrderStatusAdmin(orderId, orderStatus, note = "", adminId) {
    const identity = buildOrderIdentityFilter(orderId);
    let order = await Order.findOne(identity);
    if (!order) throw new NotFoundError("Order not found");

    if (!Object.prototype.hasOwnProperty.call(STATUS_PRIORITY, String(orderStatus))) {
        throw new ValidationError(`Invalid order status: ${orderStatus}`);
    }
    if (!isStatusAdvance(order.orderStatus, orderStatus)) {
        throw new ValidationError(
            `Cannot change order status from '${order.orderStatus}' to '${orderStatus}'`,
        );
    }

    const from = order.orderStatus;
    if (String(orderStatus).includes("cancel") && order.shipment?.awb) {
        throw new ValidationError("A courier is already booked for this order. Cancel the shipment first.");
    }
    order.orderStatus = orderStatus;
    // Support has acted on it: the auto-cancel for orders nobody accepted no
    // longer applies (it sweeps 'confirmed' too, and would cancel this one).
    order.acceptanceDeadlineAt = null;

    const normalizedPaymentMethod = String(order.payment?.method || "cash").toLowerCase();
    const prevPaymentStatus = String(order.payment?.status || "cod_pending").toLowerCase();
    if (String(orderStatus) === "delivered" && normalizedPaymentMethod === "cash" && prevPaymentStatus === "cod_pending") {
        // Keep payment state consistent for COD if delivery is completed by admin override.
        order.payment.status = "paid";
    }

    pushStatusHistory(order, {
        byRole: "ADMIN",
        byId: adminId,
        from,
        to: orderStatus,
        note: note || "Status updated by admin",
    });

    await claimStatusChange(order._id, from, orderStatus);
    if (String(orderStatus).includes("cancel")) {
        // The customer's order page shows why, as it does for a store's rejection.
        const why = String(note || "").trim().slice(0, 300);
        if (why) order.cancellationReason = why;
        order.cancelledBy = "admin";
        order.cancelledAt = new Date();
        await restoreOrderStock(order);
        try {
            await applyCancellationRefund(order, { cancelledBy: 'admin' });
        } catch (err) {
            logger.warn(`Admin cancellation refund failed for order ${order._id}: ${err?.message || err}`);
            order.payment.refund = { status: "failed", amount: order.pricing?.total || 0 };
        }
    }

    await order.save();
    if (String(orderStatus).includes("cancel")) {
        await cancelHyperlocalOrderIfAny(order, note || "Cancelled by support", "Seller");
    }

    if (String(orderStatus) === "delivered") {
        try {
            const ledgerKind =
                normalizedPaymentMethod === "cash" && prevPaymentStatus === "cod_pending"
                    ? "cod_marked_paid_on_delivery"
                    : "payment_snapshot_sync";
            await orderTransactionService.updateTransactionStatus(order._id, ledgerKind, {
                status: "captured",
                recordedByRole: "ADMIN",
                recordedById: adminId,
                note: `Delivery completed from admin flow. Prev payment status: ${prevPaymentStatus}`,
            });
        } catch (err) {
            logger.warn(`updateOrderStatusAdmin delivered transaction sync failed: ${err?.message || err}`);
        }
    }

    // Notify all relevant parties
    const notifyList = [
        { ownerType: "USER", ownerId: order.userId },
        { ownerType: "SELLER", ownerId: order.sellerId },
    ];
    if (order.dispatch?.deliveryPartnerId) {
        notifyList.push({ ownerType: "DELIVERY_PARTNER", ownerId: order.dispatch.deliveryPartnerId });
    }

    const supportCopy =
        statusForCustomer(order, orderStatus, { note, bySupport: true }) ||
        { title: `Order ${orderNo(order)} updated`, body: `Support updated your order: ${String(orderStatus).replace(/_/g, " ")}.` };
    const title = supportCopy.title;
    const body = supportCopy.body;

    notifyStatusPerAudience(order, orderStatus, notifyList, {
        note,
        bySupport: true,
        refundDetail: String(orderStatus).includes("cancel") ? cancellationRefundDetail(order) : "",
        data: {
            type: "order_status_update",
            orderId: order._id.toString(),
            orderStatus: String(orderStatus || ""),
        },
    });

    // Real-time update
    try {
        const io = getIO();
        if (io) {
            const payload = {
                orderMongoId: order._id.toString(),
                orderId: order._id.toString(),
                orderStatus: order.orderStatus,
                message: body,
                title: title,
                note: order.note || "",
        statusNote: note || "",
            };
            io.to(rooms.user(order.userId)).emit("order_status_update", payload);
            io.to(rooms.seller(order.sellerId)).emit("order_status_update", payload);
            if (order.dispatch?.deliveryPartnerId) {
                io.to(rooms.delivery(order.dispatch.deliveryPartnerId)).emit("order_status_update", payload);
            }

        }
    } catch (err) {
        logger.warn(`Admin status update socket emit failed: ${err?.message || err}`);
    }

    // On accept (confirmed or preparing), a Quick order goes out to riders. It
    // must not wait on the socket server being up; Shop orders go by courier.
    if (
        order.fulfilmentMode !== "standard" &&
        (String(orderStatus) === "preparing" || String(orderStatus) === "confirmed") &&
        (String(from) !== "preparing" && String(from) !== "confirmed")
    ) {
        try {
            await tryAutoAssign(order._id);
            order = await Order.findById(order._id);
        } catch (err) {
            logger.warn(`Auto-assign in updateOrderStatusAdmin failed: ${err?.message || err}`);
        }
    }

    return normalizeOrderForClient(order);
}

/**
 * `source: 'courier'` is the courier's tracking reporting the parcel
 * delivered: the customer is told it arrived, not that support stepped in.
 */
export async function markOrderDeliveredAdmin(orderId, adminId, note = "", { source = "admin" } = {}) {
    const identity = buildOrderIdentityFilter(orderId);
    const order = await Order.findOne(identity);
    if (!order) throw new NotFoundError("Order not found");

    const from = String(order.orderStatus || "");
    if (from === "delivered") {
        throw new ValidationError("Order is already delivered");
    }
    if (from.includes("cancel") || from === "pending_payment") {
        throw new ValidationError(`Cannot mark order as delivered from status '${from}'`);
    }
    if (from === "created" && source !== "courier") {
        throw new ValidationError("The store hasn't accepted this order yet. Accept it first.");
    }
    const byCourier = source === "courier";
    const deliveredCopy = byCourier
        ? { title: `Order ${orderNo(order)} delivered ✅`, body: "Your parcel has been delivered. Hope you love it!" }
        : deliveredBySupport(order);

    const normalizedPaymentMethod = String(order.payment?.method || "cash").toLowerCase();
    const prevPaymentStatus = String(order.payment?.status || "cod_pending").toLowerCase();

    order.orderStatus = "delivered";
    order.acceptanceDeadlineAt = null;
    order.deliveryState = {
        ...(order.deliveryState?.toObject?.() || order.deliveryState || {}),
        currentPhase: "delivered",
        status: "delivered",
        deliveredAt: order.deliveryState?.deliveredAt || new Date(),
    };

    if (normalizedPaymentMethod === "cash" && prevPaymentStatus === "cod_pending") {
        order.payment.status = "paid";
    }

    pushStatusHistory(order, {
        byRole: byCourier ? "SYSTEM" : "ADMIN",
        byId: adminId,
        from,
        to: "delivered",
        note: note || "Order marked as delivered by admin",
    });

    await order.save();

    try {
        const ledgerKind =
            normalizedPaymentMethod === "cash" && prevPaymentStatus === "cod_pending"
                ? "cod_marked_paid_on_delivery"
                : "payment_snapshot_sync";
        await orderTransactionService.updateTransactionStatus(order._id, ledgerKind, {
            status: "captured",
            recordedByRole: "ADMIN",
            recordedById: adminId,
            note: `Delivery completed by admin override. Prev payment status: ${prevPaymentStatus}`,
        });
    } catch (err) {
        logger.warn(`markOrderDeliveredAdmin transaction sync failed: ${err?.message || err}`);
    }

    const orderLabel = order.order_id || order._id?.toString?.() || "";
    const notifyList = [
        { ownerType: "USER", ownerId: order.userId },
        { ownerType: "SELLER", ownerId: order.sellerId },
    ];
    if (order.dispatch?.deliveryPartnerId) {
        notifyList.push({ ownerType: "DELIVERY_PARTNER", ownerId: order.dispatch.deliveryPartnerId });
    }

    await notifyOwnersSafely(notifyList, {
        ...deliveredCopy,
        data: {
            type: "order_status_update",
            orderId: order._id.toString(),
            orderStatus: "delivered",
        },
    });

    try {
        const io = getIO();
        if (io) {
            const payload = {
                orderMongoId: order._id.toString(),
                orderId: order._id.toString(),
                orderStatus: "delivered",
                deliveryState: order.deliveryState,
                message: deliveredCopy.body,
                title: deliveredCopy.title,
            };
            io.to(rooms.user(order.userId)).emit("order_status_update", payload);
            io.to(rooms.seller(order.sellerId)).emit("order_status_update", payload);
            if (order.dispatch?.deliveryPartnerId) {
                io.to(rooms.delivery(order.dispatch.deliveryPartnerId)).emit("order_status_update", payload);
                io.to(rooms.delivery(order.dispatch.deliveryPartnerId)).emit("order_completed", payload);
            }
        }
    } catch (err) {
        logger.warn(`markOrderDeliveredAdmin socket emit failed: ${err?.message || err}`);
    }

    enqueueOrderEvent("delivery_completed", {
        orderMongoId: order._id?.toString?.(),
        orderId: order._id.toString(),
        adminId: adminId ? String(adminId) : null,
        payMethod: normalizedPaymentMethod,
        prevPayStatus: prevPaymentStatus,
        paymentStatus: order.payment?.status,
        source: byCourier ? "courier_tracking" : "admin_override",
    });

    return normalizeOrderForClient(order);
}

async function processRefundAdmin__impl(orderId, amount, adminId) {
    const identity = buildOrderIdentityFilter(orderId);
    let order = await Order.findOne(identity);
    if (!order) throw new NotFoundError("Order not found");

    const currentPaymentStatus = String(order.payment?.status || "").toLowerCase();

    if (currentPaymentStatus === "refunded") {
        throw new ValidationError("Order is already refunded");
    }

    const refundAmount = Number(amount) || order.pricing?.total || 0;
    if (refundAmount <= 0) throw new ValidationError("Invalid refund amount");
    const orderTotal = Number(order.pricing?.total) || 0;
    if (orderTotal > 0 && refundAmount > orderTotal + 0.01) {
        throw new ValidationError(`Refund cannot exceed the order total of ₹${orderTotal}`);
    }

    const refundResult = await applyCancellationRefund(order, {
        cancelledBy: 'admin',
        refundAmount,
    });

    if (!refundResult.processed) {
        if (order.isModified()) {
            await order.save();
        }
        if (refundResult.reason === 'cash_payment') {
            throw new ValidationError('Cash on Delivery orders do not require a refund');
        }
        throw new Error('Refund processing failed');
    }

    await order.save();

    try {
        await orderTransactionService.updateTransactionStatus(order._id, order.orderStatus, {
            status: 'refunded',
            note: `Refund of ₹${refundAmount} processed by admin`,
            recordedByRole: 'ADMIN',
            recordedById: adminId
        });
    } catch (err) {
        logger.warn(`Admin refund transaction sync failed: ${err?.message || err}`);
    }

    return { success: true, order: normalizeOrderForClient(order) };
}

export async function createOrderShipmentSeller(orderId, sellerId, { weightGrams, dimensions } = {}) {
  const identity = buildOrderIdentityFilter(orderId);
  const order = await Order.findOne({
    ...identity,
    sellerId: new mongoose.Types.ObjectId(sellerId),
  });
  if (!order) throw new NotFoundError("Order not found");

  if (!canExposeOrderToSeller(order)) {
    throw new ValidationError("This order is not actionable yet");
  }

  return bookOrderShipment(order, { byRole: 'SELLER', byId: sellerId, weightGrams, dimensions });
}

/**
 * Books a courier shipment for an order already loaded and checked by the
 * caller (seller or admin). Returns the existing shipment when one is booked.
 */
const SHIPMENT_BOOKABLE = ['confirmed', 'preparing', 'ready_for_pickup'];
// Orders with a booking in flight in this process: a double tap books once.
const shipmentBookingsInFlight = new Set();

export async function bookOrderShipment(order, { byRole = 'SELLER', byId = null, weightGrams, dimensions } = {}) {
  if (order.shipment?.awb) {
    return { order: normalizeOrderForClient(order), shipment: order.shipment };
  }
  if (order.fulfilmentMode !== 'standard') {
    throw new ValidationError('Quick orders are delivered by a rider, not a courier.');
  }
  if (!SHIPMENT_BOOKABLE.includes(String(order.orderStatus))) {
    throw new ValidationError(
      order.orderStatus === 'created'
        ? 'Accept the order before booking a courier.'
        : `A courier can't be booked for an order that is '${order.orderStatus}'.`,
    );
  }
  const key = String(order._id);
  if (shipmentBookingsInFlight.has(key)) {
    throw new ValidationError('A courier is already being booked for this order.');
  }
  shipmentBookingsInFlight.add(key);
  try {
    return await bookOrderShipmentNow(order, {
      byRole,
      byId,
      weightGrams: parseWeightOverride(weightGrams),
      dimensions: parseDimensionsOverride(dimensions),
    });
  } finally {
    shipmentBookingsInFlight.delete(key);
  }
}

async function bookOrderShipmentNow(order, { byRole, byId, weightGrams, dimensions }) {
  const sellerId = order.sellerId;

  const [seller, customer] = await Promise.all([
    Seller.findById(sellerId)
      .select('sellerName phone ownerPhone primaryContactNumber ownerEmail pincode location addressLine1 addressLine2 city state')
      .lean(),
    order.userId ? User.findById(order.userId).select('email').lean() : null,
  ]);
  const cashDue = order.payment?.method === 'cash' && order.payment?.status !== 'paid'
    ? order.payment?.amountDue ?? order.pricing?.total ?? 0
    : 0;
  const provider = getShippingProvider();

  let shipmentData;
  try {
    shipmentData = await provider.createShipment({
      orderId: order.orderId || order._id.toString(),
      originPincode: seller?.location?.pincode || seller?.pincode || '',
      destPincode: order.deliveryAddress?.zipCode || '',
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      customerEmail: customer?.email || '',
      deliveryAddress: order.deliveryAddress,
      sellerId: String(sellerId || ''),
      sellerName: seller?.sellerName,
      sellerPhone: seller?.primaryContactNumber || seller?.ownerPhone || seller?.phone,
      sellerEmail: seller?.ownerEmail || '',
      sellerAddress: {
        addressLine1: seller?.addressLine1 || seller?.location?.addressLine1 || '',
        addressLine2: seller?.addressLine2 || seller?.location?.addressLine2 || '',
        city: seller?.city || seller?.location?.city || '',
        state: seller?.state || seller?.location?.state || '',
      },
      items: order.items,
      subTotal: order.pricing?.subtotal,
      orderTotal: order.pricing?.total,
      codAmount: cashDue,
      paymentMethod: order.payment?.method,
      weightGrams: weightGrams ?? (await orderWeightGrams(order.items)),
      dimensions: dimensions ?? (await orderDimensions(order.items)),
    });
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    logger.error(`Courier booking for ${order._id} with ${provider.name} failed: ${err?.message || err}`);
    throw new ValidationError(`The courier did not accept this booking: ${String(err?.message || 'unknown error').slice(0, 250)}`);
  }
  // Tracking and cancelling must go to this courier even if another is chosen later.
  shipmentData = { ...shipmentData, provider: shipmentData.provider || provider.name };

  order.shipment = shipmentData;
  const prevStatus = order.orderStatus;
  order.acceptanceDeadlineAt = null;
  if (prevStatus === 'confirmed' || prevStatus === 'preparing') {
    order.orderStatus = 'ready_for_pickup';
    pushStatusHistory(order, {
      from: prevStatus,
      to: 'ready_for_pickup',
      byRole,
      byId,
      note: `Courier shipment generated: ${shipmentData.courierName} (AWB: ${shipmentData.awb})`,
    });
  }

  await order.save();
  if (order.userId) {
    notifyOwnerSafely(
      { ownerType: 'USER', ownerId: String(order.userId) },
      {
        title: 'Your order is packed',
        body: `${shipmentData.courierName} will pick it up soon. Tracking number ${shipmentData.awb}.`,
        data: { type: 'shipment_booked', orderId: String(order._id), awb: String(shipmentData.awb || '') },
      },
    ).catch(() => {});
  }
  return { order: normalizeOrderForClient(order), shipment: shipmentData };
}

export async function trackOrderShipmentSeller(orderId, sellerId) {
  const identity = buildOrderIdentityFilter(orderId);
  const order = await Order.findOne({
    ...identity,
    sellerId: new mongoose.Types.ObjectId(sellerId),
  });
  if (!order) throw new NotFoundError("Order not found");

  const awb = order.shipment?.awb;
  if (!awb) {
    throw new ValidationError("No courier shipment generated for this order yet");
  }

  const tracking = await getShippingProviderFor(order.shipment).trackShipment(awb);
  return { awb, shipment: order.shipment, tracking };
}

// ---- Activity log: these exports record who changed what (core/audit) ----
export const processRefundAdmin = audited(processRefundAdmin__impl, { action: 'refund.issue', section: 'refunds', targetType: 'order', load: (id) => { const f = buildOrderIdentityFilter(id); return f ? Order.findOne(f).lean() : Promise.resolve(null); }, label: (d) => d?.orderId || String(d?._id || ''), zone: (d) => d?.zoneId, reason: (_id, amount) => amount != null ? `Amount: ₹${amount}` : 'Full refund' });
export const deleteOrderAdmin = audited(deleteOrderAdmin__impl, { action: 'order.delete', section: 'order_management', targetType: 'order', load: (id) => { const f = buildOrderIdentityFilter(id); return f ? Order.findOne(f).lean() : Promise.resolve(null); }, label: (d) => d?.orderId || String(d?._id || ''), zone: (d) => d?.zoneId, keepFullSnapshot: true });
