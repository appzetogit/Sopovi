/**
 * Shadowfax Express (Shop standard courier) and Shadowfax Flash (Quick hyperlocal)
 * unit + integration tests using mocked HTTP responses.
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

delete process.env.SHIPROCKET_EMAIL;
delete process.env.SHIPROCKET_PASSWORD;
delete process.env.SHADOWFAX_API_TOKEN;
delete process.env.SHADOWFAX_FLASH_API_TOKEN;
delete process.env.SHADOWFAX_FLASH_ENABLED;
delete process.env.SHIPPING_PROVIDER;

const { startApp, stopApp, tokenFor, call, ok } = await import('./helpers/app.js');
const { ShadowfaxProvider } = await import('../src/modules/commerce/delivery/services/shipping/shadowfax.provider.js');
const { ShadowfaxFlashProvider } = await import('../src/modules/commerce/delivery/services/shipping/shadowfaxFlash.provider.js');
const { dispatchQuickOrderViaShadowfax, handleShadowfaxFlashWebhook } = await import('../src/modules/commerce/delivery/services/shipping/shadowfaxFlash.service.js');

let db;
let shipping;
let adminToken;
const realFetch = globalThis.fetch;
const sfxCalls = [];

const fakeShadowfaxFetch = async (url, opts = {}) => {
    const u = String(url);
    if (!u.startsWith('https://dale.shadowfax.in/') && !u.startsWith('https://api.shadowfax.in/')) {
        return realFetch(url, opts);
    }
    const headers = opts.headers || {};
    const body = opts.body ? JSON.parse(opts.body) : null;
    sfxCalls.push({ url: u, method: opts.method || 'GET', auth: headers.Authorization || '', body });

    const json = (status, data) => ({ ok: status < 400, status, json: async () => data });
    if (headers.Authorization !== 'Token sfx-express-tok' && headers.Authorization !== 'Token sfx-flash-tok') {
        return json(401, { message: 'Invalid token' });
    }

    if (u.includes('/v1/clients/serviceability/')) {
        if (u.includes('999999')) {
            return json(200, { message: 'Success', data: [{ pincode: '999999', serviceable: false }] });
        }
        return json(200, { message: 'Success', data: [{ pincode: '560001', serviceable: true, estimated_days: 2 }] });
    }
    if (u.endsWith('/v3/clients/orders/')) {
        if (body?.customer_details?.pincode === '000000') {
            return json(200, { message: 'Failure', errors: { pincode: ['Unserviceable pincode'] } });
        }
        return json(200, {
            message: 'Success',
            data: {
                id: 9988,
                client_order_id: body.order_details.client_order_id,
                awb_number: 'SF1234567890',
                label_url: 'https://dale.shadowfax.in/labels/SF1234567890.pdf',
            },
        });
    }
    if (u.endsWith('/v3/clients/orders/cancel/')) {
        return json(200, { message: 'Success' });
    }
    if (u.endsWith('/v3/clients/pickup_orders/')) {
        return json(200, { message: 'Success', data: { id: 7766, client_order_id: body.order_details.client_order_id, awb_number: 'SFR987654' } });
    }
    if (u.includes('/v3/clients/orders/') && u.endsWith('/track/')) {
        return json(200, {
            message: 'Success',
            data: {
                current_status: 'UNDELIVERED',
                delivery_attempts: 1,
                ndr_reason: 'Customer unavailable',
                tracking_events: [
                    { status: 'UNDELIVERED', activity: 'Customer unavailable', location: 'Bengaluru Hub', timestamp: '2026-12-10T10:00:00Z' },
                ],
            },
        });
    }
    if (u.endsWith('/v3/clients/order_update/')) {
        return json(200, { message: 'Reattempt scheduled' });
    }
    if (u.endsWith('/api/v1/order-serviceability/')) {
        return json(200, { is_serviceable: true, delivery_cost: 35 });
    }
    if (u.endsWith('/api/v2/orders/')) {
        return json(200, {
            sfx_order_id: 'SFX-FLASH-101',
            client_order_id: body.order_details.client_order_id,
            delivery_cost: 35,
            track_url: 'https://track.shadowfax.in/SFX-FLASH-101',
            status: 'ACCEPTED',
        });
    }
    if (u.endsWith('/api/v2/orders/SFX-FLASH-101/status/')) {
        return json(200, {
            status: 'ALLOTTED',
            track_url: 'https://track.shadowfax.in/SFX-FLASH-101',
            rider_details: { name: 'Ramesh', contact_number: '9888888888', latitude: 12.97, longitude: 77.59 },
        });
    }
    if (u.endsWith('/api/v2/orders/SFX-FLASH-101/cancel/')) {
        return json(200, { status: 'CANCELLED' });
    }
    return json(404, { message: 'not mocked' });
};

before(async () => {
    db = await startApp();
    delete process.env.SHIPPING_PROVIDER;
    delete process.env.SHIPROCKET_EMAIL;
    delete process.env.SHIPROCKET_PASSWORD;
    delete process.env.SHADOWFAX_API_TOKEN;
    delete process.env.SHADOWFAX_FLASH_API_TOKEN;
    delete process.env.SHADOWFAX_FLASH_ENABLED;
    shipping = await import('../src/modules/commerce/delivery/services/shipping/index.js');
    globalThis.fetch = fakeShadowfaxFetch;

    const adminId = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({
        _id: adminId,
        email: 'sfx_admin@example.com',
        role: 'ADMIN',
        adminType: 'super_admin',
        isActive: true,
    });
    adminToken = tokenFor('ADMIN', adminId, { adminType: 'super_admin' });
});

afterEach(async () => {
    sfxCalls.length = 0;
    shipping.setShippingProvider(null);
    shipping.setQuickHyperlocalProvider(null);
    await db.collection('businesssettings').updateMany({}, { $unset: { shiprocket: '', shadowfax: '', shippingProvider: '' } });
    await db.collection('orders').deleteMany({});
    await db.collection('sellers').deleteMany({});
    await shipping.refreshShippingConfig();
});

after(async () => {
    globalThis.fetch = realFetch;
    const { closeBullMQConnection } = await import('../src/queues/connection.js');
    await closeBullMQConnection().catch(() => {});
    await stopApp();
});

test('ShadowfaxProvider handles Express forward, logical Failure, tracking/NDR, cancel, and returns', async () => {
    const provider = new ShadowfaxProvider({
        apiToken: 'sfx-express-tok',
        pickupLocation: 'Bengaluru Hub',
        pickupPincode: '560001',
        pickupPhone: '9000000101',
        pickupAddress: 'Main Road',
        pickupCity: 'Bengaluru',
        pickupState: 'Karnataka',
        fetchImpl: fakeShadowfaxFetch,
    });

    const svc = await provider.checkServiceability('560001');
    assert.equal(svc.serviceable, true);
    assert.equal(svc.estimatedDays, 2);
    assert.deepEqual(svc.couriers, ['Shadowfax']);

    const unsvc = await provider.checkServiceability('999999');
    assert.equal(unsvc.serviceable, false);

    const rate = await provider.calculateRate({ destPincode: '560001', weightGrams: 500 });
    assert.equal(rate.courierName, 'Shadowfax');
    assert.equal(rate.rate, 60);

    const created = await provider.createShipment({
        orderId: 'ORD-SFX-1',
        originPincode: '560001',
        destPincode: '560034',
        customerName: 'Asha',
        customerPhone: '9876543210',
        deliveryAddress: { street: '12 MG Road', city: 'Bengaluru', state: 'Karnataka', zipCode: '560034' },
        items: [{ name: 'Tee', quantity: 1, price: 599 }],
        subTotal: 599,
        paymentMethod: 'razorpay',
    });
    assert.equal(created.awb, 'SF1234567890');
    assert.equal(created.provider, 'shadowfax');

    await assert.rejects(
        () => provider.createShipment({
            orderId: 'ORD-BAD',
            deliveryAddress: { street: 'Bad', city: 'Bengaluru', state: 'KA', zipCode: '000000' },
            items: [{ name: 'Tee', quantity: 1, price: 599 }],
        }),
        /Unserviceable pincode/,
    );

    const track = await provider.trackShipment('SF1234567890');
    assert.equal(track.currentStatus, 'undelivered');
    assert.equal(track.ndr?.attempts, 1);
    assert.equal(track.ndr?.reason, 'Customer unavailable');

    const ndr = await provider.ndrAction({ awb: 'SF1234567890', action: 'reattempt', deferredDate: '2026-12-12' });
    assert.equal(ndr.success, true);

    const ret = await provider.createReturnShipment({
        returnId: 'RET-1',
        customerName: 'Asha',
        customerPhone: '9876543210',
        pickupAddress: { street: '12 MG Road', city: 'Bengaluru', state: 'KA', zipCode: '560034' },
        sellerName: 'Sopovi Express',
        sellerPincode: '560001',
        items: [{ name: 'Tee', quantity: 1, price: 599 }],
    });
    assert.equal(ret.awb, 'SFR987654');

    const cancelled = await provider.cancelShipment('ORD-SFX-1');
    assert.equal(cancelled.success, true);
});

test('Admin shipping-settings saves Shadowfax Express & Flash, switches provider, and never leaks tokens', async () => {
    const saved = ok(
        await call('PUT', '/admin/shipping-settings', {
            as: adminToken,
            body: {
                provider: 'shadowfax',
                shadowfax: {
                    enabled: true,
                    apiToken: 'sfx-express-tok',
                    pickupLocation: 'Bengaluru WH',
                    pickupPincode: '560001',
                    flashEnabled: true,
                    flashApiToken: 'sfx-flash-tok',
                    flashClientCode: 'SOPOVI01',
                    flashWebhookSecret: 'wh-secret-123',
                },
            },
        }),
        'save shadowfax',
    );

    assert.equal(saved.active, 'shadowfax');
    assert.equal(saved.selectedProvider, 'shadowfax');
    assert.equal(saved.source, 'admin');
    assert.equal(saved.shadowfax.apiTokenSet, true);
    assert.equal(saved.shadowfax.flashEnabled, true);
    assert.equal(saved.shadowfax.flashActive, true);
    assert.equal(saved.shadowfax.flashApiTokenSet, true);
    assert.equal(saved.shadowfax.flashWebhookSecretSet, true);
    assert.ok(!JSON.stringify(saved).includes('sfx-express-tok'));
    assert.ok(!JSON.stringify(saved).includes('sfx-flash-tok'));
    assert.ok(!JSON.stringify(saved).includes('wh-secret-123'));

    for (const as of [undefined, adminToken]) {
        const res = await call('GET', as ? '/admin/business-settings' : '/settings/business', { as });
        const text = JSON.stringify(res.body);
        assert.ok(!text.includes('sfx-express-tok'));
        assert.ok(!text.includes('sfx-flash-tok'));
        assert.ok(!text.includes('wh-secret-123'));
    }

    const testedExpress = ok(
        await call('POST', '/admin/shipping-settings/test', {
            as: adminToken,
            body: { provider: 'shadowfax' },
        }),
        'test express',
    );
    assert.equal(testedExpress.ok, true);
    assert.equal(testedExpress.provider, 'shadowfax');

    const testedFlash = ok(
        await call('POST', '/admin/shipping-settings/test', {
            as: adminToken,
            body: { provider: 'shadowfax', mode: 'flash' },
        }),
        'test flash',
    );
    assert.equal(testedFlash.ok, true);
    assert.equal(testedFlash.provider, 'shadowfax_flash');
});

test('Quick order dispatches via Shadowfax Flash and updates status via webhook', async () => {
    ok(
        await call('PUT', '/admin/shipping-settings', {
            as: adminToken,
            body: {
                shadowfax: {
                    flashEnabled: true,
                    flashApiToken: 'sfx-flash-tok',
                    flashClientCode: 'SOPOVI01',
                    flashWebhookSecret: 'wh-secret-123',
                },
            },
        }),
        'enable flash',
    );

    const sellerId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    await db.collection('sellers').insertOne({
        _id: sellerId,
        sellerName: 'Sopovi Express',
        ownerPhone: '9000000101',
        addressLine1: 'Main Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001',
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        status: 'approved',
    });

    const orderId = new mongoose.Types.ObjectId();
    await db.collection('orders').insertOne({
        _id: orderId,
        order_id: 'ORD-QUICK-SFX-1',
        userId,
        sellerId,
        fulfilmentMode: 'quick',
        orderStatus: 'confirmed',
        customerName: 'Priya',
        customerPhone: '9876543210',
        deliveryAddress: {
            street: 'Koramangala',
            city: 'Bengaluru',
            state: 'Karnataka',
            zipCode: '560034',
            location: { type: 'Point', coordinates: [77.6245, 12.9352] },
        },
        items: [{ itemId: new mongoose.Types.ObjectId(), name: 'Cotton Tee', quantity: 1, price: 599 }],
        pricing: { subtotal: 599, total: 599 },
        payment: { method: 'razorpay', status: 'paid' },
        dispatch: { status: 'unassigned' },
        createdAt: new Date(),
    });

    const OrderModel = mongoose.model('Order');
    const orderDoc = await OrderModel.findById(orderId);
    const hyperlocal = await dispatchQuickOrderViaShadowfax(orderDoc);
    assert.equal(hyperlocal.sfxOrderId, 'SFX-FLASH-101');
    assert.equal(hyperlocal.trackUrl, 'https://track.shadowfax.in/SFX-FLASH-101');

    // Unauthorized webhook rejected (Bearer header)
    const badWh = await call('POST', '/delivery/webhooks/shadowfax-flash', {
        as: 'wrong',
        body: { sfx_order_id: 'SFX-FLASH-101', status: 'DISPATCHED' },
    });
    assert.equal(badWh.status, 401);

    // Custom header x-shadowfax-secret also verified
    await assert.rejects(
        () => handleShadowfaxFlashWebhook({ sfx_order_id: 'SFX-FLASH-101', status: 'DISPATCHED' }, { 'x-shadowfax-secret': 'wrong' }),
        /Unauthorized webhook/,
    );

    // Dispatched webhook advances orderStatus to picked_up
    const picked = ok(
        await call('POST', '/delivery/webhooks/shadowfax-flash', {
            as: 'wh-secret-123',
            body: {
                sfx_order_id: 'SFX-FLASH-101',
                status: 'DISPATCHED',
                rider_details: { name: 'Ramesh', contact_number: '9888888888' },
            },
        }),
        'flash dispatched webhook',
    );
    assert.equal(picked.updated, true);

    const updated = await db.collection('orders').findOne({ _id: orderId });
    assert.equal(updated.orderStatus, 'picked_up');
    assert.equal(updated.hyperlocal.riderName, 'Ramesh');

    // Delivered webhook via x-shadowfax-secret advances orderStatus to delivered
    const delivered = await handleShadowfaxFlashWebhook(
        { sfx_order_id: 'SFX-FLASH-101', status: 'DELIVERED' },
        { 'x-shadowfax-secret': 'wh-secret-123' },
    );
    assert.equal(delivered.updated, true);
    const done = await db.collection('orders').findOne({ _id: orderId });
    assert.equal(done.orderStatus, 'delivered');
});
