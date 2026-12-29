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

/** Shiprocket's words by our status. Words not here are logged and change nothing. */
const STATUS_WORDS = {
    manifested: [
        'NEW', 'AWB ASSIGNED', 'LABEL GENERATED', 'PICKUP GENERATED', 'PICKUP SCHEDULED', 'PICKUP QUEUED',
        'PICKUP RESCHEDULED', 'PICKUP EXCEPTION', 'PICKUP ERROR', 'MANIFESTED', 'MANIFEST GENERATED', 'SHIPMENT BOOKED', 'BOX PACKING',
    ],
    out_for_pickup: ['OUT FOR PICKUP'],
    picked_up: ['PICKED UP', 'HANDOVER TO COURIER'],
    // SHIPPED: handed over and moving; some couriers never send 'IN TRANSIT' at once.
    in_transit: [
        'SHIPPED', 'IN TRANSIT', 'REACHED AT DESTINATION HUB', 'REACHED DESTINATION HUB', 'REACHED WAREHOUSE',
        'MISROUTED', 'DELAYED', 'IN FLIGHT', 'CONNECTION ALIGNED',
    ],
    out_for_delivery: ['OUT FOR DELIVERY'],
    // Failed delivery attempts (NDR).
    undelivered: ['UNDELIVERED', 'NDR', 'DELIVERY FAILED'],
    delivered: ['DELIVERED'],
    lost: ['LOST'],
    damaged: ['DAMAGED'],
    destroyed: ['DESTROYED', 'DISPOSED OFF'],
    cancelled: ['CANCELED', 'CANCELLED', 'CANCELLED BEFORE DISPATCHED'],
    rto_initiated: ['RTO', 'RTO INITIATED'],
    rto_in_transit: ['RTO IN TRANSIT', 'RTO OFD', 'RTO OUT FOR DELIVERY', 'RTO NDR', 'RTO UNDELIVERED'],
    rto_delivered: ['RTO DELIVERED', 'RTO ACKNOWLEDGED'],
};
const STATUS_MAP = Object.fromEntries(Object.entries(STATUS_WORDS).flatMap(([ours, words]) => words.map((w) => [w, ours])));

/** One spelling per status: 'In-Transit', 'IN_TRANSIT' and 'in transit' are the same word. */
const statusWord = (v) => String(v || '').trim().toUpperCase().replace(/[-_\s]+/g, ' ');

/** Longest wait for one Shiprocket call; a booking makes several. */
const CALL_TIMEOUT_MS = 20_000;

/** Our NDR actions -> Shiprocket's /ndr/{awb}/action `action` values. */
const NDR_ACTIONS = { reattempt: 're-attempt', rto: 'return' };

/** Shiprocket's times are Indian and name no zone; the server's own zone must not matter. */
export function istDate(value) {
    const v = String(value ?? '').trim();
    if (!v) return null;
    const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/.exec(v);
    const date = new Date(local ? `${local[1]}T${local[2]}+05:30` : v);
    return Number.isNaN(date.getTime()) ? null : date;
}
/** Now in India as 'YYYY-MM-DD HH:mm', for order_date. */
const istNow = () => new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ');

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
        const res = await this.send(`${BASE}/auth/login`, {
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

    /** fetch with a time limit; no answer at all is marked `unavailable`. */
    async send(url, options) {
        try {
            return await this.fetch(url, { ...options, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
        } catch (err) {
            const reason = err?.name === 'TimeoutError' ? 'no answer in time' : err?.message || 'network error';
            throw Object.assign(new Error(`Shiprocket did not answer: ${reason}`), { unavailable: true });
        }
    }

    async call(method, path, payload) {
        const request = async () => this.send(`${BASE}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await this.authToken()}` },
            body: payload ? JSON.stringify(payload) : undefined,
        });
        let res = await request();
        if (res.status === 401) {
            // The login ran out early. The call was refused, not done, so it is safe to repeat once.
            this.token = null;
            res = await request();
            if (res.status === 401) this.token = null;
        }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw Object.assign(new Error(`Shiprocket ${path} failed: ${body.message || res.status}`), {
                unavailable: res.status >= 500 || res.status === 429 || res.status === 401,
            });
        }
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
        const origin = String(originPincode || this.pickupPincode || '').trim();
        // Asked without a pickup pincode, Shiprocket answers "no courier" for every address.
        if (!origin) throw new Error('No pickup pincode to check delivery from');
        const q = new URLSearchParams({
            pickup_postcode: origin,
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

    /** Refuses incomplete store or customer details before anything is sent. */
    validateBooking(o) {
        resolveDestination(o);
        if (o.sellerAddress) resolvePickup(o);
    }

    /**
     * Booking in one go. Orders are booked step by step instead
     * (courierBooking.service.js), so a failed step can be continued.
     */
    async createShipment(o) {
        const { providerOrderId, shipmentId } = await this.createOrder(o);
        const assigned = await this.assignAwb(shipmentId);
        await this.requestPickup(shipmentId).catch((err) => logger.warn(`Shiprocket pickup for ${shipmentId}: ${err.message}`));
        const labelUrl = await this.generateLabel(shipmentId).catch(() => '');
        return { shipmentId, providerOrderId, ...assigned, labelUrl, provider: this.name };
    }

    /** Step 1: the order in Shiprocket. `o.orderId` is our reference for it. */
    async createOrder(o) {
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
            order_date: istNow(),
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
        if (!created.shipment_id) throw new Error(`Shiprocket did not create the order: ${created.message || 'no shipment id'}`);
        return { providerOrderId: String(created.order_id || ''), shipmentId: String(created.shipment_id) };
    }

    /**
     * The order Shiprocket holds under our reference, or null. Tells a retry
     * whether an earlier create went through although its answer was lost.
     */
    async findOrderByReference(reference) {
        const body = await this.call('GET', `/orders?search=${encodeURIComponent(reference)}`);
        const matches = (Array.isArray(body?.data) ? body.data : []).filter((o) => String(o.channel_order_id) === String(reference));
        const isCancelled = (o) => /^cancel/i.test(String(o.status || ''));
        const found = matches.find((o) => !isCancelled(o)) || matches[0];
        if (!found) return null;
        const s = found.shipments?.[0] || {};
        return {
            providerOrderId: String(found.id || ''),
            shipmentId: String(s.id || ''),
            awb: String(s.awb || ''),
            courierName: String(s.courier || s.sr_courier_name || '') || 'Shiprocket',
            cancelled: isCancelled(found),
        };
    }

    /** Step 2: a courier and its tracking number (Shiprocket picks by the account's rules). */
    async assignAwb(shipmentId) {
        const assigned = await this.call('POST', '/courier/assign/awb', { shipment_id: shipmentId });
        const data = assigned?.response?.data || {};
        if (!data.awb_code) {
            const why = data.awb_assign_error || assigned?.message || 'no courier is available';
            throw new Error(`Shiprocket could not assign a courier: ${why}`);
        }
        return {
            awb: String(data.awb_code),
            courierName: data.courier_name || 'Shiprocket',
            etd: istDate(data.etd),
        };
    }

    /** Step 3: asks the courier to collect. Already asked counts as done. */
    async requestPickup(shipmentId) {
        try {
            const body = await this.call('POST', '/courier/generate/pickup', { shipment_id: [shipmentId] });
            return { success: true, pickupToken: body?.response?.pickup_token_number || null };
        } catch (err) {
            if (/already/i.test(err.message)) return { success: true, pickupToken: null };
            throw err;
        }
    }

    /** Step 4: the label's link, or '' when Shiprocket has none yet. Safe to repeat. */
    async generateLabel(shipmentId) {
        const body = await this.call('POST', '/courier/generate/label', { shipment_id: [shipmentId] });
        return String(body?.label_url || '');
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
            order_date: istNow().slice(0, 10),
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

    /**
     * The order itself, for a parcel whose tracking is silent or cancelled:
     * { cancelled, awb, courierName }. Its number differs from ours when the
     * courier was changed in the panel.
     */
    async orderState(providerOrderId) {
        const body = await this.call('GET', `/orders/show/${encodeURIComponent(providerOrderId)}`);
        const data = body?.data || {};
        if (!data.status) throw new Error(`Shiprocket gave no status for order ${providerOrderId}`);
        const s = (Array.isArray(data.shipments) ? data.shipments.at(-1) : data.shipments) || {};
        return {
            // 'CANCELLATION REQUESTED' may still be refused.
            cancelled: STATUS_MAP[statusWord(data.status)] === 'cancelled',
            awb: String(s.awb || data.awb_data?.awb || ''),
            courierName: String(s.courier || s.sr_courier_name || ''),
        };
    }

    async trackShipment(awb) {
        const body = await this.call('GET', `/courier/track/awb/${encodeURIComponent(awb)}`);
        const data = body?.tracking_data || {};
        const track = data.shipment_track?.[0] || {};
        const raw = statusWord(track.current_status);
        const activities = data.shipment_track_activities || [];
        // No status yet (just booked) is not 'in transit': that would tell the customer it has shipped.
        // Whole words only: 'OUT FOR PICKUP' is not picked up and 'RTO DELIVERED' is not delivered.
        // A cancelled number has no status, only the text "This AWB has been cancelled".
        const isDead = !raw && /\bcancell?ed\b/i.test(String(data.error || ''));
        const currentStatus = isDead ? 'cancelled' : STATUS_MAP[raw] || '';
        if (raw && !STATUS_MAP[raw]) logger.info(`Shiprocket status '${raw}' (AWB ${awb}) is not mapped; the order is left as it is`);
        // NDR details: Shiprocket reports attempts on the track and the reason in the activity.
        const ndrActs = activities.filter((a) => /undelivered|ndr|attempt/i.test(`${a['sr-status-label'] || ''} ${a.status || ''} ${a.activity || ''}`));
        const ndr = currentStatus === 'undelivered' || ndrActs.length
            ? {
                attempts: Number(track.delivery_attempts ?? track.attempts) || Math.max(1, ndrActs.length),
                reason: String(track.ndr_reason || ndrActs[0]?.activity || '').slice(0, 300),
                at: istDate(ndrActs[0]?.date) || new Date(),
            }
            : null;
        return {
            currentStatus,
            etd: istDate(data.etd) || istDate(track.edd),
            ndr,
            trackingEvents: activities.map((a) => ({
                status: String(a['sr-status-label'] || a.status || '').toLowerCase(),
                activity: a.activity,
                location: a.location,
                timestamp: istDate(a.date),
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
