/**
 * Shadowfax Flash (Hyperlocal Marketplace API) for Quick Commerce orders.
 *
 *   Staging:    https://hlbackend.staging.shadowfax.in
 *   Production: https://api.shadowfax.in
 *
 * Auth: `Authorization: Token <apiToken>` (or OAuth2 client_credentials via /oauth/token/).
 */
const DEFAULT_FLASH_BASE = process.env.SHADOWFAX_FLASH_BASE_URL || 'https://api.shadowfax.in';

const phone10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);

export class ShadowfaxFlashProvider {
    constructor({ apiToken, baseUrl, clientCode, fetchImpl } = {}) {
        this.name = 'shadowfax_flash';
        this.apiToken = String(apiToken || '').trim();
        this.baseUrl = String(baseUrl || DEFAULT_FLASH_BASE).replace(/\/+$/, '');
        this.clientCode = String(clientCode || '').trim();
        this.fetch = fetchImpl || globalThis.fetch;
    }

    async call(method, path, payload) {
        if (!this.apiToken) throw new Error('Shadowfax Flash API token is not configured');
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
        if (!res.ok) {
            throw new Error(`Shadowfax Flash ${path} failed: ${body?.message || body?.detail || body?.error || res.status}`);
        }
        return body;
    }

    async testConnection({ pickupLat = 12.9716, pickupLng = 77.5946, dropLat = 12.9352, dropLng = 77.6245 } = {}) {
        const result = await this.checkServiceability({ pickupLat, pickupLng, dropLat, dropLng });
        return {
            ok: true,
            provider: this.name,
            baseUrl: this.baseUrl,
            serviceable: result.serviceable,
        };
    }

    async checkServiceability({ pickupLat, pickupLng, dropLat, dropLng, pickupAddress = '', dropAddress = '' } = {}) {
        const body = await this.call('PUT', '/api/v1/order-serviceability/', {
            pickup_details: {
                latitude: Number(pickupLat),
                longitude: Number(pickupLng),
                address: pickupAddress,
            },
            drop_details: {
                latitude: Number(dropLat),
                longitude: Number(dropLng),
                address: dropAddress,
            },
        });
        const serviceable = body?.is_serviceable !== false && body?.serviceable !== false;
        return {
            serviceable,
            deliveryCost: Number(body?.delivery_cost ?? body?.estimated_price ?? 0) || 0,
            raw: body,
        };
    }

    async createOrder(o) {
        const pickup = o.pickupDetails || {};
        const drop = o.dropDetails || {};
        const items = (o.items || []).map((i, idx) => ({
            id: String(i.itemId || i.sku || `item-${idx}`),
            name: i.name || `Item ${idx + 1}`,
            price: Number(i.price) || 0,
            quantity: Number(i.quantity) || 1,
        }));
        const orderValue = Number(o.orderValue) || items.reduce((s, i) => s + i.price * i.quantity, 0);
        const isPaid = Boolean(o.paid);

        const body = await this.call('POST', '/api/v2/orders/', {
            ...(this.clientCode ? { client_code: this.clientCode } : {}),
            order_details: {
                order_value: orderValue,
                paid: isPaid ? 'true' : 'false',
                client_order_id: String(o.orderId),
                ...(o.pickupOtp ? { pickup_otp: String(o.pickupOtp) } : {}),
                ...(o.dropInstruction ? { delivery_instruction: { drop_instruction_text: String(o.dropInstruction) } } : {}),
            },
            pickup_details: {
                city: pickup.city || '',
                contact_number: phone10(pickup.phone),
                name: pickup.name || 'Store',
                address: pickup.address || 'Store pickup address',
                latitude: Number(pickup.latitude),
                longitude: Number(pickup.longitude),
            },
            drop_details: {
                city: drop.city || '',
                contact_number: phone10(drop.phone),
                name: drop.name || 'Customer',
                address: drop.address || 'Customer address',
                latitude: Number(drop.latitude),
                longitude: Number(drop.longitude),
                ...(o.deliveryOtp ? { delivery_otp: String(o.deliveryOtp) } : {}),
            },
            order_items: items,
        });

        const sfxOrderId = String(body?.sfx_order_id || body?.data?.sfx_order_id || body?.id || '');
        if (!sfxOrderId) throw new Error('Shadowfax Flash did not return sfx_order_id');

        return {
            provider: this.name,
            sfxOrderId,
            clientOrderId: String(body?.client_order_id || o.orderId),
            deliveryCost: Number(body?.delivery_cost ?? body?.data?.delivery_cost ?? 0) || 0,
            trackUrl: String(body?.track_url || body?.data?.track_url || ''),
            status: String(body?.status || 'ACCEPTED').toUpperCase(),
        };
    }

    async trackOrder(sfxOrderId) {
        const body = await this.call('GET', `/api/v2/orders/${encodeURIComponent(sfxOrderId)}/status/`);
        const rider = body?.rider_details || body?.rider || {};
        return {
            sfxOrderId: String(sfxOrderId),
            status: String(body?.status || body?.order_status || '').toUpperCase(),
            trackUrl: String(body?.track_url || ''),
            rider: {
                name: rider.name || body?.rider_name || '',
                phone: rider.contact_number || rider.phone || body?.rider_phone || '',
                latitude: rider.latitude ?? body?.rider_latitude ?? null,
                longitude: rider.longitude ?? body?.rider_longitude ?? null,
            },
            raw: body,
        };
    }

    async cancelOrder(sfxOrderId, { reason = 'Order cancelled', user = 'Seller' } = {}) {
        const body = await this.call('PUT', `/api/v2/orders/${encodeURIComponent(sfxOrderId)}/cancel/`, {
            reason: String(reason || 'Order cancelled').slice(0, 300),
            user: String(user || 'Seller'),
        });
        return { success: true, status: String(body?.status || 'CANCELLED').toUpperCase(), raw: body };
    }
}
