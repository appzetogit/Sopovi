/**
 * Booking a courier for a Shop order.
 *
 * Shiprocket needs several calls: create the order, assign an AWB, ask for the
 * pickup, make the label. Each result is saved before the next call, so a retry
 * continues where the last try stopped and never creates a second order.
 *
 * `shipment.booking` is our own bookkeeping: `attempt` (part of the reference
 * sent to the courier), `key` (what was sent, to notice a change), `startedAt`,
 * `typedWeight` / `typedDimensions` and the retry counters. It is not sent to apps.
 */
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Order } from '../models/order.model.js';
import { User } from '../../../../core/users/user.model.js';
import { Seller } from '../../seller/models/seller.model.js';
import { ValidationError, NotFoundError, BadGatewayError } from '../../../../core/auth/errors.js';
import { logger } from '../../../../utils/logger.js';
import { getShippingProvider, getShippingProviderFor } from '../../delivery/services/shipping/index.js';
import { orderNo } from '../../shared/notificationCopy.js';
import { buildOrderIdentityFilter, normalizeOrderForClient, notifyOwnerSafely, notifyOwnersSafely, withoutBookingState } from './order.helpers.js';
import { orderParcelMetrics, parseDimensionsOverride, parseWeightOverride } from './shipmentWeight.js';

const BOOKABLE = ['confirmed', 'preparing', 'ready_for_pickup'];
/** A lock older than this was left by a server that stopped. Renewed after every step. */
const LOCK_MS = 2 * 60 * 1000;
const MAX_REFERENCES = 5;
const ALERT_AFTER_TRIES = 3;
const MAX_TRIES = 10;

export const BOOKING_BUSY = 'A courier is already being booked for this order.';

/** Query part: nobody is booking a courier for the order right now. */
export const bookingLockFree = () => ({
    $or: [{ courierBookingLockedAt: null }, { courierBookingLockedAt: { $lt: new Date(Date.now() - LOCK_MS) } }],
});

export const isBookingInProgress = async (orderMongoId) =>
    Boolean(await Order.exists({ _id: orderMongoId, courierBookingLockedAt: { $gte: new Date(Date.now() - LOCK_MS) } }));

/** Started with the courier but without an AWB: there may be an order to finish or to cancel. */
export const isHalfBooked = (s) =>
    Boolean(s && !s.awb && s.status !== 'cancelled' && (s.providerOrderId || s.booking?.startedAt));

const booksInSteps = (provider) => typeof provider?.createOrder === 'function';
const attemptOf = (s) => Number(s?.booking?.attempt) || (s?.status === 'cancelled' ? 2 : 1);
const baseReference = (order) => String(order.orderId || order.order_id || order._id);
/** One reference per booking attempt, the same on every retry of it. */
const referenceFor = (order, attempt) => (attempt > 1 ? `${baseReference(order)}-${attempt}` : baseReference(order));

/** The fields to clear once a booking is over, ready for a new one. */
export const clearedBooking = (s) => ({
    'shipment.awb': null,
    'shipment.shipmentId': null,
    'shipment.providerOrderId': null,
    'shipment.labelUrl': '',
    'shipment.pickupRequestedAt': null,
    'shipment.lastBookingError': '',
    'shipment.booking': { attempt: attemptOf(s) + 1 },
});

// ---- the lock --------------------------------------------------------------

/** Runs `work(ctx)` while holding the order's lock; null when it could not be taken. */
async function withLock(filter, work) {
    const lock = new Date();
    const order = await Order.findOneAndUpdate(
        { $and: [filter, bookingLockFree()] },
        { $set: { courierBookingLockedAt: lock } },
        { new: true },
    );
    if (!order) return null;
    const ctx = { order, lock };
    try {
        return { result: await work(ctx) };
    } finally {
        await Order.updateOne({ _id: order._id, courierBookingLockedAt: ctx.lock }, { $unset: { courierBookingLockedAt: 1 } })
            .catch((err) => logger.warn(`Courier booking lock of ${order._id} not released: ${err.message}`));
    }
}

/** Saves one step and renews the lock. Fails when the lock was lost, so two runs never mix. */
async function save(ctx, set, push) {
    const lock = new Date(Math.max(Date.now(), ctx.lock.getTime() + 1));
    const updated = await Order.findOneAndUpdate(
        { _id: ctx.order._id, courierBookingLockedAt: ctx.lock },
        { $set: { ...set, courierBookingLockedAt: lock }, ...(push ? { $push: push } : {}) },
        { new: true },
    );
    if (!updated) throw new Error('the booking took too long and was stopped');
    ctx.lock = lock;
    ctx.order = updated;
}

// ---- booking ---------------------------------------------------------------

/**
 * Books a courier for an order already loaded and checked by the caller
 * (seller or admin). An order that has an AWB answers with that one.
 */
export async function bookOrderShipment(order, { byRole = 'SELLER', byId = null, weightGrams, dimensions } = {}) {
    if (order.shipment?.awb) return finishBooked(order);
    if (order.fulfilmentMode !== 'standard') {
        throw new ValidationError('Quick orders are delivered by a rider, not a courier.');
    }
    const refuse = (status) => {
        throw new ValidationError(
            status === 'created'
                ? 'Accept the order before booking a courier.'
                : `A courier can't be booked for an order that is '${status}'.`,
        );
    };
    if (!BOOKABLE.includes(String(order.orderStatus))) refuse(order.orderStatus);
    const typed = { weightGrams: parseWeightOverride(weightGrams), dimensions: parseDimensionsOverride(dimensions) };

    const done = await withLock({ _id: order._id, orderStatus: { $in: BOOKABLE } }, async (ctx) => {
        // Booked by another request between the caller's read and the lock.
        if (ctx.order.shipment?.awb) return ctx.order;
        try {
            await bookNow(ctx, { byRole, byId, typed });
        } catch (err) {
            await noteFailure(ctx, err);
            if (err instanceof ValidationError) throw err;
            logger.error(`Courier booking for ${order._id} failed: ${err?.message || err}`);
            throw new ValidationError(`The courier did not accept this booking: ${String(err?.message || 'unknown error').slice(0, 250)}`);
        }
        return ctx.order;
    });
    if (!done) {
        const now = await Order.findById(order._id).select('orderStatus').lean();
        if (!now) throw new NotFoundError('Order not found');
        if (!BOOKABLE.includes(String(now.orderStatus))) refuse(now.orderStatus);
        throw new ValidationError(BOOKING_BUSY);
    }
    return answer(done.result);
}

const answer = (order) => ({ order: normalizeOrderForClient(order), shipment: withoutBookingState(order.shipment) });

async function noteFailure(ctx, err) {
    if (!ctx.order.shipment) return;
    await save(ctx, { 'shipment.lastBookingError': String(err?.message || err).slice(0, 300) })
        .catch((e) => logger.warn(`Booking error of ${ctx.order._id} not saved: ${e.message}`));
}

/** Everything the courier needs about the parcel, except our reference. */
async function parcelFor(order, typed) {
    const [seller, customer, usual] = await Promise.all([
        Seller.findById(order.sellerId)
            .select('sellerName phone ownerPhone primaryContactNumber ownerEmail pincode location addressLine1 addressLine2 city state')
            .lean(),
        order.userId ? User.findById(order.userId).select('email').lean() : null,
        orderParcelMetrics(order.items),
    ]);
    const cashDue = order.payment?.method === 'cash' && order.payment?.status !== 'paid'
        ? order.payment?.amountDue ?? order.pricing?.total ?? 0
        : 0;
    return {
        originPincode: seller?.location?.pincode || seller?.pincode || '',
        destPincode: order.deliveryAddress?.zipCode || '',
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        customerEmail: customer?.email || '',
        deliveryAddress: order.deliveryAddress,
        sellerId: String(order.sellerId || ''),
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
        weightGrams: typed.weightGrams ?? usual.weightGrams,
        dimensions: typed.dimensions ?? usual.dimensions,
    };
}

async function bookNow(ctx, { byRole, byId, typed }) {
    const before = ctx.order.shipment || {};
    const half = isHalfBooked(before);
    // A booking is finished with the courier it was started with.
    const provider = half ? getShippingProviderFor(before) : getShippingProvider();
    if (half && before.provider && provider.name !== before.provider) {
        throw new ValidationError(`This booking was started with ${before.provider}, which is switched off now. Ask support to cancel it first.`);
    }
    // What the seller typed on the failed try still holds unless typed again.
    const parcelTyped = {
        weightGrams: typed.weightGrams ?? (half && before.booking?.typedWeight ? before.weightGrams : undefined),
        dimensions: typed.dimensions ?? (half && before.booking?.typedDimensions ? before.dimensions : undefined),
    };
    const parcel = await parcelFor(ctx.order, parcelTyped);
    const key = crypto.createHash('sha1').update(JSON.stringify(parcel)).digest('hex');

    const start = (attempt) => save(ctx, {
        shipment: {
            provider: provider.name,
            weightGrams: parcel.weightGrams,
            dimensions: parcel.dimensions,
            // The last cancelled number stays for reference.
            ...(before.cancelledAwb ? { cancelledAwb: before.cancelledAwb } : {}),
            booking: {
                attempt,
                key,
                startedAt: new Date(),
                typedWeight: parcelTyped.weightGrams !== undefined,
                typedDimensions: parcelTyped.dimensions !== undefined,
            },
        },
    });
    const booked = (fields) => {
        const from = ctx.order.orderStatus;
        const moves = from === 'confirmed' || from === 'preparing';
        const set = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`shipment.${k}`, v]));
        return save(
            ctx,
            { ...set, 'shipment.lastBookingError': '', acceptanceDeadlineAt: null, ...(moves ? { orderStatus: 'ready_for_pickup' } : {}) },
            moves && {
                statusHistory: {
                    at: new Date(), byRole, byId: byId || undefined, from, to: 'ready_for_pickup',
                    note: `Courier shipment generated: ${fields.courierName} (AWB: ${fields.awb})`,
                },
            },
        );
    };

    if (!booksInSteps(provider)) {
        const attempt = attemptOf(before);
        const { provider: name, ...shipment } = await provider.createShipment({ ...parcel, orderId: referenceFor(ctx.order, attempt) });
        await start(attempt);
        await booked({ ...shipment, provider: name || provider.name, pickupRequestedAt: new Date() });
        tellCustomerPacked(ctx.order);
        return;
    }

    provider.validateBooking?.(parcel);
    const sameParcel = half && before.booking?.key === key;
    if (!sameParcel || !before.shipmentId) {
        await createWithCourier(ctx, { provider, parcel, before, half, sameParcel, start });
    }

    const { shipmentId } = ctx.order.shipment;
    let assigned;
    try {
        assigned = await provider.assignAwb(shipmentId);
    } catch (err) {
        // The AWB may exist although this answer, or an earlier one, was lost.
        const reference = referenceFor(ctx.order, attemptOf(ctx.order.shipment));
        const found = await provider.findOrderByReference(reference).catch(() => null);
        if (found?.cancelled) {
            await save(ctx, { ...clearedBooking(ctx.order.shipment), 'shipment.status': 'cancelled' });
            throw new ValidationError('This booking was cancelled in the courier\'s panel. Please book again.');
        }
        if (!found?.awb || found.shipmentId !== shipmentId) throw err;
        assigned = { awb: found.awb, courierName: found.courierName, etd: null };
    }
    try {
        await booked({ ...assigned, labelUrl: '' });
    } catch (err) {
        logger.error(`[CRITICAL] AWB ${assigned.awb} of order ${ctx.order._id} was booked but not saved: ${err.message}`);
        throw err;
    }
    tellCustomerPacked(ctx.order);
    // The parcel is booked: a failure from here on is retried, not reported as a failed booking.
    await pickupAndLabel(ctx, provider);
}

/** Leaves ctx.order.shipment with the courier's order and shipment ids, creating at most one order. */
async function createWithCourier(ctx, { provider, parcel, before, half, sameParcel, start }) {
    let attempt = attemptOf(before);
    if (half && before.providerOrderId && !sameParcel) {
        // Weight, address or amount changed: the courier must not use the old ones.
        await provider.cancelShipment(before.providerOrderId);
        await save(ctx, clearedBooking(before));
        attempt += 1;
    }
    for (let i = 0; i < MAX_REFERENCES; i += 1) {
        const reference = referenceFor(ctx.order, attempt);
        // Fails when Shiprocket can't be asked: never create an order blindly.
        const found = await provider.findOrderByReference(reference);
        const ours = half && before.booking?.startedAt && attempt === attemptOf(before);
        if (found && !found.cancelled) {
            if (found.awb && !ours) {
                throw new ValidationError(`Order ${reference} already has a parcel in the courier's panel (AWB ${found.awb}). Ask support to check it.`);
            }
            if (!(ours && sameParcel && found.shipmentId)) {
                await provider.cancelShipment(found.providerOrderId);
                attempt += 1;
                continue;
            }
        } else if (found) {
            attempt += 1;
            continue;
        }
        await start(attempt);
        const created = found || (await provider.createOrder({ ...parcel, orderId: reference }));
        await save(ctx, { 'shipment.providerOrderId': created.providerOrderId, 'shipment.shipmentId': created.shipmentId });
        return;
    }
    throw new Error('too many earlier orders with this number; check the courier\'s panel');
}

/** Asks for the pickup and the label where still missing. Never throws. */
async function pickupAndLabel(ctx, provider) {
    const s = () => ctx.order.shipment;
    const { shipmentId } = s();
    if (!s().pickupRequestedAt) {
        try {
            await provider.requestPickup(shipmentId);
            await save(ctx, { 'shipment.pickupRequestedAt': new Date() });
        } catch (err) {
            const tries = (Number(s().booking?.pickupTries) || 0) + 1;
            logger.warn(`Courier pickup for order ${ctx.order._id}, try ${tries}: ${err.message}`);
            await save(ctx, { 'shipment.booking.pickupTries': tries }).catch(() => {});
            if (tries === ALERT_AFTER_TRIES) {
                tellAdmins(ctx.order, 'Courier pickup not arranged', `Nobody has been asked to collect order ${orderNo(ctx.order)} (AWB ${s().awb}). Request the pickup in the courier's panel.`);
            }
        }
    }
    if (!s().labelUrl) {
        try {
            const labelUrl = await provider.generateLabel(shipmentId);
            if (labelUrl) await save(ctx, { 'shipment.labelUrl': labelUrl });
        } catch (err) {
            logger.warn(`Courier label for order ${ctx.order._id}: ${err.message}`);
        }
    }
}

const needsPickupOrLabel = (s) =>
    Boolean(s?.awb && s.shipmentId && s.booking?.startedAt && (!s.pickupRequestedAt || !s.labelUrl));

/** Book pressed again on a booked order: same AWB, and whatever was left undone is done. */
async function finishBooked(order) {
    const s = order.shipment;
    if (order.orderStatus !== 'ready_for_pickup' || !needsPickupOrLabel(s)) return answer(order);
    const provider = getShippingProviderFor(s);
    if (provider.name !== s.provider || !booksInSteps(provider)) return answer(order);
    const done = await withLock({ _id: order._id, 'shipment.awb': s.awb }, async (ctx) => {
        await pickupAndLabel(ctx, provider);
        return ctx.order;
    });
    return answer(done?.result || order);
}

function tellCustomerPacked(order) {
    if (!order.userId) return;
    const { courierName, awb } = order.shipment;
    notifyOwnerSafely(
        { ownerType: 'USER', ownerId: String(order.userId) },
        {
            title: 'Your order is packed',
            body: `${courierName} will pick it up soon. Tracking number ${awb}.`,
            data: { type: 'shipment_booked', orderId: String(order._id), awb: String(awb || '') },
        },
    ).catch(() => {});
}

function tellAdmins(order, title, body) {
    notifyOwnersSafely([{ ownerType: 'ADMIN', ownerId: 'GLOBAL' }], {
        title,
        body,
        data: { type: 'admin_alert_courier', orderId: String(order._id), link: '/admin/shop/shipments' },
    }).catch(() => {});
}

// ---- label -----------------------------------------------------------------

/**
 * The seller's shipping label, made again when it is missing (or `refresh`).
 * Only ever asks for the label of the shipment already booked: no order, no AWB.
 */
export async function getShipmentLabelSeller(orderId, sellerId, { refresh = false } = {}) {
    const identity = buildOrderIdentityFilter(orderId);
    const order = identity && await Order.findOne({ ...identity, sellerId: new mongoose.Types.ObjectId(sellerId) }).lean();
    if (!order) throw new NotFoundError('Order not found');
    const s = order.shipment;
    if (!s?.awb) {
        throw new ValidationError(
            s?.status === 'cancelled'
                ? 'This shipment was cancelled. Book the courier again.'
                : 'No courier shipment generated for this order yet',
        );
    }
    if (s.labelUrl && !refresh) return { awb: s.awb, labelUrl: s.labelUrl };

    const provider = getShippingProviderFor(s);
    const canMake = typeof provider.generateLabel === 'function' && (!s.provider || provider.name === s.provider);
    if (!canMake) {
        if (s.labelUrl) return { awb: s.awb, labelUrl: s.labelUrl };
        throw new ValidationError('The label is not ready yet. Please try again in a minute.');
    }
    let labelUrl = '';
    try {
        labelUrl = await provider.generateLabel(s.shipmentId);
    } catch (err) {
        logger.warn(`Courier label for order ${order._id}: ${err.message}`);
        if (err.unavailable || /login failed/i.test(err.message)) {
            throw new BadGatewayError('The courier service is not answering. Please try again.');
        }
    }
    if (!labelUrl) throw new ValidationError('The label is not ready yet. Please try again in a minute.');
    // Only for the parcel it was made for: it may have been cancelled meanwhile.
    await Order.updateOne({ _id: order._id, 'shipment.awb': s.awb }, { $set: { 'shipment.labelUrl': labelUrl } });
    return { awb: s.awb, labelUrl };
}

// ---- cancelled orders and unfinished pickups -------------------------------

/** After an order is cancelled: cancels the courier order a failed booking left behind. */
export async function releaseHalfBooking(orderMongoId) {
    const order = await Order.findById(orderMongoId).lean();
    const s = order?.shipment;
    if (!isHalfBooked(s) || !String(order.orderStatus).startsWith('cancelled')) return false;
    try {
        const provider = getShippingProviderFor(s);
        if (s.provider && provider.name !== s.provider) throw new Error(`${s.provider} is switched off`);
        let { providerOrderId } = s;
        if (!providerOrderId) {
            const found = await provider.findOrderByReference?.(referenceFor(order, attemptOf(s)));
            providerOrderId = found && !found.cancelled ? found.providerOrderId : '';
        }
        if (providerOrderId) await provider.cancelShipment(providerOrderId);
        await Order.updateOne(
            { _id: order._id, 'shipment.awb': { $in: [null, ''] } },
            { $set: { ...clearedBooking(s), 'shipment.status': 'cancelled', 'shipment.cancelledAt': new Date() } },
        );
        return true;
    } catch (err) {
        const tries = (Number(s.booking?.cancelTries) || 0) + 1;
        logger.warn(`Courier order of cancelled order ${order._id} not cancelled, try ${tries}: ${err.message}`);
        await Order.updateOne({ _id: order._id }, { $set: { 'shipment.booking.cancelTries': tries } });
        if (tries === ALERT_AFTER_TRIES) {
            tellAdmins(order, 'Cancel an order in the courier\'s panel', `Order ${orderNo(order)} is cancelled, but its unshipped order is still in the courier's panel.`);
        }
        return false;
    }
}

/** Runs with the tracking sync: pickups still to ask for, and leftovers of cancelled orders. */
export async function finishPendingCourierWork({ limit = 50 } = {}) {
    const counts = { pickups: 0, released: 0 };
    const noAwb = { $in: [null, ''] };
    const pickups = await Order.find({
        fulfilmentMode: 'standard',
        orderStatus: 'ready_for_pickup',
        'shipment.awb': { $exists: true, $nin: [null, ''] },
        'shipment.booking.startedAt': { $exists: true },
        'shipment.pickupRequestedAt': null,
        'shipment.booking.pickupTries': { $not: { $gte: MAX_TRIES } },
    }).limit(limit);
    for (const order of pickups) {
        try {
            const { shipment } = await finishBooked(order);
            if (shipment?.pickupRequestedAt) counts.pickups += 1;
        } catch (err) {
            logger.warn(`Courier pickup retry for ${order._id} failed: ${err.message}`);
        }
    }
    const leftovers = await Order.find({
        fulfilmentMode: 'standard',
        orderStatus: /^cancelled/,
        'shipment.awb': noAwb,
        'shipment.status': { $ne: 'cancelled' },
        'shipment.booking.startedAt': { $exists: true },
        'shipment.booking.cancelTries': { $not: { $gte: MAX_TRIES } },
    }).select('_id').limit(limit).lean();
    for (const { _id } of leftovers) {
        if (await releaseHalfBooking(_id)) counts.released += 1;
    }
    return counts;
}
