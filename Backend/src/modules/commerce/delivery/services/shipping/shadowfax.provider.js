import { ShippingProvider } from './shippingProvider.interface.js';
import { logger } from '../../../../../utils/logger.js';

/**
 * Shadowfax Express (forward & reverse parcel courier).
 *
 * Uses Shadowfax Dale v3/v1 APIs:
 *   Staging:    https://dale.staging.shadowfax.in/api
 *   Production: https://dale.shadowfax.in/api
 *
 * Authentication uses `Authorization: Token <apiToken>` (from Shadowfax 360).
 * Shadowfax returns HTTP 200 even on logical errors with `message: "Failure"`,
 * so every response checks both HTTP status and `body.message`.
 */
const DEFAULT_BASE = process.env.SHADOWFAX_BASE_URL || 'https://dale.shadowfax.in/api';

const STATUS_MAP = {
    'ORDER PLACED': 'manifested',
    'PICKUP SCHEDULED': 'manifested',
    MANIFESTED: 'manifested',
    ASSIGNED: 'manifested',
    ALLOTTED: 'manifested',
    'OUT FOR PICKUP': 'manifested',
    'PICKED UP': 'picked_up',
    PICKED_UP: 'picked_up',
    DISPATCHED: 'in_transit',
    'IN TRANSIT': 'in_transit',
    IN_TRANSIT: 'in_transit',
    REACHED_HUB: 'in_transit',
    'OUT FOR DELIVERY': 'out_for_delivery',
    OUT_FOR_DELIVERY: 'out_for_delivery',
    OFD: 'out_for_delivery',
    DELIVERED: 'delivered',
    CANCELLED: 'cancelled',
    CANCELED: 'cancelled',
    CANCELLED_BY_CUSTOMER: 'cancelled',
    UNDELIVERED: 'undelivered',
    NDR: 'undelivered',
    'DELIVERY FAILED': 'undelivered',
    NOT_DELIVERED: 'undelivered',
    RTO: 'rto_initiated',
    'RTO INITIATED': 'rto_initiated',
    RTO_INITIATED: 'rto_initiated',
    'RTO IN TRANSIT': 'rto_in_transit',
    RTO_IN_TRANSIT: 'rto_in_transit',
    'RTO DELIVERED': 'rto_delivered',
    RTO_DELIVERED: 'rto_delivered',
    RTS_D: 'rto_delivered',
};

const kg = (grams) => Math.max(0.1, (Number(grams) || 500) / 1000);
const phone10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);

const formatErrorDetails = (body, status) => {
    if (body?.errors && typeof body.errors === 'object') {
        const parts = Object.entries(body.errors).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
        if (parts.length) return parts.join('; ');
    }
    return body?.message || body?.detail || body?.error || String(status);
};

export class ShadowfaxProvider extends ShippingProvider {
    constructor({
        apiToken,
        baseUrl,
        pickupLocation,
        pickupPincode,
        pickupPhone,
        pickupAddress,
        pickupCity,
        pickupState,
        defaultRate = 60,
        fetchImpl,
    } = {}) {
        super();
        this.name = 'shadowfax';
        this.apiToken = String(apiToken || '').trim();
        this.baseUrl = String(baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
        this.pickupLocation = pickupLocation || 'Primary';
        this.pickupPincode = pickupPincode || process.env.SHADOWFAX_PICKUP_PINCODE || '';
        this.pickupPhone = pickupPhone || process.env.SHADOWFAX_PICKUP_PHONE || '';
        this.pickupAddress = pickupAddress || process.env.SHADOWFAX_PICKUP_ADDRESS || '';
        this.pickupCity = pickupCity || process.env.SHADOWFAX_PICKUP_CITY || '';
        this.pickupState = pickupState || process.env.SHADOWFAX_PICKUP_STATE || '';
        this.defaultRate = Number(defaultRate) || 60;
        this.fetch = fetchImpl || globalThis.fetch;
    }

    async call(method, path, payload) {
        if (!this.apiToken) throw new Error('Shadowfax API token is not configured');
        const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
        const res = await this.fetch(url, {
            method,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Token ${this.apiToken}`,
            },
            body: payload !== undefined ? JSON.stringify(payload) : undefined,
        });
        const body = await res.json().catch(() => ({}));
        const logicalFailure = String(body?.message || '').toLowerCase() === 'failure'
            || body?.status === false;
        if (!res.ok || logicalFailure) {
            throw new Error(`Shadowfax ${path} failed: ${formatErrorDetails(body, res.status)}`);
        }
        return body;
    }

    /**
     * Verifies the Shadowfax Express token against the serviceability endpoint.
     */
    async testConnection() {
        const pin = /^\d{6}$/.test(String(this.pickupPincode || '')) ? this.pickupPincode : '560001';
        const body = await this.call('GET', `/v1/clients/serviceability/?service=forward&pincodes=${encodeURIComponent(pin)}`);
        const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.results) ? body.results : [];
        return {
            ok: true,
            provider: this.name,
            baseUrl: this.baseUrl,
            serviceabilityChecked: pin,
            serviceableCount: list.length,
        };
    }

    async checkServiceability(pincode, _weightGrams = 500) {
        const pin = String(pincode || '').trim();
        if (!/^\d{6}$/.test(pin) || pin === '000000') {
            return { serviceable: false, estimatedDays: 0, couriers: [] };
        }
        const body = await this.call('GET', `/v1/clients/serviceability/?service=forward&pincodes=${encodeURIComponent(pin)}`);
        const rows = Array.isArray(body?.data)
            ? body.data
            : Array.isArray(body?.results)
                ? body.results
                : body?.data?.serviceable !== undefined
                    ? [body.data]
                    : [];
        const match = rows.find((r) => String(r?.pincode || r?.pin_code || pin) === pin) || rows[0];
        const serviceable = Boolean(
            match
                ? match.serviceable !== false && match.is_serviceable !== false && match.status !== 'unserviceable'
                : body?.serviceable !== false && rows.length > 0
        );
        const days = Number(match?.estimated_days ?? match?.tat ?? body?.estimated_days) || 3;
        return {
            serviceable,
            estimatedDays: serviceable ? days : 0,
            couriers: serviceable ? ['Shadowfax'] : [],
        };
    }

    async calculateRate({ destPincode, weightGrams = 500 }) {
        const svc = await this.checkServiceability(destPincode, weightGrams);
        if (!svc.serviceable) throw new Error('No courier serves this pincode');
        const weightKg = kg(weightGrams);
        const rate = Math.round(this.defaultRate * Math.max(1, Math.ceil(weightKg * 2) / 2));
        return { rate, currency: 'INR', courierName: 'Shadowfax' };
    }

    async createShipment(o) {
        const addr = o.deliveryAddress || {};
        const items = (o.items || []).map((i, n) => ({
            sku_name: i.name || `Item ${n + 1}`,
            sku_id: i.sku || `${i.itemId || 'item'}-${n}`,
            quantity: Number(i.quantity) || 1,
            price: Number(i.price) || 0,
        }));
        const subTotal = Number(o.subTotal) || items.reduce((s, i) => s + i.price * i.quantity, 0);
        const isCod = String(o.paymentMethod || '').toLowerCase() === 'cash';
        const destPin = String(addr.zipCode || o.destPincode || '');
        const pickupPin = String(o.originPincode || this.pickupPincode || '560001');

        const payload = {
            order_details: {
                client_order_id: String(o.orderId),
                payment_mode: isCod ? 'cod' : 'prepaid',
                cod_amount: isCod ? subTotal : 0,
                total_amount: subTotal,
                weight: Math.max(100, Number(o.weightGrams) || 500),
            },
            customer_details: {
                name: o.customerName || addr.fullName || addr.name || 'Customer',
                phone: phone10(o.customerPhone || addr.phone),
                address_line_1: [addr.street, addr.additionalDetails].filter(Boolean).join(', ') || 'Customer Address',
                city: addr.city || '',
                state: addr.state || '',
                pincode: destPin,
            },
            pickup_details: {
                name: o.sellerName || this.pickupLocation,
                phone: phone10(o.sellerPhone || this.pickupPhone || '9000000000'),
                address_line_1: o.sellerAddress?.addressLine1 || this.pickupAddress || this.pickupLocation,
                city: o.sellerAddress?.city || this.pickupCity || addr.city || '',
                state: o.sellerAddress?.state || this.pickupState || addr.state || '',
                pincode: pickupPin,
            },
            return_details: {
                return_type: 'origin',
                address_line_1: o.sellerAddress?.addressLine1 || this.pickupAddress || this.pickupLocation,
                city: o.sellerAddress?.city || this.pickupCity || addr.city || '',
                state: o.sellerAddress?.state || this.pickupState || addr.state || '',
                pincode: pickupPin,
            },
            product_details: items,
        };

        const body = await this.call('POST', '/v3/clients/orders/', payload);
        const data = body?.data || body;
        const awb = String(data?.awb_number || data?.awb || '');
        if (!awb) throw new Error('Shadowfax did not return an AWB number');

        return {
            shipmentId: String(data?.id || data?.order_id || awb),
            providerOrderId: String(data?.client_order_id || o.orderId),
            awb,
            courierName: 'Shadowfax',
            labelUrl: String(data?.label_url || ''),
            etd: data?.etd ? new Date(data.etd) : null,
            provider: this.name,
        };
    }

    async requestPickup(shipmentId) {
        return { success: true, pickupToken: String(shipmentId || '') || null };
    }

    async cancelShipment(requestId) {
        await this.call('POST', '/v3/clients/orders/cancel/', {
            request_id: String(requestId),
            cancel_remarks: 'Cancelled by platform',
        });
        return { success: true, message: 'Shipment cancelled with Shadowfax' };
    }

    get supportsReturns() {
        return true;
    }

    async createReturnShipment(r) {
        const from = r.pickupAddress || {};
        const to = r.sellerAddress || {};
        const items = (r.items || []).map((i, n) => ({
            sku_name: i.name || `Item ${n + 1}`,
            sku_id: i.sku || `${i.itemId || 'item'}-${n}`,
            quantity: Number(i.quantity) || 1,
            price: Number(i.price) || 0,
        }));
        const subTotal = Number(r.subTotal) || items.reduce((s, i) => s + i.price * i.quantity, 0);

        const body = await this.call('POST', '/v3/clients/pickup_orders/', {
            order_details: {
                client_order_id: String(r.returnId),
                total_amount: subTotal,
                weight: Math.max(100, Number(r.weightGrams) || 500),
            },
            customer_details: {
                name: r.customerName || from.fullName || from.name || 'Customer',
                phone: phone10(r.customerPhone || from.phone),
                address_line_1: [from.street, from.additionalDetails].filter(Boolean).join(', ') || 'Customer Address',
                city: from.city || '',
                state: from.state || '',
                pincode: String(from.zipCode || ''),
            },
            return_details: {
                name: r.sellerName || this.pickupLocation,
                phone: phone10(r.sellerPhone || this.pickupPhone || '9000000000'),
                address_line_1: to.addressLine1 || to.address || this.pickupAddress || this.pickupLocation,
                city: to.city || this.pickupCity || '',
                state: to.state || this.pickupState || '',
                pincode: String(r.sellerPincode || this.pickupPincode || ''),
            },
            sku_details: items,
        });

        const data = body?.data || body;
        return {
            shipmentId: String(data?.id || data?.pickup_request_id || data?.awb_number || ''),
            providerOrderId: String(data?.client_order_id || r.returnId),
            awb: String(data?.awb_number || data?.awb || ''),
            courierName: 'Shadowfax',
            provider: this.name,
        };
    }

    async trackShipment(awb) {
        const body = await this.call('GET', `/v3/clients/orders/${encodeURIComponent(awb)}/track/`);
        const data = body?.data || body;
        const raw = String(data?.current_status || data?.status || data?.state || '').toUpperCase();
        const activities = Array.isArray(data?.tracking_events)
            ? data.tracking_events
            : Array.isArray(data?.pickup_request_state_histories)
                ? data.pickup_request_state_histories
                : [];
        const currentStatus = STATUS_MAP[raw] || (raw ? raw.toLowerCase().replace(/\s+/g, '_') : 'in_transit');

        const ndrActs = activities.filter((a) => /undelivered|ndr|attempt|failed/i.test(`${a.status || ''} ${a.state || ''} ${a.remarks || a.activity || ''}`));
        const ndr = currentStatus === 'undelivered' || ndrActs.length
            ? {
                attempts: Number(data?.delivery_attempts ?? data?.attempts) || Math.max(1, ndrActs.length),
                reason: String(data?.ndr_reason || ndrActs[0]?.remarks || ndrActs[0]?.activity || '').slice(0, 300),
                at: ndrActs[0]?.timestamp || ndrActs[0]?.created_at ? new Date(ndrActs[0].timestamp || ndrActs[0].created_at) : new Date(),
            }
            : null;

        return {
            currentStatus,
            ndr,
            trackingEvents: activities.map((a) => ({
                status: String(a.status || a.state || '').toLowerCase(),
                activity: a.activity || a.remarks || a.description || '',
                location: a.location || a.hub_name || '',
                timestamp: a.timestamp || a.created_at ? new Date(a.timestamp || a.created_at) : null,
            })),
        };
    }

    async ndrAction({ awb, action, address1, address2, phone, deferredDate, comments } = {}) {
        if (action === 'rto') {
            const body = await this.call('POST', '/v3/clients/orders/cancel/', {
                request_id: String(awb),
                cancel_remarks: String(comments || 'Return to origin'),
            });
            return { success: true, message: body?.message || 'RTO requested with Shadowfax' };
        }
        if (action !== 'reattempt') {
            throw new Error(`Unsupported NDR action '${action}'`);
        }
        const payload = {
            awb_number: String(awb),
            action: 'reattempt',
            remarks: String(comments || 'Re-attempt delivery'),
        };
        if (address1) payload.address_line_1 = String(address1);
        if (address2) payload.address_line_2 = String(address2);
        if (phone) payload.phone = phone10(phone);
        if (deferredDate) payload.deferred_date = String(deferredDate).slice(0, 10);

        const body = await this.call('POST', '/v3/clients/order_update/', payload);
        logger.info?.(`Shadowfax NDR reattempt submitted for ${awb}`);
        return { success: true, message: body?.message || 'Reattempt requested with Shadowfax' };
    }
}
