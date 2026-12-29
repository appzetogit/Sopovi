/**
 * What a courier's tracking answer does to a Shop order. One path for all who
 * ask: the 30-minute job, the admin, both apps and the couriers' callbacks.
 */
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Order } from '../models/order.model.js';
import { ValidationError, NotFoundError } from '../../../../core/auth/errors.js';
import { logger } from '../../../../utils/logger.js';
import { getIO, rooms } from '../../../../config/socket.js';
import { getShippingProviderFor } from '../../delivery/services/shipping/index.js';
import { orderNo, rupees } from '../../shared/notificationCopy.js';
import { buildOrderIdentityFilter, isStatusAdvance, notifyOwnersSafely, withoutBookingState } from './order.helpers.js';
import { bookingLockFree, clearedBooking } from './courierBooking.service.js';
import { captureTrackingEvents } from './courierOps.service.js';
import { markOrderDeliveredAdmin } from './order.service.js';

/** Order statuses in which the parcel is still at the store. */
export const AT_THE_STORE = ['confirmed', 'preparing', 'ready_for_pickup'];
/** Courier statuses that mean the parcel has left the store. */
export const LEFT_THE_STORE = [
    'picked_up', 'in_transit', 'out_for_delivery', 'undelivered', 'lost', 'damaged', 'destroyed',
    'rto_initiated', 'rto_in_transit', 'rto_delivered',
];
const isCancelledOrder = (order) => String(order.orderStatus).includes('cancel');

// ---- telling people --------------------------------------------------------

const push = (ownerType, ownerId, title, body, data) => {
    if (!ownerId) return;
    notifyOwnersSafely([{ ownerType, ownerId: String(ownerId) }], { title, body, data })?.catch?.(() => {});
};
const idsOf = (order, orderStatus = order.orderStatus) => ({ orderId: String(order._id), orderMongoId: String(order._id), orderStatus });
const tellAdmins = (order, title, body) => push('ADMIN', 'GLOBAL', title, body, {
    type: 'admin_alert_courier', orderId: String(order._id), link: '/admin/shop/shipments',
});

function emit(order, event, payload, { customer = true, seller = true } = {}) {
    try {
        const io = getIO();
        if (!io) return;
        if (customer && order.userId) io.to(rooms.user(order.userId)).emit(event, payload);
        if (seller) io.to(rooms.seller(order.sellerId)).emit(event, payload);
    } catch (err) {
        logger.warn(`Courier socket update for ${order._id} failed: ${err?.message || err}`);
    }
}

/** Once, when the order becomes picked_up: the customer is told, both apps refresh. */
function tellShipped(order, status) {
    const { courierName = 'The courier', awb } = order.shipment;
    const title = `Order ${orderNo(order)} shipped`;
    const message = `${courierName} has your parcel. Tracking number ${awb}.`;
    const ids = idsOf(order, 'picked_up');
    // First heard of at a later step: that step has its own message, "shipped" would be old news.
    const isNews = status === 'picked_up' || status === 'in_transit';
    if (isNews) push('USER', order.userId, title, message, { type: 'order_status_update', ...ids });
    emit(order, 'order_status_update', { ...ids, shipmentStatus: status, ...(isNews ? { title, message } : {}) });
}

/** The message for a courier step: { key, title, body } for the customer, plus who else hears of it. */
function stepMessage(order, status, attempts) {
    const no = orderNo(order);
    const courier = order.shipment.courierName || 'The courier';
    const { payment } = order;
    const due = payment?.method === 'cash' && payment?.status !== 'paid' ? Number(payment.amountDue ?? order.pricing?.total) || 0 : 0;
    // A second attempt is news again, so the attempt is part of the key.
    if (status === 'out_for_delivery') {
        return { key: `ofd_${attempts}`, title: `Order ${no} is out for delivery`, body: `${courier} is bringing your parcel today.${due > 0 ? ` Please keep ${rupees(due)} ready.` : ''}` };
    }
    if (status === 'undelivered') {
        return { key: `undelivered_${attempts}`, title: `Order ${no} could not be delivered`, body: `${courier} could not hand over your parcel. Please keep your phone reachable for the next try.` };
    }
    if (status.startsWith('rto_')) {
        return { key: 'returning', title: `Order ${no} is going back`, body: 'Your parcel could not be delivered and is going back to the store.', store: 'The parcel could not be delivered and is coming back to your store.' };
    }
    if (['lost', 'damaged', 'destroyed'].includes(status)) {
        return { key: 'problem', title: `Problem with order ${no}`, body: 'The courier reported a problem with your parcel. Our support team is looking into it.', store: `${courier} reported the parcel as ${status}.`, admins: true };
    }
    return null;
}

/** Tells the customer (and store, admins) about a step, once per order and step. */
async function tellStep(order, awb, status) {
    const attempts = Number(order.shipment.ndr?.attempts) || 0;
    const m = stepMessage(order, status, attempts);
    if (!m) return;
    const claimed = await Order.updateOne(
        { _id: order._id, 'shipment.awb': awb, 'shipment.booking.told': { $ne: m.key } },
        { $push: { 'shipment.booking.told': m.key } },
    );
    if (!claimed.modifiedCount) return;
    const data = { type: 'order_status_update', ...idsOf(order), shipmentStatus: status };
    push('USER', order.userId, m.title, m.body, data);
    if (m.store) push('SELLER', order.sellerId, m.title, m.store, data);
    if (m.admins) tellAdmins(order, m.title, `${m.store} AWB ${awb}.`);
}

// ---- a cancelled tracking number -------------------------------------------

/**
 * What the courier's panel did to a parcel whose number is dead or silent.
 * Shiprocket's tracking has no status for it, and changing the courier there
 * also cancels the old number, so the order itself is asked.
 * null: nothing certain, look again next time.
 */
async function panelChange(order, status) {
    if (status && status !== 'cancelled') return null;
    const { awb, providerOrderId } = order.shipment;
    const provider = getShippingProviderFor(order.shipment);
    if (typeof provider.orderState !== 'function' || !providerOrderId) return status ? { kind: 'cancelled' } : null;
    let state;
    try {
        state = await provider.orderState(providerOrderId);
    } catch (err) {
        logger.warn(`Courier order of ${order._id} could not be checked: ${err?.message || err}`);
        return null;
    }
    if (state.cancelled) return { kind: 'cancelled' };
    if (state.awb && state.awb !== awb) return { kind: 'moved', awb: state.awb, courierName: state.courierName };
    // Only the number was cancelled: the courier still holds the order, ready for a new one.
    if (!state.awb && status === 'cancelled') return { kind: 'cancelled', orderAlive: true };
    return null;
}

/** The parcel was given to another courier in the panel: same order, new number. */
async function adoptNewNumber(order, change) {
    const { awb } = order.shipment;
    const moved = await Order.findOneAndUpdate(
        { _id: order._id, 'shipment.awb': awb, ...bookingLockFree() },
        {
            $set: {
                'shipment.awb': change.awb,
                'shipment.courierName': change.courierName || order.shipment.courierName,
                'shipment.status': null,
                'shipment.etd': null,
                'shipment.cancelledAwb': awb,
                // The label is for the old number, and the new courier may not have been asked to collect.
                'shipment.labelUrl': '',
                'shipment.pickupRequestedAt': null,
                'shipment.booking.pickupTries': 0,
                'shipment.booking.startedAt': order.shipment.booking?.startedAt || new Date(),
            },
            $push: { statusHistory: { at: new Date(), byRole: 'SYSTEM', from: order.orderStatus, to: order.orderStatus, note: `Courier changed in the courier's panel (AWB ${awb} to ${change.awb})` } },
        },
        { new: true },
    ).lean();
    if (!moved || isCancelledOrder(moved)) return;
    if (AT_THE_STORE.includes(moved.orderStatus)) {
        push('SELLER', moved.sellerId, `Order ${orderNo(moved)}: courier changed`, `The new tracking number is ${change.awb}. Print the new label.`, {
            type: 'shipment_changed', orderId: String(moved._id), awb: change.awb,
        });
    }
    emit(moved, 'order_status_update', idsOf(moved), { customer: moved.orderStatus !== 'ready_for_pickup' });
}

/**
 * Frees an order whose parcel was cancelled in the courier's panel, so it can
 * be booked again or cancelled. The order itself is never cancelled here.
 */
async function releaseCancelledShipment(order, { orderAlive = false } = {}) {
    const s = order.shipment;
    const { awb } = s;
    const now = new Date();
    const facts = {
        'shipment.cancelledAt': now,
        'shipment.cancelledAwb': awb,
        'shipment.cancelReason': 'Cancelled in the courier panel',
        'shipment.lastTrackedAt': now,
    };
    const freed = await Order.findOneAndUpdate(
        { _id: order._id, 'shipment.awb': awb, orderStatus: { $in: AT_THE_STORE }, ...bookingLockFree() },
        {
            $set: orderAlive
                // Keeps the courier's order, so the next booking asks for a number on it instead of a second order.
                ? { ...facts, 'shipment.awb': null, 'shipment.status': null, 'shipment.labelUrl': '', 'shipment.pickupRequestedAt': null, 'shipment.booking.pickupTries': 0, 'shipment.booking.told': [] }
                : { ...clearedBooking(s), ...facts, 'shipment.status': 'cancelled' },
            $push: { statusHistory: { at: now, byRole: 'SYSTEM', from: order.orderStatus, to: order.orderStatus, note: `Courier shipment cancelled in the courier's panel (AWB ${awb})` } },
        },
        { new: true },
    ).lean();
    if (freed) {
        push('SELLER', freed.sellerId, `Order ${orderNo(freed)}: courier cancelled`, 'The courier booking was cancelled. Please book the courier again.', {
            type: 'shipment_cancelled', orderId: String(freed._id), awb,
        });
        emit(freed, 'shipment_cancelled', { ...idsOf(freed), awb }, { customer: false });
        emit(freed, 'order_status_update', idsOf(freed), { customer: false });
        return true;
    }
    // Already handed over, delivered or cancelled: only noted. Being booked right now: next time.
    const noted = await Order.findOneAndUpdate(
        { _id: order._id, 'shipment.awb': awb, orderStatus: { $nin: AT_THE_STORE }, 'shipment.status': { $nin: ['cancelled', 'delivered', 'rto_received'] } },
        { $set: { 'shipment.status': 'cancelled', 'shipment.cancelledAt': now, 'shipment.lastTrackedAt': now } },
        { new: true },
    ).lean();
    if (noted && !isCancelledOrder(noted)) {
        tellAdmins(noted, `Check order ${orderNo(noted)}`, `The courier says parcel ${awb} is cancelled, but the order is already '${String(noted.orderStatus).replace(/_/g, ' ')}'.`);
    }
    return false;
}

// ---- applying an answer ----------------------------------------------------

/** Writes a tracking answer to the order. Returns { orderDelivered }. */
export async function applyTracking(order, tracking, { adminId = null } = {}) {
    const { awb } = order.shipment;
    const status = String(tracking?.currentStatus || '').toLowerCase();
    const now = new Date();

    const change = await panelChange(order, status);
    if (change?.kind === 'moved') await adoptNewNumber(order, change);
    if (change?.kind === 'cancelled') await releaseCancelledShipment(order, change);

    const known = status && status !== 'cancelled';
    const etd = tracking?.etd instanceof Date && !Number.isNaN(tracking.etd.getTime()) ? tracking.etd : null;
    // Always stamped, also without news: the job takes the longest-unchecked parcels first.
    await Order.updateOne({ _id: order._id, 'shipment.awb': awb }, { $set: { 'shipment.lastTrackedAt': now, ...(etd ? { 'shipment.etd': etd } : {}) } });
    if (!known) return { orderDelivered: false };

    // An RTO the seller already received stays received whatever the courier
    // says, and a late scan never takes a delivered parcel back.
    const written = await Order.updateOne(
        { _id: order._id, 'shipment.awb': awb, 'shipment.status': { $nin: ['rto_received', 'delivered'] } },
        { $set: { 'shipment.status': status } },
    );
    try {
        await captureTrackingEvents(order._id, awb, tracking);
    } catch (err) {
        logger.warn(`NDR/RTO capture for ${order._id} failed: ${err?.message || err}`);
    }

    // Once the courier has the parcel the order is on its way: the customer's
    // page says Shipped and it can no longer be cancelled as if still at the store.
    let moved = false;
    if (LEFT_THE_STORE.includes(status) && isStatusAdvance(order.orderStatus, 'picked_up') && !isCancelledOrder(order)) {
        const res = await Order.updateOne(
            { _id: order._id, orderStatus: order.orderStatus },
            {
                $set: { orderStatus: 'picked_up' },
                $push: { statusHistory: { at: now, byRole: 'SYSTEM', from: order.orderStatus, to: 'picked_up', note: `Courier picked up (AWB ${awb})` } },
            },
        );
        moved = Boolean(res.modifiedCount);
        if (moved) tellShipped(order, status);
    }

    if (status === 'delivered') {
        if (!isStatusAdvance(order.orderStatus, 'delivered') || isCancelledOrder(order)) return { orderDelivered: false };
        try {
            await markOrderDeliveredAdmin(String(order._id), adminId, `Courier tracking reports delivered (AWB ${awb})`, { source: 'courier' });
            return { orderDelivered: true };
        } catch (err) {
            logger.warn(`Tracking-based delivery of ${order._id} skipped: ${err?.message || err}`);
            return { orderDelivered: false };
        }
    }

    const fresh = await Order.findById(order._id).select('order_id orderId orderStatus userId sellerId shipment payment pricing.total').lean();
    if (written.matchedCount && fresh && !isCancelledOrder(fresh) && fresh.orderStatus !== 'delivered') {
        if (!moved && order.shipment.status !== status) {
            // The website shows a pop-up for each 'ready_for_pickup' update, so the customer's is left out then.
            emit(fresh, 'order_status_update', { ...idsOf(fresh), shipmentStatus: status }, { customer: fresh.orderStatus !== 'ready_for_pickup' });
        }
        await tellStep(fresh, awb, status);
    }
    return { orderDelivered: false };
}

/** Asks the courier and writes the answer down. */
export async function trackAndApply(order, { adminId = null } = {}) {
    const tracking = await getShippingProviderFor(order.shipment).trackShipment(order.shipment.awb);
    const { orderDelivered } = await applyTracking(order, tracking, { adminId });
    return { tracking, orderDelivered };
}

// ---- the apps --------------------------------------------------------------

const APP_MAX_AGE_MS = 2 * 60 * 1000;
const WEBHOOK_MAX_AGE_MS = 20 * 1000;
const FAILED_MAX_AGE_MS = 30 * 1000;
const MAX_REMEMBERED = 500;
const recent = new Map(); // awb -> { at, failed, work }

/** Tests start clean with this. */
export const clearTrackingCache = () => recent.clear();

/** trackAndApply, but one courier call per parcel and `maxAgeMs`, however often the apps ask. */
function refreshShipment(order, maxAgeMs = APP_MAX_AGE_MS) {
    const { awb } = order.shipment;
    const hit = recent.get(awb);
    if (hit && Date.now() - hit.at < (hit.failed ? FAILED_MAX_AGE_MS : maxAgeMs)) return hit.work;
    const entry = { at: Date.now(), failed: false, work: trackAndApply(order) };
    entry.work.catch(() => { entry.failed = true; });
    recent.delete(awb);
    recent.set(awb, entry);
    if (recent.size > MAX_REMEMBERED) recent.delete(recent.keys().next().value);
    return entry.work;
}

async function loadOrder(orderId, owner) {
    const identity = buildOrderIdentityFilter(orderId);
    const order = identity && await Order.findOne({ ...identity, ...owner });
    if (!order) throw new NotFoundError('Order not found');
    return order;
}

/** GET /seller/orders/:orderId/shipment/track */
export async function trackOrderShipmentSeller(orderId, sellerId) {
    const order = await loadOrder(orderId, { sellerId: new mongoose.Types.ObjectId(sellerId) });
    const awb = order.shipment?.awb;
    if (!awb) {
        throw new ValidationError(
            order.shipment?.status === 'cancelled'
                ? 'This shipment was cancelled. Book the courier again.'
                : 'No courier shipment generated for this order yet',
        );
    }
    const { tracking } = await refreshShipment(order);
    const fresh = await Order.findById(order._id).select('shipment').lean();
    return { awb: fresh?.shipment?.awb || null, shipment: withoutBookingState(fresh?.shipment || order.shipment), tracking };
}

/**
 * GET /orders/:orderId/shipment/track. `shipment` is null until there is a
 * tracking number. When the courier does not answer, the last known status is
 * returned with `refreshed: false`.
 */
export async function trackOrderShipmentUser(orderId, userId) {
    const order = await loadOrder(orderId, { userId: new mongoose.Types.ObjectId(userId) });
    if (!order.shipment?.awb) return { shipment: null, events: [], refreshed: true };
    let tracking = null;
    try {
        ({ tracking } = await refreshShipment(order));
    } catch (err) {
        logger.warn(`Customer tracking for ${order._id} failed: ${err?.message || err}`);
    }
    const s = (await Order.findById(order._id).select('shipment').lean())?.shipment;
    if (!s?.awb) return { shipment: null, events: [], refreshed: true };
    const time = (e) => (e.timestamp ? new Date(e.timestamp).getTime() || 0 : 0);
    // The number changed just now: the scans read above belong to the old one.
    const scans = s.awb === order.shipment.awb ? tracking?.trackingEvents || [] : [];
    return {
        shipment: { awb: s.awb, courierName: s.courierName || '', etd: s.etd || null, status: s.status || 'manifested' },
        events: [...scans].sort((a, b) => time(b) - time(a)).map((e) => ({
            status: e.status || '', activity: e.activity || '', location: e.location || '', at: e.timestamp || null,
        })),
        refreshed: Boolean(tracking),
    };
}

// ---- Shiprocket's callback -------------------------------------------------

function isCourierCallback(headers) {
    const expected = String(process.env.COURIER_WEBHOOK_TOKEN || '').trim();
    if (!expected) {
        logger.warn('Courier update refused: COURIER_WEBHOOK_TOKEN is not set');
        return false;
    }
    const digest = (v) => crypto.createHash('sha256').update(String(v || '').trim()).digest();
    return crypto.timingSafeEqual(digest(headers['x-api-key']), digest(expected));
}

/**
 * POST /webhooks/courier-updates. Only says "look at this parcel": the status
 * in the body is ignored and read from Shiprocket itself. Answered at once,
 * because Shiprocket switches off a slow address.
 */
export function courierUpdateWebhook(req, res) {
    if (!isCourierCallback(req.headers || {})) return res.status(401).json({ success: false, message: 'Unauthorized' });
    res.status(200).json({ success: true });
    const { awb } = req.body || {};
    if (typeof awb !== 'string' && typeof awb !== 'number') return undefined;
    return refreshByAwb(String(awb).trim()).catch((err) => logger.warn(`Courier update for ${String(awb).slice(0, 40)} failed: ${err?.message || err}`));
}

async function refreshByAwb(awb) {
    if (!awb) return;
    const order = await Order.findOne({ fulfilmentMode: 'standard', 'shipment.provider': 'shiprocket', 'shipment.awb': awb });
    if (order) await refreshShipment(order, WEBHOOK_MAX_AGE_MS);
}
