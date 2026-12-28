/**
 * Booking a Shop parcel in steps: a retry never makes a second Shiprocket
 * order, nobody cancels halfway, the label can be made again, and the courier's
 * words move the order the right way. Shiprocket is simulated.
 */
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { startApp, stopApp, tokenFor, call, ok } = await import('./helpers/app.js');
const sent = [];
const realSocket = await import('../src/config/socket.js');
mock.module('../src/config/socket.js', {
    namedExports: { ...realSocket, getIO: () => ({ to: (room) => ({ emit: (event, p) => sent.push({ room, event, status: p?.orderStatus }) }) }) },
});

let db; let Order; let shipping; let ShiprocketProvider; let MockShippingProvider; let courierWork; let admin; let clearEstimates;
let sellerTok; let otherSellerTok; let userTok; let adminTok;
const oid = () => new mongoose.Types.ObjectId();
const sellerId = oid(); const otherSellerId = oid(); const userId = oid();
const LOC = { type: 'Point', coordinates: [75.85, 22.71] };
const ADDRESS = { street: '5 MG Road', city: 'Delhi', state: 'Delhi', zipCode: '110001', phone: '9876543210', location: LOC };

/** A small Shiprocket: remembers orders, and fails on demand. */
class FakeShiprocket {
    constructor() {
        Object.assign(this, { orders: [], calls: [], fail: {}, status: '', label: 'https://x/label.pdf', couriers: () => [{ courier_name: 'X', estimated_delivery_days: 3, rate: 50 }] });
        this.provider = new ShiprocketProvider({ email: 'api@shop.in', password: 'p', fetchImpl: (u, o) => this.handle(u, o) });
    }
    count(path) { return this.calls.filter((c) => c.path === path).length; }
    live() { return this.orders.filter((o) => o.status !== 'CANCELED'); }
    async handle(url, opts) {
        const u = new URL(url);
        const path = u.pathname.replace('/v1/external', '');
        const body = opts.body ? JSON.parse(opts.body) : null;
        this.calls.push({ path, body, query: u.searchParams });
        const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
        const fail = this.fail[path];
        if (fail === 'down') throw new TypeError('fetch failed');
        if (typeof fail === 'object' && fail) return json(fail.body, fail.status);
        if (path === '/auth/login') return json({ token: `t${this.calls.length}` });
        if (path === '/settings/company/pickup') return json({ data: { shipping_address: [] } });
        if (path === '/orders') {
            return json({ data: this.orders.filter((o) => o.ref.includes(u.searchParams.get('search')))
                .map((o) => ({ id: o.id, channel_order_id: o.ref, status: o.status, shipments: [{ id: o.shipmentId, awb: o.awb, courier: 'Delhivery' }] })) });
        }
        if (path === '/orders/create/adhoc') {
            const n = this.orders.length + 1;
            const o = { id: 100 + n, shipmentId: 200 + n, ref: body.order_id, awb: '', status: 'NEW', body };
            this.orders.push(o);
            if (fail === 'lost') throw new TypeError('fetch failed');
            return json({ order_id: o.id, shipment_id: o.shipmentId });
        }
        if (path === '/courier/assign/awb') {
            const o = this.orders.find((x) => String(x.shipmentId) === String(body.shipment_id));
            if (this.onAssign) await this.onAssign();
            if (fail === 'none') return json({ response: { data: { awb_assign_error: 'Oops! wallet balance is low' } } });
            if (o.awb) return json({ message: 'AWB is already assigned' }, 400);
            o.awb = `AWB${o.id}`;
            if (fail === 'lost') throw new TypeError('fetch failed');
            return json({ response: { data: { awb_code: o.awb, courier_name: 'Delhivery' } } });
        }
        if (path === '/courier/generate/label') return json({ label_url: this.label });
        if (path === '/orders/cancel') {
            for (const id of body.ids) this.orders.find((o) => String(o.id) === String(id)).status = 'CANCELED';
            return json({});
        }
        if (path === '/courier/serviceability/') return json({ data: { available_courier_companies: this.couriers(u.searchParams) } });
        if (path.startsWith('/courier/track/awb/')) return json({ tracking_data: { shipment_track: [{ current_status: this.status }], shipment_track_activities: [] } });
        return json({});
    }
}

let sr;
before(async () => {
    db = await startApp();
    Order = mongoose.model('Order');
    shipping = await import('../src/modules/commerce/delivery/services/shipping/index.js');
    ({ ShiprocketProvider } = await import('../src/modules/commerce/delivery/services/shipping/shiprocket.provider.js'));
    ({ MockShippingProvider } = await import('../src/modules/commerce/delivery/services/shipping/mockShipping.provider.js'));
    courierWork = await import('../src/modules/commerce/orders/services/courierBooking.service.js');
    admin = await import('../src/modules/commerce/orders/services/shipmentAdmin.service.js');
    ({ clearDeliveryEstimateCache: clearEstimates } = await import('../src/modules/commerce/catalog/services/deliveryEstimate.service.js'));
    const adminId = oid();
    await db.collection('admins').insertOne({ _id: adminId, email: 'steps@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    const seller = (_id, phone) => ({
        _id, sellerName: 'Indore Store', ownerPhone: phone, phone, addressLine1: '12 Sarafa', city: 'Indore', state: 'MP', pincode: '452001',
        location: LOC, status: 'approved', isActive: true, channels: { shop: { status: 'approved' }, quick: { status: 'approved' } },
    });
    await db.collection('sellers').insertMany([seller(sellerId, '9000000101'), seller(otherSellerId, '9000000102')]);
    await db.collection('users').insertOne({ _id: userId, name: 'Asha', phone: '9876543210', isActive: true, role: 'USER' });
    sellerTok = tokenFor('SELLER', sellerId); otherSellerTok = tokenFor('SELLER', otherSellerId);
    userTok = tokenFor('USER', userId); adminTok = tokenFor('ADMIN', adminId, { adminType: 'super_admin' });
});
after(async () => {
    shipping.setShippingProvider(null);
    const { closeBullMQConnection } = await import('../src/queues/connection.js');
    await closeBullMQConnection().catch(() => {});
    await stopApp();
});
beforeEach(() => { sr = new FakeShiprocket(); shipping.setShippingProvider(sr.provider); clearEstimates(); sent.length = 0; });

const makeOrder = async (extra = {}) => {
    const _id = oid(); const no = `ORD-${String(_id).slice(-10)}`;
    await db.collection('orders').insertOne({
        _id, order_id: no, orderId: no, userId, sellerId, fulfilmentMode: 'standard', orderStatus: 'confirmed', shipment: null,
        customerName: 'Asha', customerPhone: '9876543210', deliveryAddress: ADDRESS,
        items: [{ itemId: String(oid()), name: 'Tee', quantity: 1, price: 500 }],
        pricing: { subtotal: 500, total: 500 }, payment: { method: 'cash', status: 'cod_pending', amountDue: 500 },
        dispatch: { status: 'unassigned' }, statusHistory: [], createdAt: new Date(), ...extra,
    });
    return _id;
};
const read = (_id) => db.collection('orders').findOne({ _id });
const book = (_id, body, as = sellerTok) => call('POST', `/seller/orders/${_id}/shipment`, { as, body });
const label = (_id, body, as = sellerTok) => call('POST', `/seller/orders/${_id}/shipment/label`, { as, body });
const eventually = async (check, what) => {
    for (let i = 0; i < 100; i += 1) { if (await check()) return; await new Promise((r) => { setTimeout(r, 20); }); }
    assert.fail(`never happened: ${what}`);
};

test('AWB fails, then works: one Shiprocket order, and the reason was shown', async () => {
    const id = await makeOrder();
    sr.fail['/courier/assign/awb'] = 'none';
    const first = await book(id);
    assert.equal(first.status, 400);
    assert.match(first.body.message, /did not accept this booking: .*wallet balance is low/);
    assert.equal((await read(id)).orderStatus, 'confirmed');
    assert.equal(ok(await call('GET', `/orders/${id}`, { as: userTok }), 'customer').order.shipment, null, 'half a booking is not a shipment');

    sr.fail = {};
    const s = ok(await book(id), 'retry').shipment;
    assert.equal(sr.orders.length, 1);
    assert.equal(s.awb, sr.orders[0].awb);
    assert.equal(s.booking, undefined);
    const saved = await read(id);
    assert.equal(saved.orderStatus, 'ready_for_pickup');
    assert.equal(saved.courierBookingLockedAt, undefined, 'lock released');
    assert.equal(saved.statusHistory.length, 1);
});

test('a lost answer to create or to the AWB call is found again, not repeated', async () => {
    const a = await makeOrder();
    sr.fail['/orders/create/adhoc'] = 'lost';
    assert.equal((await book(a)).status, 400);
    sr.fail = {};
    ok(await book(a), 'after lost create');
    assert.equal(sr.orders.length, 1);

    const b = await makeOrder();
    sr.fail['/courier/assign/awb'] = 'lost';
    const s = ok(await book(b), 'AWB found by reference').shipment;
    assert.equal(s.awb, sr.orders[1].awb);
    assert.equal(sr.orders.length, 2);
});

test('when Shiprocket cannot be asked about an earlier order, none is created', async () => {
    const id = await makeOrder();
    sr.fail['/orders'] = 'down';
    assert.equal((await book(id)).status, 400);
    assert.equal(sr.orders.length, 0);
});

test('two requests at once: one parcel; an expired lock does not block', async () => {
    const id = await makeOrder();
    const res = await Promise.all([book(id), book(id)]);
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 400]);
    assert.equal(res.find((r) => r.status === 400).body.message, 'A courier is already being booked for this order.');
    assert.equal(sr.orders.length, 1);
    const again = ok(await book(id), 'already booked');
    assert.equal(again.shipment.awb, sr.orders[0].awb);
    assert.equal(sr.orders.length, 1);

    const held = await makeOrder({ courierBookingLockedAt: new Date(Date.now() - 30_000) });
    assert.equal((await book(held)).status, 400);
    const stale = await makeOrder({ courierBookingLockedAt: new Date(Date.now() - 3 * 60_000) });
    assert.equal((await book(stale)).status, 200);
});

test('a new weight after a failed AWB is the one used; a typed one is kept', async () => {
    const id = await makeOrder();
    sr.fail['/courier/assign/awb'] = 'none';
    await book(id, { weightGrams: 700, dimensions: { length: 25, breadth: 20, height: 5 } });
    assert.equal(sr.orders[0].body.weight, 0.7);
    assert.equal(sr.orders[0].body.length, 25);
    await book(id);
    assert.equal(sr.orders.length, 1, 'no weight sent: the typed one still holds');
    sr.fail = {};
    ok(await book(id, { weightGrams: 1200 }), 'new weight');
    assert.equal(sr.live().length, 1);
    assert.equal(sr.live()[0].body.weight, 1.2);
    assert.equal(sr.live()[0].body.length, 25);
    const seen = ok(await call('GET', `/seller/orders/${id}`, { as: sellerTok }), 'seller order').order.shipment;
    assert.equal(seen.weightGrams, 1200);
    assert.deepEqual(seen.dimensions, { length: 25, breadth: 20, height: 5 });
    assert.ok(seen.labelUrl);

    const plain = await makeOrder();
    ok(await book(plain), 'no body');
    assert.equal(sr.live()[1].body.weight, 0.5);
});

test('incomplete store details are refused before anything is sent', async () => {
    const id = await makeOrder({ deliveryAddress: { ...ADDRESS, zipCode: '11' } });
    const res = await book(id);
    assert.match(res.body.message, /Missing or wrong: pincode/);
    assert.equal(sr.calls.length, 0);
    assert.equal((await read(id)).shipment, null);
});

test('admin cancels, seller books again: new AWB and reference, the old number is kept', async () => {
    const id = await makeOrder();
    const first = ok(await book(id), 'book').shipment.awb;
    const c = ok(await call('POST', `/admin/shipments/${id}/cancel`, { as: adminTok, body: { reason: 'wrong box' } }), 'cancel');
    assert.equal(c.shipment.awb, null);
    assert.equal(c.shipment.labelUrl, '');
    assert.equal((await label(id)).body.message, 'This shipment was cancelled. Book the courier again.');
    const second = ok(await book(id), 'book again').shipment;
    assert.notEqual(second.awb, first);
    assert.equal(second.cancelledAwb, first);
    assert.equal(sr.orders[1].ref, `${sr.orders[0].ref}-2`);
    assert.equal(sr.live().length, 1);
});

test('the customer cannot cancel while the courier is being booked', async () => {
    const id = await makeOrder();
    let cancel; let sellerCancel;
    sr.onAssign = async () => {
        cancel = await call('PATCH', `/orders/${id}/cancel`, { as: userTok, body: { reason: 'changed my mind' } });
        sellerCancel = await call('PATCH', `/seller/orders/${id}/status`, { as: sellerTok, body: { orderStatus: 'cancelled_by_seller', note: 'x' } });
    };
    ok(await book(id), 'book');
    assert.equal(cancel.status, 400);
    assert.match(cancel.body.message, /right now/);
    assert.equal(sellerCancel.status, 400);
    assert.equal((await read(id)).orderStatus, 'ready_for_pickup');
});

test('cancelling after a failed booking also cancels the Shiprocket order, retried if needed', async () => {
    const id = await makeOrder();
    sr.fail['/courier/assign/awb'] = 'none';
    await book(id);
    ok(await call('PATCH', `/orders/${id}/cancel`, { as: userTok, body: { reason: 'too slow' } }), 'cancel');
    await eventually(() => sr.live().length === 0, 'Shiprocket order cancelled');

    const b = await makeOrder();
    await book(b);
    sr.fail['/orders/cancel'] = 'down';
    ok(await call('PATCH', `/seller/orders/${b}/status`, { as: sellerTok, body: { orderStatus: 'cancelled_by_seller', note: 'x' } }), 'seller cancel');
    await eventually(async () => (await read(b)).shipment.booking.cancelTries === 1, 'failure noted');
    assert.equal(sr.live().length, 1);
    sr.fail = {};
    assert.equal((await courierWork.finishPendingCourierWork()).released, 1);
    assert.equal(sr.live().length, 0);
    assert.equal((await courierWork.finishPendingCourierWork()).released, 0, 'once');
});

test('a half-made booking is not continued with another courier', async () => {
    const id = await makeOrder();
    sr.fail['/courier/assign/awb'] = 'none';
    await book(id);
    process.env.SHIPPING_PROVIDER = 'mock';
    shipping.setShippingProvider(null);
    const res = await book(id);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /started with shiprocket/);
});

test('pickup fails: the booking still succeeds and the pickup is asked for again', async () => {
    const id = await makeOrder();
    sr.fail['/courier/generate/pickup'] = 'down';
    ok(await book(id), 'book');
    assert.equal((await read(id)).shipment.pickupRequestedAt, undefined);
    sr.fail['/courier/generate/pickup'] = { status: 400, body: { message: 'Already in Pickup Queue.' } };
    assert.equal((await courierWork.finishPendingCourierWork()).pickups, 1);
    assert.ok((await read(id)).shipment.pickupRequestedAt);
    assert.equal(sr.orders.length, 1);
});

test('label endpoint: makes a missing label, never a booking', async () => {
    const id = await makeOrder();
    assert.equal((await label(id)).body.message, 'No courier shipment generated for this order yet');
    sr.label = '';
    ok(await book(id), 'book without label');
    const pending = await label(id);
    assert.equal(pending.status, 400);
    assert.equal(pending.body.message, 'The label is not ready yet. Please try again in a minute.');
    sr.fail['/courier/generate/label'] = 'down';
    assert.equal((await label(id)).status, 502);
    sr.fail = {}; sr.label = 'https://x/new.pdf';
    const made = await label(id);
    assert.equal(made.body.message, 'Label ready');
    assert.deepEqual(made.body.data, { awb: sr.orders[0].awb, labelUrl: 'https://x/new.pdf' });
    const asked = sr.count('/courier/generate/label');
    ok(await label(id), 'saved label');
    assert.equal(sr.count('/courier/generate/label'), asked, 'saved one is reused');
    sr.label = 'https://x/fresh.pdf';
    assert.equal(ok(await label(id, { refresh: true }), 'refresh').labelUrl, 'https://x/fresh.pdf');
    assert.equal(sr.orders.length, 1);
    assert.equal(sr.count('/courier/assign/awb'), 1);
    assert.equal((await label(id, {}, otherSellerTok)).status, 404);
    assert.equal((await label(id, {}, userTok)).status, 403);
});

test('the customer never gets the label', async () => {
    const id = await makeOrder();
    ok(await book(id), 'book');
    const one = ok(await call('GET', `/orders/${id}`, { as: userTok }), 'order').order.shipment;
    const list = ok(await call('GET', '/orders?limit=100', { as: userTok }), 'orders').data.find((o) => o._id === String(id)).shipment;
    for (const s of [one, list]) {
        assert.equal(s.awb, sr.orders[0].awb);
        assert.equal(s.courierName, 'Delhivery');
        for (const k of ['labelUrl', 'booking', 'lastBookingError']) assert.equal(k in s, false, k);
    }
});

test("the courier's words move the order the right way, once", async () => {
    const cases = [
        ['OUT FOR PICKUP', 'ready_for_pickup'], ['PICKUP EXCEPTION', 'ready_for_pickup'], ['SHIPPED', 'picked_up'], ['Shipped', 'picked_up'],
        ['In-Transit', 'picked_up'], ['UNDELIVERED', 'picked_up'], ['RTO_DELIVERED', 'picked_up'], ['DELIVERED', 'delivered'],
    ];
    for (const [word, want] of cases) {
        const id = await makeOrder();
        ok(await book(id), 'book');
        sr.status = word;
        await admin.trackShipmentAdmin(String(id), null);
        const o = await read(id);
        assert.equal(o.orderStatus, want, word);
        assert.equal(o.payment.status, want === 'delivered' ? 'paid' : 'cod_pending', word);
    }
    const id = await makeOrder();
    ok(await book(id), 'book');
    sr.status = 'SHIPPED'; sent.length = 0;
    await admin.trackShipmentAdmin(String(id), null);
    await admin.trackShipmentAdmin(String(id), null);
    assert.equal(sent.filter((e) => e.status === 'picked_up').length, 2, 'customer and store, once each');
    assert.equal((await read(id)).statusHistory.filter((h) => h.to === 'picked_up').length, 1);
    sr.status = 'DELIVERED';
    await admin.trackShipmentAdmin(String(id), null);
    sr.status = 'SHIPPED';
    await admin.trackShipmentAdmin(String(id), null);
    const end = await read(id);
    assert.equal(end.orderStatus, 'delivered');
    assert.equal(end.shipment.status, 'delivered');
});

test('a test-courier parcel can be cancelled and booked for real once a real courier is on', async () => {
    const id = await makeOrder({ orderStatus: 'picked_up', shipment: { awb: 'AWB1', shipmentId: 'M', courierName: 'MockExpress', status: 'in_transit' } });
    shipping.setShippingProvider(new MockShippingProvider());
    assert.equal((await call('POST', `/admin/shipments/${id}/cancel`, { as: adminTok, body: {} })).status, 400, 'not while the test courier is on');
    shipping.setShippingProvider(sr.provider);
    ok(await call('POST', `/admin/shipments/${id}/cancel`, { as: adminTok, body: {} }), 'cancel');
    assert.equal((await read(id)).orderStatus, 'ready_for_pickup');
    assert.equal(sr.calls.length, 0, 'its number is not sent to Shiprocket');
    const s = ok(await book(id), 'book').shipment;
    assert.equal(s.provider, 'shiprocket');
    assert.equal(s.cancelledAwb, 'AWB1');
});

test('an expired Shiprocket login is renewed once within the call', async () => {
    let refused = false;
    const inner = sr.provider.fetch;
    sr.provider.fetch = async (u, o) => {
        if (u.includes('/orders?') && !refused) { refused = true; return { ok: false, status: 401, json: async () => ({}) }; }
        return inner(u, o);
    };
    ok(await book(await makeOrder()), 'book');
    assert.equal(sr.count('/auth/login'), 2);
});

// ----- checkout -----

const product = async () => {
    const _id = oid();
    await db.collection('products').insertOne({ _id, sellerId, name: 'Tee', price: 500, isActive: true, isAvailable: true, approvalStatus: 'approved', stock: 10, stockShop: 10, channels: ['shop', 'quick'] });
    return _id;
};
const place = (itemId, address, extra = {}) => call('POST', '/orders', {
    as: userTok,
    body: { sellerId: String(sellerId), items: [{ itemId: String(itemId), name: 'Tee', price: 500, quantity: 1 }], address: { latitude: 22.71, longitude: 75.85, ...address }, pricing: { subtotal: 500, total: 500 }, paymentMethod: 'cash', fulfilmentMode: 'standard', ...extra },
});
const split = (itemId, address, extra = {}) => call('POST', '/orders/checkout', {
    as: userTok,
    body: { items: [{ itemId: String(itemId), sellerId: String(sellerId), name: 'Tee', price: 500, quantity: 1 }], deliveryAddress: { latitude: 22.71, longitude: 75.85, ...address }, paymentMethod: 'cash', fulfilmentMode: 'standard', ...extra },
});
const { location: _l, ...FULL } = ADDRESS;

test('a Shop order needs a full address, on both checkouts, and leaves nothing behind', async () => {
    const item = await product();
    const count = () => Order.countDocuments();
    const before0 = await count();
    for (const zipCode of ['', '45201', '012345', '4520011']) {
        for (const res of [await place(item, { ...FULL, zipCode }), await split(item, { ...FULL, zipCode })]) {
            assert.equal(res.status, 400);
            assert.equal(res.body.message, 'Complete your delivery address for a Shop order. Missing or wrong: pincode.');
        }
    }
    assert.equal(await count(), before0);
    assert.equal(await db.collection('checkouts').countDocuments(), 0);
    const p = await db.collection('products').findOne({ _id: item });
    assert.deepEqual([p.stock, p.stockShop], [10, 10]);

    // No phone on the address: the account's is used and kept on the order.
    const { phone: _p, ...noPhone } = FULL;
    const placed = await place(item, noPhone);
    assert.equal(placed.status, 201, JSON.stringify(placed.body));
    assert.equal(placed.body.data.order.customerPhone, '9876543210');
    const viaSplit = await split(item, FULL);
    assert.equal(viaSplit.status, 201, JSON.stringify(viaSplit.body));
});

test('Quick orders without a pincode are not touched by the Shop check', async () => {
    const res = await place(await product(), { ...FULL, zipCode: '' }, { fulfilmentMode: 'quick' });
    assert.doesNotMatch(String(res.body.message), /Shop order/);
    assert.equal(sr.calls.length, 0);
});

test('price quotes point out a bad address but still answer', async () => {
    const item = await product();
    const body = (deliveryAddress) => ({ sellerId: String(sellerId), items: [{ itemId: String(item), sellerId: String(sellerId), name: 'Tee', price: 500, quantity: 1 }], deliveryAddress, fulfilmentMode: 'standard' });
    for (const path of ['/orders/calculate', '/orders/checkout/calculate']) {
        const bad = ok(await call('POST', path, { as: userTok, body: body({ latitude: 22.71, longitude: 75.85, ...FULL, zipCode: '12' }) }), path);
        assert.deepEqual(bad.addressIssue.missing, ['pincode'], path);
        assert.equal(ok(await call('POST', path, { as: userTok, body: body({ latitude: 22.71, longitude: 75.85 }) }), path).addressIssue, null, path);
    }
});

test("no courier for the pincode refuses the order, asked from the store's pincode; an outage does not", async () => {
    const item = await product();
    sr.couriers = () => [];
    for (const send of [place, split]) assert.equal((await send(item, FULL)).body.message, 'Delivery is not available at this pincode.');
    assert.equal(sr.calls.find((c) => c.path === '/courier/serviceability/').query.get('pickup_postcode'), '452001');

    clearEstimates();
    sr.couriers = (q) => (q.get('cod') === '1' ? [] : [{ courier_name: 'X', estimated_delivery_days: 3 }]);
    assert.match((await place(item, FULL)).body.message, /Cash on Delivery is not available/);

    clearEstimates();
    sr.fail['/courier/serviceability/'] = 'down';
    assert.equal((await place(item, FULL)).status, 201);
});

test('without a pickup pincode the estimate does not claim "not serviceable"', async () => {
    delete process.env.SHIPROCKET_DEFAULT_PICKUP_PINCODE;
    sr.provider.pickupPincode = '';
    sr.couriers = () => [];
    const plain = ok(await call('GET', '/catalog/delivery-estimate?pincode=110001'), 'estimate');
    assert.deepEqual([plain.serviceable, plain.source], [true, 'default']);
    const store = ok(await call('GET', `/catalog/delivery-estimate?pincode=110001&sellerId=${sellerId}`), 'estimate for a store');
    assert.equal(store.serviceable, false);
});
