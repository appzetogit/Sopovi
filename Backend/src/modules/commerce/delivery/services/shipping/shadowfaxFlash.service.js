import crypto from 'crypto';
import { Order } from '../../../orders/models/order.model.js';
import { Seller } from '../../../seller/models/seller.model.js';
import { getQuickHyperlocalProvider, getShippingProvider, resolveShadowfaxFlashConfig } from './index.js';
import { isStatusAdvance, notifyOwnerSafely } from '../../../orders/services/order.helpers.js';
import { parseGeoPoint } from '../../../shared/geo.utils.js';
import { logger } from '../../../../../utils/logger.js';

const FLASH_TO_ORDER_STATUS = {
    DISPATCHED: 'picked_up',
    PICKED_UP: 'picked_up',
    ARRIVED_CUSTOMER_DOORSTEP: 'picked_up',
    DELIVERED: 'delivered',
};

/**
 * Attempts to dispatch a Quick Commerce order via Shadowfax Flash when enabled.
 * Returns null if Flash is not configured/enabled or if pickup/drop coordinates
 * are missing (so caller falls back to internal riders).
 */
export async function dispatchQuickOrderViaShadowfax(order) {
    const flash = getQuickHyperlocalProvider();
    if (!flash || !order || String(order.fulfilmentMode || 'quick') === 'standard') return null;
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

export async function cancelHyperlocalOrderIfAny(order, reason = 'Order cancelled', user = 'Seller') {
    const sfxOrderId = order?.hyperlocal?.sfxOrderId;
    if (!sfxOrderId) return null;
    const flash = getQuickHyperlocalProvider();
    if (!flash) return null;
    try {
        const res = await flash.cancelOrder(sfxOrderId, { reason, user });
        await Order.updateOne(
            { _id: order._id },
            { $set: { 'hyperlocal.status': 'CANCELLED', 'hyperlocal.cancelledAt': new Date() } },
        );
        return res;
    } catch (err) {
        logger.warn(`Shadowfax Flash cancel failed for ${sfxOrderId}: ${err.message}`);
        return null;
    }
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

function verifyWebhookSecret(headers = {}) {
    const { config } = resolveShadowfaxFlashConfig();
    const expected = String(config?.webhookSecret || process.env.SHADOWFAX_FLASH_WEBHOOK_SECRET || '').trim();
    if (!expected) return true;
    const raw = String(
        headers['x-shadowfax-secret']
        || headers['x-webhook-secret']
        || headers['authorization']?.replace(/^(Bearer|Token)\s+/i, '')
        || ''
    ).trim();
    if (raw.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(raw), Buffer.from(expected));
}

export async function applyShadowfaxFlashStatus(order, payload = {}) {
    const rawStatus = String(payload.status || payload.order_status || '').trim().toUpperCase();
    if (!rawStatus) return { updated: false, reason: 'missing_status' };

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

    if (order.userId && (rawStatus === 'ALLOTTED' || rawStatus === 'DISPATCHED')) {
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
        or.push({ 'hyperlocal.clientOrderId': clientOrderId }, { order_id: clientOrderId });
    }
    if (!or.length) return { ignored: true, reason: 'missing_order_identifier' };

    const order = await Order.findOne({ $or: or });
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
    if (clientOrderId) or.push({ 'shipment.providerOrderId': clientOrderId }, { order_id: clientOrderId });
    if (!or.length) return { ignored: true, reason: 'missing_awb' };

    const order = await Order.findOne({ $or: or });
    if (!order) return { ignored: true, reason: 'order_not_found' };

    const provider = getShippingProvider();
    const tracking = awb && provider?.name === 'shadowfax'
        ? await provider.trackShipment(awb).catch(() => null)
        : null;
    const rawStatus = String(tracking?.currentStatus || payload.status || payload.current_status || '').toLowerCase().replace(/\s+/g, '_');
    const now = new Date();
    if (rawStatus) {
        await Order.updateOne(
            { _id: order._id, 'shipment.status': { $ne: 'rto_received' } },
            { $set: { 'shipment.status': rawStatus, 'shipment.lastTrackedAt': now } },
        );
    }
    if (tracking) {
        const { captureTrackingEvents } = await import('../../../orders/services/courierOps.service.js');
        await captureTrackingEvents(order._id, awb || order.shipment?.awb, tracking).catch(() => {});
    }
    if (['picked_up', 'in_transit', 'out_for_delivery'].includes(rawStatus) && isStatusAdvance(order.orderStatus, 'picked_up')) {
        await Order.updateOne(
            { _id: order._id, orderStatus: order.orderStatus },
            {
                $set: { orderStatus: 'picked_up' },
                $push: { statusHistory: { at: now, byRole: 'SYSTEM', from: order.orderStatus, to: 'picked_up', note: `Shadowfax status: ${rawStatus}` } },
            },
        );
    }
    if (rawStatus === 'delivered' && isStatusAdvance(order.orderStatus, 'delivered')) {
        const { markOrderDeliveredAdmin } = await import('../../../orders/services/order.service.js');
        await markOrderDeliveredAdmin(String(order._id), null, `Shadowfax webhook delivered (${awb})`, { source: 'courier' }).catch(() => {});
    }
    return { updated: true, orderId: String(order._id), status: rawStatus };
}
