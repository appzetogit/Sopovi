import crypto from 'crypto';
import { ShippingProvider } from './shippingProvider.interface.js';
import { resolveAmounts, resolveDestination, resolvePickup } from './bookingInput.js';
import { logger } from '../../../../../utils/logger.js';

/**
 * Shiprocket: one API in front of Delhivery, Blue Dart, Xpressbees, Ekart and
 * others, with the courier picked per shipment by price or speed. Chosen over a
 * single courier's API so coverage is not limited to one network's pincodes.
 *
 * Needs an API user's email and password (Shiprocket panel, Settings > API) and
 * the pickup nickname set up there. Set in the admin panel, or SHIPROCKET_* in .env.
 */
const BASE = process.env.SHIPROCKET_BASE_URL || 'https://apiv2.shiprocket.in/v1/external';
const TOKEN_TTL_MS = 9 * 24 * 60 * 60 * 1000; // tokens last 10 days

const STATUS_MAP = {
    'PICKUP SCHEDULED': 'manifested',
    'PICKED UP': 'picked_up',
    'IN TRANSIT': 'in_transit',
    'OUT FOR DELIVERY': 'out_for_delivery',
    DELIVERED: 'delivered',
    CANCELED: 'cancelled',
    CANCELLED: 'cancelled',
    // Failed delivery attempts (NDR) and return-to-origin legs.
    UNDELIVERED: 'undelivered',
    NDR: 'undelivered',
    'DELIVERY FAILED': 'undelivered',
    RTO: 'rto_initiated',
    'RTO INITIATED': 'rto_initiated',
    'RTO IN TRANSIT': 'rto_in_transit',
    'RTO IN-TRANSIT': 'rto_in_transit',
    'RTO OFD': 'rto_in_transit',
    'RTO NDR': 'rto_in_transit',
    'RTO DELIVERED': 'rto_delivered',
    'RTO ACKNOWLEDGED': 'rto_delivered',
};

/** Our NDR actions -> Shiprocket's /ndr/{awb}/action `action` values. */
const NDR_ACTIONS = { reattempt: 're-attempt', rto: 'return' };

const kg = (grams) => Math.max(0.1, (Number(grams) || 500) / 1000);

export class ShiprocketProvider extends ShippingProvider {
    constructor({ email, password, pickupLocation, pickupPincode, fetchImpl } = {}) {
        super();
        this.name = 'shiprocket';
        this.email = email;
        this.password = password;
        this.pickupLocation = pickupLocation || 'Primary';
        this.pickupPincode = pickupPincode || process.env.SHIPROCKET_DEFAULT_PICKUP_PINCODE || '';
        this.fetch = fetchImpl || globalThis.fetch;
        this.token = null;
        this.tokenAt = 0;
        /** Pickup nicknames known to exist in the account. */
        this.pickupNicknames = null;
    }

    async authToken() {
        if (this.token && Date.now() - this.tokenAt < TOKEN_TTL_MS) return this.token;
        const res = await this.fetch(`${BASE}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: this.email, password: this.password }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.token) throw new Error(`Shiprocket login failed: ${body.message || res.status}`);
        this.token = body.token;
        this.tokenAt = Date.now();
        return this.token;
    }

    async call(method, path, payload) {
        const token = await this.authToken();
        const res = await this.fetch(`${BASE}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: payload ? JSON.stringify(payload) : undefined,
        });
        const body = await res.json().catch(() => ({}));
        if (res.status === 401) this.token = null;
        if (!res.ok) throw new Error(`Shiprocket ${path} failed: ${body.message || res.status}`);
        return body;
    }

    /**
     * Logs in and lists the account's pickup locations, to check credentials from
     * the admin panel. { ok, pickupLocations: [{ nickname, pincode, city }] }; throws on bad login.
     */
    async testConnection() {
        this.token = null;
        await this.authToken();
        const body = await this.call('GET', '/settings/company/pickup');
        const list = body?.data?.shipping_address || [];
        return {
            ok: true,
            pickupLocations: list.map((p) => ({
                nickname: p.pickup_location || '',
                pincode: String(p.pin_code || ''),
                city: p.city || '',
            })),
        };
    }

    /** Resolves parcel box dimensions (cm), accepting `breadth` or `width` with 20x15x10 fallback. */
    resolveDimensions(dimensions) {
        const dim = (v, fallback) => {
            const n = Number(v);
            return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : fallback;
        };
        return {
            length: dim(dimensions?.length, 20),
            breadth: dim(dimensions?.breadth ?? dimensions?.width, 15),
            height: dim(dimensions?.height, 10),
        };
    }

    isCodFlag(cod) {
        return cod === true || cod === 1 || cod === '1' || String(cod ?? '').toLowerCase() === 'true';
    }

    async couriersFor(originPincode, destPincode, weightGrams, { cod = false, dimensions } = {}) {
        const q = new URLSearchParams({
            pickup_postcode: String(originPincode || this.pickupPincode || ''),
            delivery_postcode: String(destPincode || ''),
            weight: String(kg(weightGrams)),
            cod: this.isCodFlag(cod) ? '1' : '0',
        });
        if (dimensions) {
            const dims = this.resolveDimensions(dimensions);
            q.set('length', String(dims.length));
            q.set('breadth', String(dims.breadth));
            q.set('height', String(dims.height));
        }
        const body = await this.call('GET', `/courier/serviceability/?${q}`);
        return body?.data?.available_courier_companies || [];
    }

    async checkServiceability(pincode, weightGrams = 500, originPincode, { cod = false, dimensions } = {}) {
        const list = await this.couriersFor(originPincode, pincode, weightGrams, { cod, dimensions });
        return {
            serviceable: list.length > 0,
            estimatedDays: list.length ? Math.min(...list.map((c) => Number(c.estimated_delivery_days) || 99)) : 0,
            couriers: list.map((c) => c.courier_name),
        };
    }

    async calculateRate({ originPincode, destPincode, weightGrams = 500, cod = false, paymentMethod, dimensions } = {}) {
        const isCod = this.isCodFlag(cod) || /^(cod|cash_on_delivery)$/i.test(String(paymentMethod || '').trim());
        const list = await this.couriersFor(originPincode, destPincode, weightGrams, { cod: isCod, dimensions });
        if (!list.length) throw new Error('No courier serves this pincode');
        const cheapest = list.reduce((a, b) => (Number(b.rate) < Number(a.rate) ? b : a));
        return { rate: Number(cheapest.rate), currency: 'INR', courierName: cheapest.courier_name };
    }

    /**
     * The pickup nickname for a store, adding the store's address to the
     * Shiprocket account the first time. Shiprocket collects from a saved
     * nickname only, so every store needs its own; the address is part of the
     * name, so a store that moves gets a new one.
     */
    async ensurePickupLocation(o, pickup) {
        const address = { ...pickup, sellerId: String(o.sellerId || '') };
        const hash = crypto.createHash('sha1').update(JSON.stringify(address)).digest('hex').slice(0, 10);
        const label = pickup.name.replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, 22).trim() || 'Store';
        const nickname = `${label} ${hash}`;
        if (!this.pickupNicknames?.has(nickname)) {
            const body = await this.call('GET', '/settings/company/pickup');
            this.pickupNicknames = new Set((body?.data?.shipping_address || []).map((p) => String(p.pickup_location || '')));
        }
        if (this.pickupNicknames.has(nickname)) return nickname;
        await this.call('POST', '/settings/company/addpickup', {
            pickup_location: nickname,
            name: pickup.name || 'Store',
            email: o.sellerEmail || this.email,
            phone: pickup.phone,
            // Their first address line takes 80 characters; the rest goes in the second.
            address: pickup.address.slice(0, 80),
            address_2: pickup.address.slice(80, 160),
            city: pickup.city,
            state: pickup.state,
            country: 'India',
            pin_code: pickup.pincode,
        });
        this.pickupNicknames.add(nickname);
        return nickname;
    }

    /**
     * Creates the order in Shiprocket, assigns an AWB (Shiprocket picks the
     * courier by the account's rules), then asks for a pickup and a label.
     */
    async createShipment(o) {
        const items = (o.items || []).map((i, n) => ({
            name: i.name,
            sku: i.sku || `${i.itemId || 'item'}-${n}`,
            units: Number(i.quantity) || 1,
            selling_price: Number(i.price) || 0,
        }));
        const { total, isCod, cod } = resolveAmounts(o, items.reduce((s, i) => s + i.selling_price * i.units, 0));
        const dest = resolveDestination(o);
        const pickupLocation = o.sellerAddress
            ? await this.ensurePickupLocation(o, resolvePickup(o))
            : this.pickupLocation;
        const created = await this.call('POST', '/orders/create/adhoc', {
            order_id: String(o.orderId),
            order_date: new Date().toISOString().slice(0, 16).replace('T', ' '),
            pickup_location: pickupLocation,
            billing_customer_name: dest.name,
            billing_last_name: '',
            billing_address: dest.address,
            billing_city: dest.city,
            billing_pincode: dest.pincode,
            billing_state: dest.state,
            billing_country: 'India',
            // Shiprocket requires one; customers who signed up by phone have none.
            billing_email: o.customerEmail || this.email,
            billing_phone: dest.phone,
            shipping_is_billing: true,
            order_items: items,
            payment_method: isCod ? 'COD' : 'Prepaid',
            // Shiprocket does no sums: this is what it collects on a COD parcel.
            sub_total: isCod ? cod : total,
            ...this.resolveDimensions(o.dimensions),
            weight: kg(o.weightGrams),
        });
        const shipmentId = created.shipment_id;
        const assigned = await this.call('POST', '/courier/assign/awb', { shipment_id: shipmentId });
        const awbData = assigned?.response?.data || {};
        if (!awbData.awb_code) throw new Error(`Shiprocket could not assign a courier: ${assigned?.message || 'no AWB'}`);
        await this.requestPickup(shipmentId).catch((err) => logger.warn(`Shiprocket pickup for ${shipmentId}: ${err.message}`));
        const label = await this.call('POST', '/courier/generate/label', { shipment_id: [shipmentId] }).catch(() => ({}));
        return {
            shipmentId: String(shipmentId),
            providerOrderId: String(created.order_id || ''),
            awb: awbData.awb_code,
            courierName: awbData.courier_name || 'Shiprocket',
            labelUrl: label?.label_url || '',
            etd: awbData.etd ? new Date(awbData.etd) : null,
            provider: this.name,
        };
    }

    async requestPickup(shipmentId) {
        const body = await this.call('POST', '/courier/generate/pickup', { shipment_id: [shipmentId] });
        return { success: true, pickupToken: body?.response?.pickup_token_number || null };
    }

    /** Takes the Shiprocket order id (`providerOrderId`), not the shipment id. */
    async cancelShipment(providerOrderId) {
        await this.call('POST', '/orders/cancel', { ids: [providerOrderId] });
        return { success: true, message: 'Shipment cancelled with Shiprocket' };
    }

    get supportsReturns() {
        return true;
    }

    /**
     * Reverse pickup: a return order (customer is the pickup, the seller's
     * pickup location the destination), then an AWB for it.
     */
    async createReturnShipment(r) {
        const from = r.pickupAddress || {};
        const to = r.sellerAddress || {};
        const items = (r.items || []).map((i, n) => ({
            name: i.name,
            sku: i.sku || `${i.itemId || 'item'}-${n}`,
            units: Number(i.quantity) || 1,
            selling_price: Number(i.price) || 0,
        }));
        const phone = (v) => String(v || '').replace(/\D/g, '').slice(-10);
        const created = await this.call('POST', '/orders/create/return', {
            order_id: String(r.returnId),
            order_date: new Date().toISOString().slice(0, 10),
            pickup_customer_name: r.customerName || from.fullName || from.name || 'Customer',
            pickup_last_name: '',
            pickup_address: [from.street, from.additionalDetails].filter(Boolean).join(', '),
            pickup_city: from.city,
            pickup_state: from.state,
            pickup_country: 'India',
            pickup_pincode: String(from.zipCode || ''),
            pickup_email: r.customerEmail || '',
            pickup_phone: phone(r.customerPhone || from.phone),
            shipping_customer_name: r.sellerName || 'Seller',
            shipping_last_name: '',
            shipping_address: to.addressLine1 || to.address || this.pickupLocation,
            shipping_city: to.city || '',
            shipping_state: to.state || '',
            shipping_country: 'India',
            shipping_pincode: String(r.sellerPincode || ''),
            shipping_phone: phone(r.sellerPhone),
            order_items: items,
            payment_method: 'Prepaid',
            sub_total: Number(r.subTotal) || items.reduce((s, i) => s + i.selling_price * i.units, 0),
            ...this.resolveDimensions(r.dimensions),
            weight: kg(r.weightGrams),
        });
        const shipmentId = created.shipment_id;
        const assigned = await this.call('POST', '/courier/assign/awb', { shipment_id: shipmentId, is_return: 1 }).catch((err) => {
            logger.warn(`Shiprocket return AWB for ${shipmentId}: ${err.message}`);
            return null;
        });
        const awbData = assigned?.response?.data || {};
        return {
            shipmentId: String(shipmentId || ''),
            providerOrderId: String(created.order_id || ''),
            awb: awbData.awb_code || '',
            courierName: awbData.courier_name || 'Shiprocket',
            provider: this.name,
        };
    }

    async trackShipment(awb) {
        const body = await this.call('GET', `/courier/track/awb/${encodeURIComponent(awb)}`);
        const data = body?.tracking_data || {};
        const track = data.shipment_track?.[0] || {};
        const raw = String(track.current_status || '').toUpperCase();
        const activities = data.shipment_track_activities || [];
        // No status yet (just booked) is not 'in transit': that would tell the customer it has shipped.
        const currentStatus = STATUS_MAP[raw] || raw.toLowerCase().replace(/\s+/g, '_');
        // NDR details: Shiprocket reports attempts on the track and the reason in the activity.
        const ndrActs = activities.filter((a) => /undelivered|ndr|attempt/i.test(`${a['sr-status-label'] || ''} ${a.status || ''} ${a.activity || ''}`));
        const ndr = currentStatus === 'undelivered' || ndrActs.length
            ? {
                attempts: Number(track.delivery_attempts ?? track.attempts) || Math.max(1, ndrActs.length),
                reason: String(track.ndr_reason || ndrActs[0]?.activity || '').slice(0, 300),
                at: ndrActs[0]?.date ? new Date(ndrActs[0].date) : new Date(),
            }
            : null;
        return {
            currentStatus,
            ndr,
            trackingEvents: activities.map((a) => ({
                status: String(a['sr-status-label'] || a.status || '').toLowerCase(),
                activity: a.activity,
                location: a.location,
                timestamp: a.date ? new Date(a.date) : null,
            })),
        };
    }

    /**
     * Acts on an NDR: `reattempt` (optionally with a new address / phone / date)
     * or `rto`. Shiprocket: POST /ndr/{awb}/action.
     */
    async ndrAction({ awb, action, address1, address2, phone, deferredDate, comments } = {}) {
        const srAction = NDR_ACTIONS[action];
        if (!srAction) throw new Error(`Unsupported NDR action '${action}'`);
        const payload = { action: srAction, comments: String(comments || (action === 'rto' ? 'Return to origin' : 'Re-attempt delivery')) };
        if (action === 'reattempt') {
            if (address1) payload.address1 = String(address1);
            if (address2) payload.address2 = String(address2);
            if (phone) payload.phone = String(phone).replace(/\D/g, '').slice(-10);
            if (deferredDate) payload.deferred_date = String(deferredDate).slice(0, 10);
        }
        const body = await this.call('POST', `/ndr/${encodeURIComponent(awb)}/action`, payload);
        return { success: true, message: body?.message || '' };
    }
}
