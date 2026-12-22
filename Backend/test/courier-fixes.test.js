/**
 * Courier bookings with real money and real places: the COD amount, the parcel
 * weight, each store's own pickup, the parcel staying with its courier, refused
 * callbacks, and Quick orders when Shadowfax or an admin cancels.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const COURIER_ENV = ['SHIPROCKET_EMAIL', 'SHIPROCKET_PASSWORD', 'SHADOWFAX_API_TOKEN', 'SHADOWFAX_FLASH_API_TOKEN', 'SHADOWFAX_FLASH_ENABLED', 'SHADOWFAX_FLASH_WEBHOOK_SECRET', 'SHIPPING_PROVIDER'];
for (const k of COURIER_ENV) delete process.env[k];

const { startApp, stopApp, tokenFor, call } = await import('./helpers/app.js');
const { ShadowfaxProvider, normalizeShadowfaxStatus } = await import('../src/modules/commerce/delivery/services/shipping/shadowfax.provider.js');
const { ShiprocketProvider } = await import('../src/modules/commerce/delivery/services/shipping/shiprocket.provider.js');
const { ShadowfaxFlashProvider } = await import('../src/modules/commerce/delivery/services/shipping/shadowfaxFlash.provider.js');
const { gramsFromPackSize } = await import('../src/modules/commerce/orders/services/shipmentWeight.js');

let db; let Order; let shipping; let orders; let flashSvc; let dispatch; let adminTok;
const oid = () => new mongoose.Types.ObjectId();
const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
const sellerId = oid();

before(async () => {
    db = await startApp();
    for (const k of COURIER_ENV) delete process.env[k];
    Order = mongoose.model('Order');
    shipping = await import('../src/modules/commerce/delivery/services/shipping/index.js');
    flashSvc = await import('../src/modules/commerce/delivery/services/shipping/shadowfaxFlash.service.js');
    orders = await import('../src/modules/commerce/orders/services/order.service.js');
    dispatch = await import('../src/modules/commerce/orders/services/order-dispatch.service.js');
    const adminId = oid();
    await db.collection('admins').insertOne({ _id: adminId, email: 'courier_admin@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    adminTok = tokenFor('ADMIN', adminId, { adminType: 'super_admin' });
    await db.collection('sellers').insertOne({
        _id: sellerId, sellerName: 'Indore Store', ownerPhone: '9000000101', ownerEmail: 'store@example.com', addressLine1: '12 Sarafa Bazar',
        city: 'Indore', state: 'Madhya Pradesh', pincode: '452001', location: { type: 'Point', coordinates: [75.85, 22.71] }, status: 'approved',
    });
});
after(async () => {
    const { closeBullMQConnection } = await import('../src/queues/connection.js');
    await closeBullMQConnection().catch(() => {});
    await stopApp();
});
beforeEach(async () => {
    delete process.env.SHADOWFAX_FLASH_WEBHOOK_SECRET;
    shipping.setShippingProvider(null);
    shipping.setQuickHyperlocalProvider(null);
    await db.collection('businesssettings').updateMany({}, { $unset: { shiprocket: '', shadowfax: '', shippingProvider: '' } });
    await shipping.refreshShippingConfig();
});

const makeOrder = async (extra = {}) => {
    const _id = oid();
    const no = `ORD-${String(_id).slice(-8)}`;
    await db.collection('orders').insertOne({
        _id, order_id: no, orderId: no, userId: oid(), sellerId, fulfilmentMode: 'standard', orderStatus: 'confirmed',
        customerName: 'Asha', customerPhone: '9876543210',
        deliveryAddress: { street: '5 MG Road', city: 'Bengaluru', state: 'Karnataka', zipCode: '560034', location: { type: 'Point', coordinates: [77.62, 12.93] } },
        items: [{ itemId: String(oid()), name: 'Tee', quantity: 1, price: 1000 }],
        pricing: { subtotal: 1000, tax: 50, deliveryFee: 40, discount: 100, total: 990 },
        payment: { method: 'cash', status: 'cod_pending', amountDue: 990 },
        dispatch: { status: 'unassigned' }, createdAt: new Date(), ...extra,
    });
    return _id;
};
const read = (_id) => db.collection('orders').findOne({ _id });
const book = async (_id, opts) => orders.bookOrderShipment(await Order.findById(_id), opts);

const shadowfax = (sent) => new ShadowfaxProvider({
    apiToken: 't',
    fetchImpl: async (url, opts) => {
        sent.push({ path: new URL(url).pathname, body: opts.body ? JSON.parse(opts.body) : null });
        return json({ message: 'Success', data: { id: 77, awb_number: 'SF1' } });
    },
});
const shiprocket = (sent, pickups = []) => new ShiprocketProvider({
    email: 'api@shop.in', password: 'p', pickupLocation: 'Primary',
    fetchImpl: async (url, opts) => {
        const path = new URL(url).pathname.replace('/v1/external', '');
        const body = opts.body ? JSON.parse(opts.body) : null;
        sent.push({ path, body });
        if (path === '/auth/login') return json({ token: 'x' });
        if (path === '/settings/company/pickup') return json({ data: { shipping_address: pickups.map((pickup_location) => ({ pickup_location })) } });
        if (path === '/settings/company/addpickup') { pickups.push(body.pickup_location); return json({ success: true }); }
        if (path === '/orders/create/adhoc') return json({ order_id: 5, shipment_id: 6 });
        if (path === '/courier/assign/awb') return json({ response: { data: { awb_code: 'SR1', courier_name: 'Delhivery' } } });
        return json({});
    },
});

test('COD collects the amount due, not the item subtotal; a prepaid parcel collects nothing', async () => {
    const sent = [];
    shipping.setShippingProvider(shadowfax(sent));
    await book(await makeOrder());
    assert.equal(sent[0].body.order_details.cod_amount, 990);
    assert.equal(sent[0].body.order_details.total_amount, 990);

    await book(await makeOrder({ payment: { method: 'razorpay', status: 'paid', amountDue: 990 } }));
    assert.equal(sent[1].body.order_details.cod_amount, 0);
    assert.equal(sent[1].body.order_details.payment_mode, 'prepaid');

    const sr = [];
    shipping.setShippingProvider(shiprocket(sr));
    await book(await makeOrder());
    const created = sr.find((c) => c.path === '/orders/create/adhoc').body;
    assert.equal(created.sub_total, 990);
    assert.equal(created.payment_method, 'COD');
    assert.equal(created.billing_email, 'api@shop.in', 'a customer without an email still books');
});

test('parcel weight comes from the product, then its pack size, or is typed in', async () => {
    assert.equal(gramsFromPackSize('500 g'), 500);
    assert.equal(gramsFromPackSize('1.5 kg'), 1500);
    assert.equal(gramsFromPackSize('6 x 200 ml'), 1200);
    assert.equal(gramsFromPackSize('pack of 6'), null);
    assert.equal(gramsFromPackSize('128 GB'), null);

    const kettle = oid();
    await db.collection('products').insertOne({ _id: kettle, sellerId, name: 'Kettle', price: 1, weightGrams: 1800 });
    const items = [
        { itemId: String(kettle), name: 'Kettle', quantity: 2, price: 1 },
        { itemId: String(oid()), name: 'Rice', packSize: '5 kg', quantity: 1, price: 1 },
        { itemId: String(oid()), name: 'Tee', quantity: 1, price: 1 },
    ];
    const sent = [];
    shipping.setShippingProvider(shadowfax(sent));
    await book(await makeOrder({ items }));
    assert.equal(sent[0].body.order_details.weight, 1800 * 2 + 5000 + 500);
    await book(await makeOrder({ items }), { weightGrams: 2500 });
    assert.equal(sent[1].body.order_details.weight, 2500);
    await assert.rejects(async () => book(await makeOrder(), { weightGrams: 5 }), /weight must be between/);
});

test('Shiprocket collects from each store: its address is added once and reused', async () => {
    const sent = [];
    const pickups = ['Primary'];
    shipping.setShippingProvider(shiprocket(sent, pickups));
    await book(await makeOrder());
    await book(await makeOrder());
    const added = sent.filter((c) => c.path === '/settings/company/addpickup');
    assert.equal(added.length, 1);
    assert.equal(added[0].body.city, 'Indore');
    assert.equal(added[0].body.pin_code, '452001');
    assert.ok(added[0].body.pickup_location.length <= 36);
    const used = sent.filter((c) => c.path === '/orders/create/adhoc').map((c) => c.body.pickup_location);
    assert.deepEqual(used, [added[0].body.pickup_location, added[0].body.pickup_location]);

    // After a restart the saved one is found, not added again.
    const again = [];
    shipping.setShippingProvider(shiprocket(again, pickups));
    await book(await makeOrder());
    assert.equal(again.filter((c) => c.path === '/settings/company/addpickup').length, 0);
});

test('a store or customer with missing details is refused, never sent with made-up ones', async () => {
    const bare = oid();
    await db.collection('sellers').insertOne({ _id: bare, sellerName: 'Bare Store', status: 'approved' });
    for (const make of [shadowfax, shiprocket]) {
        const sent = [];
        shipping.setShippingProvider(make(sent));
        const id = await makeOrder({ sellerId: bare });
        await assert.rejects(() => book(id), /pickup details.*pincode, phone number/);
        await assert.rejects(async () => book(await makeOrder({ customerPhone: '', deliveryAddress: { street: 'x', city: 'y', state: 'z', zipCode: '56' } })), /delivery details.*pincode, phone number/);
        assert.equal(sent.length, 0, 'nothing reached the courier');
        assert.equal((await read(id)).shipment ?? null, null);
    }
});

test('a courier refusal reaches the store as a readable message', async () => {
    shipping.setShippingProvider(new ShadowfaxProvider({ apiToken: 't', fetchImpl: async () => json({ message: 'Failure', errors: { pincode: ['Unserviceable pincode'] } }) }));
    const res = await call('POST', `/admin/shipments/${await makeOrder()}/book`, { as: adminTok });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Unserviceable pincode/);
});

test('a parcel is tracked and cancelled with the courier that has it, after the default changes', async () => {
    const sr = [];
    shipping.setShippingProvider(shiprocket(sr));
    const id = await makeOrder();
    await book(id);
    assert.equal((await read(id)).shipment.provider, 'shiprocket');

    const fx = [];
    shipping.setShippingProvider(shadowfax(fx));
    await assert.rejects(() => orders.trackOrderShipmentSeller(String(id), String(sellerId)), /login is no longer saved/);
    assert.equal(fx.length, 0, 'Shadowfax was not asked about a Shiprocket parcel');

    await db.collection('businesssettings').updateOne({}, { $set: { 'shiprocket.email': 'a@b.in', 'shiprocket.password': 'p' } }, { upsert: true });
    await shipping.refreshShippingConfig();
    assert.equal(shipping.getShippingProviderFor({ provider: 'shiprocket' }).name, 'shiprocket');
    assert.equal(shipping.getShippingProviderFor({ provider: 'shiprocket' }), shipping.getShippingProviderFor({ provider: 'shiprocket' }), 'one instance, so the login token is reused');
});

test('a parcel with no courier scan yet is not shown as shipped', async () => {
    const fx = new ShadowfaxProvider({ apiToken: 't', fetchImpl: async () => json({ message: 'Success', data: {} }) });
    assert.equal((await fx.trackShipment('SF1')).currentStatus, '');
    const sr = new ShiprocketProvider({ email: 'a', password: 'b', fetchImpl: async () => json({ token: 'x', tracking_data: {} }) });
    assert.equal((await sr.trackShipment('SR1')).currentStatus, '');

    shipping.setShippingProvider(fx);
    const id = await makeOrder({ orderStatus: 'ready_for_pickup', shipment: { awb: 'SF1', provider: 'shadowfax', status: 'manifested' } });
    const res = await call('GET', `/admin/shipments/${id}/tracking`, { as: adminTok });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const o = await read(id);
    assert.equal(o.orderStatus, 'ready_for_pickup');
    assert.equal(o.shipment.status, 'manifested');
});

test('Shadowfax callbacks are refused without the secret, and only touch parcels booked with them', async () => {
    const id = await makeOrder();
    const { order_id } = await read(id);
    const hook = (body, as) => call('POST', '/delivery/webhooks/shadowfax-express', { body, as });
    const flashHook = (body, as) => call('POST', '/delivery/webhooks/shadowfax-flash', { body, as });

    // No secret configured: closed, not open.
    assert.equal((await hook({ client_order_id: order_id, status: 'DELIVERED' })).status, 401);
    assert.equal((await flashHook({ client_order_id: order_id, status: 'DELIVERED' })).status, 401);

    process.env.SHADOWFAX_FLASH_WEBHOOK_SECRET = 'a-long-shared-secret';
    assert.equal((await hook({ client_order_id: order_id, status: 'DELIVERED' })).status, 401);
    assert.equal((await hook({ client_order_id: order_id, status: 'DELIVERED' }, 'wrong')).status, 401);

    // Right secret, but this order was never booked with Shadowfax.
    const ignored = await hook({ client_order_id: order_id, status: 'DELIVERED' }, 'a-long-shared-secret');
    assert.equal(ignored.body.data.reason, 'order_not_found');
    assert.equal((await flashHook({ client_order_id: order_id, status: 'DELIVERED' }, 'a-long-shared-secret')).body.data.reason, 'order_not_found');
    const o = await read(id);
    assert.equal(o.orderStatus, 'confirmed');
    assert.equal(o.payment.status, 'cod_pending');
});

test('Shadowfax status words are understood in any spelling', async () => {
    for (const [theirs, ours] of [['OFD', 'out_for_delivery'], ['RTS_D', 'rto_delivered'], ['NDR', 'undelivered'], ['Out for delivery', 'out_for_delivery'], ['in-transit', 'in_transit'], ['delivered', 'delivered'], ['zzz', '']]) {
        assert.equal(normalizeShadowfaxStatus(theirs), ours, theirs);
    }
    process.env.SHADOWFAX_FLASH_WEBHOOK_SECRET = 'a-long-shared-secret';
    shipping.setShippingProvider(new ShadowfaxProvider({ apiToken: 't', fetchImpl: async () => json({ message: 'down' }, 500) }));
    const id = await makeOrder({ orderStatus: 'ready_for_pickup', shipment: { awb: 'SFW1', provider: 'shadowfax', status: 'manifested' } });
    const send = (status) => call('POST', '/delivery/webhooks/shadowfax-express', { body: { awb_number: 'SFW1', status }, as: 'a-long-shared-secret' });
    await send('OFD');
    let o = await read(id);
    assert.equal(o.shipment.status, 'out_for_delivery');
    assert.equal(o.orderStatus, 'picked_up');
    assert.equal((await send('SOMETHING_NEW')).body.data.reason, 'unknown_status');
    assert.equal((await read(id)).shipment.status, 'out_for_delivery');
});

const flash = (calls, { cancelFails = false, status = 'ACCEPTED' } = {}) => new ShadowfaxFlashProvider({
    apiToken: 'f',
    fetchImpl: async (url, opts) => {
        const path = new URL(url).pathname;
        calls.push(`${opts.method} ${path}`);
        if (path.endsWith('/cancel/')) return cancelFails ? json({ message: 'down' }, 500) : json({ status: 'CANCELLED' });
        return json({ sfx_order_id: 'F1', status });
    },
});
const bookings = (calls) => calls.filter((c) => c === 'POST /api/v2/orders/').length;
const makeQuick = (extra) => makeOrder({ fulfilmentMode: 'quick', ...extra });

test('when Shadowfax cancels before pickup, the order goes back to our own riders', async () => {
    const calls = [];
    shipping.setQuickHyperlocalProvider(flash(calls));
    const id = await makeQuick();
    await dispatch.tryAutoAssign(String(id));
    assert.equal((await read(id)).dispatch.status, 'assigned');
    await assert.rejects(() => dispatch.resendDeliveryNotificationAdmin(String(id)), /Shadowfax rider is already booked/);

    process.env.SHADOWFAX_FLASH_WEBHOOK_SECRET = 's'.repeat(20);
    const headers = { 'x-shadowfax-secret': 's'.repeat(20) };
    await flashSvc.handleShadowfaxFlashWebhook({ sfx_order_id: 'F1', status: 'ALLOTTED' }, headers);
    const res = await flashSvc.handleShadowfaxFlashWebhook({ sfx_order_id: 'F1', status: 'CANCELLED' }, headers);
    assert.equal(res.released, true);
    const o = await read(id);
    assert.equal(o.orderStatus, 'confirmed');
    assert.equal(o.dispatch.status, 'unassigned', 'open to our riders');
    assert.equal(o.dispatch.acceptedAt, undefined);
    assert.equal(bookings(calls), 1, 'not offered to Shadowfax again');

    // A late callback for the booking they gave up changes nothing.
    await flashSvc.handleShadowfaxFlashWebhook({ sfx_order_id: 'F1', status: 'DELIVERED' }, headers);
    assert.equal((await read(id)).orderStatus, 'confirmed');
});

test('an admin cancelling the order calls off the Shadowfax rider, even when Shadowfax is down', async () => {
    const calls = [];
    shipping.setQuickHyperlocalProvider(flash(calls));
    const booked = { hyperlocal: { sfxOrderId: 'F1', status: 'ALLOTTED', dispatchedAt: new Date() }, dispatch: { status: 'accepted' } };
    const id = await makeQuick(booked);
    const res = await call('PATCH', `/admin/orders/${id}/reject`, { as: adminTok, body: { reason: 'Out of stock' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(calls, ['PUT /api/v2/orders/F1/cancel/']);
    assert.equal((await read(id)).hyperlocal.status, 'CANCELLED');

    shipping.setQuickHyperlocalProvider(flash([], { cancelFails: true }));
    const id2 = await makeQuick(booked);
    assert.equal((await call('PATCH', `/admin/orders/${id2}/reject`, { as: adminTok, body: { reason: 'x' } })).status, 200);
    const o2 = await read(id2);
    assert.equal(o2.orderStatus, 'cancelled_by_admin');
    assert.equal(o2.hyperlocal.status, 'ALLOTTED', 'still shown as booked with them');
});

test('a missed Shadowfax callback is picked up by polling', async () => {
    shipping.setQuickHyperlocalProvider(flash([], { status: 'DELIVERED' }));
    const old = new Date(Date.now() - 10 * 60_000);
    const id = await makeQuick({ orderStatus: 'picked_up', hyperlocal: { sfxOrderId: 'F1', status: 'DISPATCHED', dispatchedAt: old }, dispatch: { status: 'accepted' } });
    const fresh = await makeQuick({ orderStatus: 'picked_up', hyperlocal: { sfxOrderId: 'F2', status: 'DISPATCHED', dispatchedAt: new Date() }, dispatch: { status: 'accepted' } });
    await flashSvc.syncActiveFlashOrders();
    assert.equal((await read(id)).orderStatus, 'delivered');
    assert.equal((await read(fresh)).orderStatus, 'picked_up', 'a recent booking is left for its callback');
});

test('Shiprocket parcel dimensions come from product, booking override, or 20x15x10 fallback', async () => {
    const prodId = oid();
    await db.collection('products').insertOne({
        _id: prodId,
        sellerId,
        name: 'Monitor Stand',
        price: 500,
        weightGrams: 1200,
        dimensions: { length: 42, breadth: 28, height: 8 },
    });

    const sr = [];
    shipping.setShippingProvider(shiprocket(sr));

    // 1. Single-product order with stored product dimensions (qty 2 stacks height).
    await book(await makeOrder({
        items: [{ itemId: String(prodId), name: 'Monitor Stand', quantity: 2, price: 500 }],
    }));
    const fromProduct = sr.filter((c) => c.path === '/orders/create/adhoc').at(-1).body;
    assert.deepEqual([fromProduct.length, fromProduct.breadth, fromProduct.height], [42, 28, 16]);

    // 2. Booking override (including width alias) beats product dimensions.
    await book(await makeOrder({
        items: [{ itemId: String(prodId), name: 'Monitor Stand', quantity: 1, price: 500 }],
    }), { dimensions: { length: 50, width: 30, height: 12 } });
    const overridden = sr.filter((c) => c.path === '/orders/create/adhoc').at(-1).body;
    assert.deepEqual([overridden.length, overridden.breadth, overridden.height], [50, 30, 12]);

    // 3. Fallback when neither product nor booking specifies dimensions.
    await book(await makeOrder());
    const fallback = sr.filter((c) => c.path === '/orders/create/adhoc').at(-1).body;
    assert.deepEqual([fallback.length, fallback.breadth, fallback.height], [20, 15, 10]);

    // 4. Return shipments also respect custom dimensions and fallback.
    const retSr = [];
    const srProvider = new ShiprocketProvider({
        email: 'api@shop.in',
        password: 'p',
        pickupLocation: 'Primary',
        fetchImpl: async (url, opts) => {
            const path = new URL(url).pathname.replace('/v1/external', '');
            const body = opts.body ? JSON.parse(opts.body) : null;
            retSr.push({ path, body });
            if (path === '/auth/login') return json({ token: 'x' });
            if (path === '/settings/company/pickup') return json({ data: { shipping_address: [{ pickup_location: 'Primary' }] } });
            if (path === '/orders/create/return') return json({ order_id: 9, shipment_id: 10 });
            if (path === '/courier/assign/awb') return json({ response: { data: { awb_code: 'RET1', courier_name: 'Delhivery' } } });
            return json({});
        },
    });
    await srProvider.createReturnShipment({
        returnId: 'RET-1',
        orderId: 'ORD-1',
        pickupAddress: { street: '12 MG', city: 'Bengaluru', state: 'KA', zipCode: '560001' },
        customerName: 'Asha',
        customerPhone: '9888877777',
        sellerPincode: '452001',
        items: [{ name: 'Stand', price: 500, quantity: 1 }],
        dimensions: { length: 35, breadth: 22, height: 9 },
    });
    const retPayload = retSr.find((c) => c.path === '/orders/create/return').body;
    assert.deepEqual([retPayload.length, retPayload.breadth, retPayload.height], [35, 22, 9]);

    // 5. Partial / invalid booking dimensions return 400.
    const badId = await makeOrder();
    const badRes = await call('POST', `/admin/shipments/${badId}/book`, {
        as: adminTok,
        body: { dimensions: { length: 10, breadth: 0, height: 5 } },
    });
    assert.equal(badRes.status, 400);
});

test('Shiprocket serviceability and rate check send cod=1 when COD is requested', async () => {
    const queries = [];
    const sr = new ShiprocketProvider({
        email: 'api@shop.in',
        password: 'p',
        pickupPincode: '276306',
        fetchImpl: async (url) => {
            const u = new URL(url);
            const path = u.pathname.replace('/v1/external', '');
            if (path === '/auth/login') return json({ token: 'x' });
            if (path === '/courier/serviceability/') {
                queries.push(Object.fromEntries(u.searchParams.entries()));
                const isCod = u.searchParams.get('cod') === '1';
                return json({
                    data: {
                        available_courier_companies: [{
                            courier_name: isCod ? 'BlueDart COD' : 'Delhivery Prepaid',
                            rate: isCod ? 82 : 55,
                            estimated_delivery_days: isCod ? 4 : 3,
                        }],
                    },
                });
            }
            return json({});
        },
    });

    const prepaidSvc = await sr.checkServiceability('400001', 500);
    assert.equal(queries.at(-1).cod, '0');
    assert.deepEqual(prepaidSvc.couriers, ['Delhivery Prepaid']);

    const codSvc = await sr.checkServiceability('400001', 750, '276306', { cod: true });
    assert.equal(queries.at(-1).cod, '1');
    assert.equal(queries.at(-1).weight, '0.75');
    assert.deepEqual(codSvc.couriers, ['BlueDart COD']);

    const codRate = await sr.calculateRate({
        originPincode: '276306',
        destPincode: '400001',
        weightGrams: 1000,
        paymentMethod: 'cod',
        dimensions: { length: 25, breadth: 20, height: 15 },
    });
    assert.equal(queries.at(-1).cod, '1');
    assert.equal(queries.at(-1).length, '25');
    assert.equal(queries.at(-1).breadth, '20');
    assert.equal(queries.at(-1).height, '15');
    assert.equal(codRate.rate, 82);

    // /catalog/delivery-estimate passes ?cod=1 through and caches COD & prepaid separately.
    const { clearDeliveryEstimateCache } = await import('../src/modules/commerce/catalog/services/deliveryEstimate.service.js');
    const prevCount = queries.length;
    shipping.setShippingProvider(sr);
    clearDeliveryEstimateCache();
    try {
        const p = await call('GET', '/catalog/delivery-estimate?pincode=400001&fulfilmentMode=standard');
        const c = await call('GET', '/catalog/delivery-estimate?pincode=400001&fulfilmentMode=standard&cod=1');
        assert.equal(p.body.data.minDays, 3);
        assert.equal(c.body.data.minDays, 4);
        assert.equal(queries[prevCount].cod, '0');
        assert.equal(queries[prevCount + 1].cod, '1');
    } finally {
        clearDeliveryEstimateCache();
    }
});
