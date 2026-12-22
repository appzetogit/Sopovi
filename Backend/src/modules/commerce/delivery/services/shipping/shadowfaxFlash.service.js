import crypto from 'crypto';
import { Order } from '../../../orders/models/order.model.js';
import { Seller } from '../../../seller/models/seller.model.js';
import { getQuickHyperlocalProvider, getShadowfaxWebhookSecret, getShippingProviderFor } from './index.js';
import { normalizeShadowfaxStatus } from './shadowfax.provider.js';
import { isStatusAdvance, notifyOwnerSafely, notifyOwnersSafely } from '../../../orders/services/order.helpers.js';
import { parseGeoPoint } from '../../../shared/geo.utils.js';
import { logger } from '../../../../../utils/logger.js';

const FLASH_TO_ORDER_STATUS = {
    DISPATCHED: 'picked_up',
    PICKED_UP: 'picked_up',
    ARRIVED_CUSTOMER_DOORSTEP: 'picked_up',
    DELIVERED: 'delivered',
};

/** Shadowfax gave the order up: CANCELLED, CANCELED, CANCELLED_BY_..., REJECTED. */
const isFlashCancelled = (status) => /^(CANCEL|REJECTED)/.test(String(status || ''));
const FLASH_DONE = ['DELIVERED', 'CANCELLED'];
const isOrderCancelled = (order) => String(order?.orderStatus || '').includes('cancel');

/** Whether a Shadowfax rider is booked for this order and still on it. */
export function hasActiveHyperlocal(order) {
    const h = order?.hyperlocal;
    return Boolean(h?.sfxOrderId) && !h.releasedAt && !FLASH_DONE.includes(h.status) && !isFlashCancelled(h.status);
}

const alertAdmins = (order, title, body) => notifyOwnersSafely(
    [{ ownerType: 'ADMIN', ownerId: 'GLOBAL' }],
    { title, body, data: { type: 'admin_alert_hyperlocal', orderId: String(order._id) } },
).catch(() => {});

/**
 * Attempts to dispatch a Quick Commerce order via Shadowfax Flash when enabled.
 * Returns null if Flash is not configured/enabled or if pickup/drop coordinates
 * are missing (so caller falls back to internal riders).
 */
export async function dispatchQuickOrderViaShadowfax(order) {
    const flash = getQuickHyperlocalProvider();
    if (!flash || !order || String(order.fulfilmentMode || 'quick') === 'standard') return null;
    // Given up by Shadowfax once: from here the store's own riders take it.
    if (order.hyperlocal?.releasedAt || isFlashCancelled(order.hyperlocal?.status)) return null;
    if (order.hyperlocal?.sfxOrderId) return order.hyperlocal;
    if (order.dispatch?.deliveryPartnerId) return null;

    const seller = order.sellerId?.location
        ? order.sellerId
        : await Seller.findById(order.sellerId).select('sellerName ownerPhone phone addressLine1 area city state location').lean();
    const pickupPoint = parseGeoPoint(seller);
    const dropPoint = parseGeoPoint(order.deliveryAddress || {});

    if (!pickupPoint || !dropPoint) {
        logger.warn(`Shadowfax Flash skipped for order ${order._id}: missing pickup or drop coordinates`);
        return null;
    }

    const addr = order.deliveryAddress || {};
    const pickupAddr = [seller?.addressLine1, seller?.area, seller?.city, seller?.state].filter(Boolean).join(', ');
    const dropAddr = [addr.street, addr.additionalDetails, addr.city, addr.state, addr.zipCode].filter(Boolean).join(', ');

    const created = await flash.createOrder({
        orderId: order.order_id || String(order._id),
        orderValue: order.pricing?.total ?? order.pricing?.subtotal ?? 0,
        paid: order.payment?.method !== 'cash' || order.payment?.status === 'paid',
        items: order.items || [],
        pickupDetails: {
            name: seller?.sellerName || 'Store',
            phone: seller?.ownerPhone || seller?.phone || '',
            address: pickupAddr || 'Store Address',
            city: seller?.city || addr.city || '',
            latitude: pickupPoint.lat,
            longitude: pickupPoint.lng,
        },
        dropDetails: {
            name: order.customerName || addr.fullName || addr.name || 'Customer',
            phone: order.customerPhone || addr.phone || '',
            address: dropAddr || 'Customer Address',
            city: addr.city || seller?.city || '',
            latitude: dropPoint.lat,
            longitude: dropPoint.lng,
        },
    });

    const hyperlocal = {
        ...created,
        dispatchedAt: new Date(),
    };
    await Order.updateOne(
        { _id: order._id },
        {
            $set: {
                hyperlocal,
                'dispatch.status': 'assigned',
                'dispatch.assignedAt': new Date(),
            },
            $unset: { 'dispatch.dispatchingAt': '' },
        },
    );
    return hyperlocal;
}

/**
 * Calls off the Shadowfax rider, if one is booked. Never throws: cancelling the
 * order must go through even when Shadowfax is down, so a failure is reported
 * to the admins instead, who can call Shadowfax before the rider arrives.
 * @returns {Promise<{ success: boolean } | null>} null when there was nothing to cancel
 */
export async function cancelHyperlocalOrderIfAny(order, reason = 'Order cancelled', user = 'Seller') {
    if (!hasActiveHyperlocal(order)) return null;
    const { sfxOrderId } = order.hyperlocal;
    try {
        const flash = getQuickHyperlocalProvider();
        if (!flash) throw new Error('Shadowfax Flash is switched off');
        await flash.cancelOrder(sfxOrderId, { reason, user });
        const now = new Date();
        await Order.updateOne(
            { _id: order._id },
            { $set: { 'hyperlocal.status': 'CANCELLED', 'hyperlocal.cancelledAt': now, 'hyperlocal.releasedAt': now } },
        );
        return { success: true };
    } catch (err) {
        logger.error(`Shadowfax Flash cancel failed for ${sfxOrderId}: ${err.message}`);
        await alertAdmins(
            order,
            'Shadowfax rider not cancelled',
            `Order ${order.order_id || order._id}: the Shadowfax booking ${sfxOrderId} could not be cancelled. Please call Shadowfax.`,
        );
        return { success: false };
    }
}

/**
 * Shadowfax cancelled its side. Before pickup the order goes back to dispatch
 * for the store's own riders; after pickup the goods are with their rider, so
 * the admins are told instead.
 */
async function releaseHyperlocal(order, rawStatus) {
    const now = new Date();
    const beforePickup = isStatusAdvance(order.orderStatus, 'picked_up');
    const set = { 'hyperlocal.status': rawStatus, 'hyperlocal.releasedAt': now, 'hyperlocal.lastWebhookAt': now };
    const change = { $set: set };
    if (beforePickup) {
        set['dispatch.status'] = 'unassigned';
        set['dispatch.deliveryPartnerId'] = null;
        change.$unset = { 'dispatch.assignedAt': '', 'dispatch.acceptedAt': '', 'dispatch.dispatchingAt': '' };
        change.$push = {
            statusHistory: {
                at: now,
                byRole: 'SYSTEM',
                from: order.orderStatus,
                to: order.orderStatus,
                note: `Shadowfax cancelled its rider (${order.hyperlocal.sfxOrderId}); looking for another rider`,
            },
        };
    }
    const claimed = await Order.updateOne(
        { _id: order._id, orderStatus: order.orderStatus, 'hyperlocal.releasedAt': { $exists: false } },
        change,
    );
    if (!claimed.modifiedCount) return { updated: false, reason: 'already_released' };

    await alertAdmins(
        order,
        'Shadowfax cancelled a delivery',
        beforePickup
            ? `Order ${order.order_id || order._id} is being offered to your own riders.`
            : `Order ${order.order_id || order._id} was already picked up. Contact Shadowfax about the goods.`,
    );
    if (beforePickup) {
        const { tryAutoAssign } = await import('../../../orders/services/order-dispatch.service.js');
        await tryAutoAssign(order._id).catch((err) => {
            logger.warn(`Re-dispatch of ${order._id} after a Shadowfax cancellation failed: ${err.message}`);
        });
    }
    return { updated: true, orderId: String(order._id), status: rawStatus, released: true };
}

export async function syncShadowfaxFlashOrder(orderId) {
    const order = await Order.findById(orderId);
    if (!order?.hyperlocal?.sfxOrderId) return null;
    const flash = getQuickHyperlocalProvider();
    if (!flash) return null;
    const status = await flash.trackOrder(order.hyperlocal.sfxOrderId);
    return applyShadowfaxFlashStatus(order, {
        status: status.status,
        track_url: status.trackUrl,
        rider_details: status.rider,
    });
}

/**
 * Reads live status for Shadowfax riders still on an order, so a callback that
 * never arrived does not leave it stuck. Shadowfax does not resend them.
 */
export async function syncActiveFlashOrders({ limit = 50, staleMinutes = 3, now = new Date() } = {}) {
    if (!getQuickHyperlocalProvider()) return { due: 0, synced: 0, failed: 0 };
    const staleBefore = new Date(now.getTime() - staleMinutes * 60_000);
    const due = await Order.find({
        'hyperlocal.sfxOrderId': { $exists: true, $nin: [null, ''] },
        'hyperlocal.releasedAt': { $exists: false },
        'hyperlocal.status': { $nin: FLASH_DONE },
        orderStatus: { $nin: ['delivered', 'cancelled_by_user', 'cancelled_by_seller', 'cancelled_by_admin'] },
        $and: [
            { 'hyperlocal.dispatchedAt': { $lt: staleBefore } },
            { $or: [{ 'hyperlocal.lastSyncedAt': { $exists: false } }, { 'hyperlocal.lastSyncedAt': { $lt: staleBefore } }] },
        ],
    }).sort({ 'hyperlocal.lastSyncedAt': 1 }).limit(limit).select('_id').lean();

    let synced = 0;
    let failed = 0;
    for (const { _id } of due) {
        await Order.updateOne({ _id }, { $set: { 'hyperlocal.lastSyncedAt': now } });
        try {
            await syncShadowfaxFlashOrder(_id);
            synced++;
        } catch (err) {
            failed++;
            logger.warn(`Shadowfax Flash status for ${_id} failed: ${err.message}`);
        }
    }
    return { due: due.length, synced, failed };
}

/**
 * Callbacks can deliver an order and mark its cash collected, so one without
 * the right secret is refused, and so is every one while no secret is set
 * (tracking still updates from our own polling).
 */
function verifyWebhookSecret(headers = {}) {
    const expected = getShadowfaxWebhookSecret();
    if (!expected) {
        logger.warn('Shadowfax callback refused: no webhook secret is set in Courier Settings');
        return false;
    }
    const raw = String(
        headers['x-shadowfax-secret']
        || headers['x-webhook-secret']
        || headers['authorization']?.replace(/^(Bearer|Token)\s+/i, '')
        || ''
    ).trim();
    const digest = (v) => crypto.createHash('sha256').update(v).digest();
    return crypto.timingSafeEqual(digest(raw), digest(expected));
}

export async function applyShadowfaxFlashStatus(order, payload = {}) {
    const rawStatus = String(payload.status || payload.order_status || '').trim().toUpperCase();
    if (!rawStatus) return { updated: false, reason: 'missing_status' };
    if (order.hyperlocal?.releasedAt) return { updated: false, reason: 'no_longer_with_shadowfax' };
    if (isFlashCancelled(rawStatus) && !isOrderCancelled(order) && order.orderStatus !== 'delivered') {
        return releaseHyperlocal(order, rawStatus);
    }

    const now = new Date();
    const rider = payload.rider_details || payload.rider || {};
    const set = {
        'hyperlocal.status': rawStatus,
        'hyperlocal.lastWebhookAt': now,
    };
    if (payload.track_url || payload.trackUrl) set['hyperlocal.trackUrl'] = String(payload.track_url || payload.trackUrl);
    if (rider.name || payload.rider_name) set['hyperlocal.riderName'] = String(rider.name || payload.rider_name);
    if (rider.contact_number || rider.phone || payload.rider_phone) {
        set['hyperlocal.riderPhone'] = String(rider.contact_number || rider.phone || payload.rider_phone);
    }
    if (rider.latitude ?? payload.rider_latitude) set['hyperlocal.riderLatitude'] = Number(rider.latitude ?? payload.rider_latitude);
    if (rider.longitude ?? payload.rider_longitude) set['hyperlocal.riderLongitude'] = Number(rider.longitude ?? payload.rider_longitude);

    await Order.updateOne({ _id: order._id }, { $set: set });

    const targetStatus = FLASH_TO_ORDER_STATUS[rawStatus];
    if (targetStatus === 'picked_up' && isStatusAdvance(order.orderStatus, 'picked_up') && !String(order.orderStatus).includes('cancel')) {
        await Order.updateOne(
            { _id: order._id, orderStatus: order.orderStatus },
            {
                $set: { orderStatus: 'picked_up', 'dispatch.status': 'accepted' },
                $push: {
                    statusHistory: {
                        at: now,
                        byRole: 'SYSTEM',
                        from: order.orderStatus,
                        to: 'picked_up',
                        note: `Shadowfax Flash rider picked up (${order.hyperlocal?.sfxOrderId || ''})`,
                    },
                },
            },
        );
    } else if (targetStatus === 'delivered' && isStatusAdvance(order.orderStatus, 'delivered') && !String(order.orderStatus).includes('cancel')) {
        const { markOrderDeliveredAdmin } = await import('../../../orders/services/order.service.js');
        await markOrderDeliveredAdmin(String(order._id), null, 'Shadowfax Flash delivered order', { source: 'courier' }).catch((err) => {
            logger.warn(`Shadowfax Flash delivery transition skipped for ${order._id}: ${err.message}`);
        });
    } else if (rawStatus === 'ALLOTTED') {
        await Order.updateOne({ _id: order._id }, { $set: { 'dispatch.status': 'accepted', 'dispatch.acceptedAt': now } });
    }

    // Once per step: callbacks and our own polling can report the same status.
    if (order.userId && order.hyperlocal?.status !== rawStatus && (rawStatus === 'ALLOTTED' || rawStatus === 'DISPATCHED')) {
        notifyOwnerSafely(
            { ownerType: 'USER', ownerId: String(order.userId) },
            {
                title: rawStatus === 'ALLOTTED' ? 'Rider assigned' : 'Order picked up',
                body: rawStatus === 'ALLOTTED'
                    ? 'A Shadowfax rider is on the way to pick up your order.'
                    : 'Your order has been picked up and is on the way.',
                data: { type: 'order_status_update', orderId: String(order._id), sfxStatus: rawStatus },
            },
        ).catch(() => {});
    }

    return { updated: true, orderId: String(order._id), status: rawStatus };
}

export async function handleShadowfaxFlashWebhook(payload = {}, headers = {}) {
    if (!verifyWebhookSecret(headers)) {
        const err = new Error('Unauthorized webhook');
        err.statusCode = 401;
        throw err;
    }
    const sfxOrderId = String(payload.sfx_order_id || payload.order_id || '').trim();
    const clientOrderId = String(payload.client_order_id || '').trim();
    const or = [];
    if (sfxOrderId) or.push({ 'hyperlocal.sfxOrderId': sfxOrderId });
    if (clientOrderId) {
        or.push({ 'hyperlocal.clientOrderId': clientOrderId });
    }
    if (!or.length) return { ignored: true, reason: 'missing_order_identifier' };

    // Only orders we actually booked with them.
    const order = await Order.findOne({ 'hyperlocal.sfxOrderId': { $exists: true, $nin: [null, ''] }, $or: or });
    if (!order) return { ignored: true, reason: 'order_not_found' };
    return applyShadowfaxFlashStatus(order, payload);
}

/**
 * Handles Shadowfax Express (standard parcel) webhook status callbacks.
 */
export async function handleShadowfaxExpressWebhook(payload = {}, headers = {}) {
    if (!verifyWebhookSecret(headers)) {
        const err = new Error('Unauthorized webhook');
        err.statusCode = 401;
        throw err;
    }
    const awb = String(payload.awb_number || payload.awb || '').trim();
    const clientOrderId = String(payload.client_order_id || '').trim();
    const or = [];
    if (awb) or.push({ 'shipment.awb': awb });
    if (clientOrderId) or.push({ 'shipment.providerOrderId': clientOrderId });
    if (!or.length) return { ignored: true, reason: 'missing_awb' };

    // Only parcels we actually booked with them.
    const order = await Order.findOne({ 'shipment.provider': 'shadowfax', 'shipment.awb': { $nin: [null, ''] }, $or: or });
    if (!order) return { ignored: true, reason: 'order_not_found' };

    let tracking = null;
    try {
        tracking = await getShippingProviderFor(order.shipment).trackShipment(order.shipment.awb);
    } catch (err) {
        logger.warn(`Shadowfax tracking for ${order.shipment.awb} failed, using the callback's status: ${err.message}`);
    }
    const reported = tracking?.currentStatus || payload.status || payload.current_status || '';
    const rawStatus = normalizeShadowfaxStatus(reported);
    if (!rawStatus) {
        logger.warn(`Shadowfax sent an unknown status '${String(reported).slice(0, 60)}' for ${order.shipment.awb}`);
        return { ignored: true, reason: 'unknown_status' };
    }
    const cancelled = isOrderCancelled(order);
    const now = new Date();
    if (rawStatus) {
        await Order.updateOne(
            { _id: order._id, 'shipment.status': { $ne: 'rto_received' } },
            { $set: { 'shipment.status': rawStatus, 'shipment.lastTrackedAt': now } },
        );
    }
    if (tracking) {
        const { captureTrackingEvents } = await import('../../../orders/services/courierOps.service.js');
        await captureTrackingEvents(order._id, order.shipment.awb, tracking).catch(() => {});
    }
    if (!cancelled && ['picked_up', 'in_transit', 'out_for_delivery'].includes(rawStatus) && isStatusAdvance(order.orderStatus, 'picked_up')) {
        await Order.updateOne(
            { _id: order._id, orderStatus: order.orderStatus },
            {
                $set: { orderStatus: 'picked_up' },
                $push: { statusHistory: { at: now, byRole: 'SYSTEM', from: order.orderStatus, to: 'picked_up', note: `Shadowfax status: ${rawStatus}` } },
            },
        );
    }
    if (!cancelled && rawStatus === 'delivered' && isStatusAdvance(order.orderStatus, 'delivered')) {
        const { markOrderDeliveredAdmin } = await import('../../../orders/services/order.service.js');
        await markOrderDeliveredAdmin(String(order._id), null, `Shadowfax webhook delivered (${awb})`, { source: 'courier' }).catch(() => {});
    }
    return { updated: true, orderId: String(order._id), status: rawStatus };
}
