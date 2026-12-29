/**
 * What happens in the courier's panel reaches the order: a cancelled parcel
 * frees it, a changed courier gives it the new number, every status moves it
 * the right way, and people are told once. Shiprocket is simulated with the
 * answers it really gives (a cancelled number has no status, only a text).
 */
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

// The test runner reads its results (Buffers) from the same stream as the server's
// log lines (strings), and now and then fails to tell them apart: drop the log.
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => (typeof chunk === 'string' ? true : write(chunk, ...rest));

const { startApp, stopApp, tokenFor, call, ok } = await import('./helpers/app.js');
const sent = []; const pushes = [];
const realSocket = await import('../src/config/socket.js');
mock.module('../src/config/socket.js', {
    namedExports: { ...realSocket, getIO: () => ({ to: (room) => ({ emit: (event, p) => sent.push({ room, event, ...p }) }) }) },
});
const realPush = await import('../src/core/notifications/firebase.service.js');
mock.module('../src/core/notifications/firebase.service.js', {
    namedExports: { ...realPush, sendNotificationToOwners: async (to, p) => { for (const t of to) pushes.push({ to: t.ownerType, ...p }); } },
});

let db; let Order; let shipping; let ShiprocketProvider; let istDate; let admin; let tracking; let work;
let sellerTok; let userTok; let adminTok; let otherTok; let sr;
const oid = () => new mongoose.Types.ObjectId();
const sellerId = oid(); const userId = oid();
const LOC = { type: 'Point', coordinates: [75.85, 22.71] };
const ADDRESS = { street: '5 MG Road', city: 'Delhi', state: 'Delhi', zipCode: '110001', phone: '9876543210', location: LOC };
let nextId = 100;

class FakeShiprocket {
    constructor() {
        Object.assign(this, { orders: [], calls: [], down: new Set(), status: '', scans: [], track: {} });
        this.provider = new ShiprocketProvider({ email: 'api@shop.in', password: 'p', fetchImpl: (u, o) => this.handle(u, o) });
    }
    count(path) { return this.calls.filter((c) => c.path.startsWith(path)).length; }
    async handle(url, opts) {
        const u = new URL(url); const path = u.pathname.replace('/v1/external', '');
        const body = opts.body ? JSON.parse(opts.body) : null;
        this.calls.push({ path, body });
        const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
        if ([...this.down].some((p) => path.startsWith(p))) return json({ message: 'down' }, 500);
        if (path === '/auth/login') return json({ token: 't' });
        if (path === '/settings/company/pickup') return json({ data: { shipping_address: [] } });
        if (path === '/orders') {
            return json({ data: this.orders.filter((o) => o.ref === u.searchParams.get('search'))
                .map((o) => ({ id: o.id, channel_order_id: o.ref, status: o.status, shipments: [{ id: o.shipmentId, awb: o.awb, courier: o.courier }] })) });
        }
        if (path.startsWith('/orders/show/')) {
            const o = this.orders.find((x) => String(x.id) === path.split('/').pop());
            return json({ data: { id: o.id, status: o.status, shipments: { id: o.shipmentId, awb: o.awb, courier: o.courier } } });
        }
        if (path === '/orders/create/adhoc') {
            nextId += 1;
            const o = { id: nextId, shipmentId: nextId + 5000, ref: body.order_id, awb: '', status: 'NEW', courier: 'Delhivery', body };
            this.orders.push(o);
            return json({ order_id: o.id, shipment_id: o.shipmentId });
        }
        if (path === '/courier/assign/awb') {
            const o = this.orders.find((x) => String(x.shipmentId) === String(body.shipment_id));
            nextId += 1; o.awb = `AWB${nextId}`; o.status = 'READY TO SHIP';
            return json({ response: { data: { awb_code: o.awb, courier_name: o.courier } } });
        }
        if (path === '/courier/generate/label') return json({ label_url: 'https://x/label.pdf' });
        if (path.startsWith('/courier/track/awb/')) {
            const awb = path.split('/').pop();
            if (!this.orders.some((o) => o.awb === awb && !/^CANCEL/.test(o.status))) {
                return json({ tracking_data: { track_status: 0, shipment_track: [{ awb_code: '', current_status: '' }], shipment_track_activities: null, error: 'Ohh! This AWB has been cancelled.' } });
            }
            return json({ tracking_data: { shipment_track: [{ current_status: this.status }], shipment_track_activities: this.scans, ...this.track } });
        }
        return json({});
    }
}

before(async () => {
    process.env.COURIER_WEBHOOK_TOKEN = 'test-callback-token';
    db = await startApp();
    Order = mongoose.model('Order');
    shipping = await import('../src/modules/commerce/delivery/services/shipping/index.js');
    ({ ShiprocketProvider, istDate } = await import('../src/modules/commerce/delivery/services/shipping/shiprocket.provider.js'));
    admin = await import('../src/modules/commerce/orders/services/shipmentAdmin.service.js');
    tracking = await import('../src/modules/commerce/orders/services/shipmentTracking.service.js');
    work = await import('../src/modules/commerce/orders/services/courierBooking.service.js');
    const adminId = oid();
    await db.collection('admins').insertOne({ _id: adminId, email: 'panel@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    await db.collection('sellers').insertOne({
        _id: sellerId, sellerName: 'Indore Store', ownerPhone: '9000000101', phone: '9000000101', addressLine1: '12 Sarafa', city: 'Indore', state: 'MP', pincode: '452001',
        location: LOC, status: 'approved', isActive: true, channels: { shop: { status: 'approved' }, quick: { status: 'approved' } },
    });
    const other = oid();
    await db.collection('users').insertMany([
        { _id: userId, name: 'Asha', phone: '9876543210', isActive: true, role: 'USER' },
        { _id: other, name: 'Ravi', phone: '9876543211', isActive: true, role: 'USER' },
    ]);
    sellerTok = tokenFor('SELLER', sellerId); userTok = tokenFor('USER', userId); otherTok = tokenFor('USER', other);
    adminTok = tokenFor('ADMIN', adminId, { adminType: 'super_admin' });
});
after(async () => {
    shipping.setShippingProvider(null);
    const { closeBullMQConnection } = await import('../src/queues/connection.js');
    await closeBullMQConnection().catch(() => {});
    await stopApp();
});
beforeEach(async () => {
    sr = new FakeShiprocket(); shipping.setShippingProvider(sr.provider); tracking.clearTrackingCache();
    await db.collection('orders').deleteMany({}); sent.length = 0; pushes.length = 0;
});

const read = (_id) => db.collection('orders').findOne({ _id });
const book = async (_id) => ok(await call('POST', `/seller/orders/${_id}/shipment`, { as: sellerTok }), 'book').shipment;
/** A booked order and its order in the fake Shiprocket. */
const booked = async (extra = {}) => {
    const _id = oid(); const no = `ORD-${String(_id).slice(-10)}`;
    await db.collection('orders').insertOne({
        _id, order_id: no, orderId: no, userId, sellerId, fulfilmentMode: 'standard', orderStatus: 'confirmed', shipment: null,
        customerName: 'Asha', customerPhone: '9876543210', deliveryAddress: ADDRESS,
        items: [{ itemId: String(oid()), name: 'Tee', quantity: 1, price: 500 }],
        pricing: { subtotal: 500, total: 500 }, payment: { method: 'cash', status: 'cod_pending', amountDue: 500 },
        dispatch: { status: 'unassigned' }, statusHistory: [], createdAt: new Date(), ...extra,
    });
    const s = await book(_id);
    sent.length = 0; pushes.length = 0;
    return { _id, awb: s.awb, theirs: sr.orders.at(-1) };
};
const track = (_id) => admin.trackShipmentAdmin(String(_id), null);
const asUser = (_id, as = userTok) => call('GET', `/orders/${_id}/shipment/track`, { as });
const hook = (body, key = 'test-callback-token') => call('POST', '/webhooks/courier-updates', { body, headers: { 'x-api-key': key } });
const eventually = async (check, what) => {
    for (let i = 0; i < 100; i += 1) { if (await check()) return; await new Promise((r) => { setTimeout(r, 20); }); }
    assert.fail(`never happened: ${what}`);
};

test('cancelled in the panel: the job frees the order, the store is told, a new booking is a new parcel', async () => {
    const { _id, awb, theirs } = await booked();
    theirs.status = 'CANCELED'; theirs.awb = '';
    assert.equal((await admin.syncActiveShipmentTracking()).tracked, 1);
    let o = await read(_id);
    assert.equal(o.orderStatus, 'ready_for_pickup', 'the order itself is not cancelled');
    assert.equal(o.shipment.awb, null);
    assert.equal(o.shipment.status, 'cancelled');
    assert.equal(o.shipment.cancelledAwb, awb);
    assert.equal(o.shipment.providerOrderId, null);
    const told = pushes.filter((p) => p.data.type === 'shipment_cancelled');
    assert.deepEqual(told.map((p) => [p.to, p.data.awb]), [['SELLER', awb]]);
    assert.equal(sent.filter((e) => e.event === 'shipment_cancelled').length, 1);
    assert.equal((await admin.syncActiveShipmentTracking()).due, 0, 'not asked about again');
    const again = await book(_id);
    assert.notEqual(again.awb, awb);
    assert.match(sr.orders.at(-1).ref, /-2$/);
    o = await read(_id);
    assert.equal(o.shipment.cancelledAwb, awb);
    assert.equal(sr.count('/orders/create/adhoc'), 2);
});

test('after a cancel in the panel the customer and the store can cancel the order', async () => {
    for (const who of ['customer', 'store']) {
        const { _id, theirs } = await booked();
        const cancel = () => (who === 'customer'
            ? call('PATCH', `/orders/${_id}/cancel`, { as: userTok, body: { reason: 'Changed my mind' } })
            : call('PATCH', `/seller/orders/${_id}/status`, { as: sellerTok, body: { orderStatus: 'cancelled_by_seller', reason: 'out_of_stock' } }));
        assert.equal((await cancel()).status, 400, `${who}: not while the parcel is booked`);
        theirs.status = 'CANCELED'; theirs.awb = '';
        await track(_id);
        ok(await cancel(), who);
    }
});

test('when Shiprocket cannot be asked about the order, or only plans to cancel, nothing is freed', async () => {
    const { _id, awb, theirs } = await booked();
    theirs.status = 'CANCELLATION REQUESTED';
    await track(_id);
    assert.equal((await read(_id)).shipment.awb, awb);
    theirs.status = 'CANCELED'; sr.down.add('/orders/show');
    await track(_id);
    const o = await read(_id);
    assert.equal(o.shipment.awb, awb);
    assert.notEqual(o.shipment.status, 'cancelled');
    assert.ok(o.shipment.lastTrackedAt, 'stamped, so it does not block the queue');
    sr.down.clear();
    await track(_id);
    assert.equal((await read(_id)).shipment.awb, null);
});

test('courier changed in the panel: same order, new number and label, never a second parcel', async () => {
    const { _id, awb, theirs } = await booked();
    theirs.awb = 'NEWAWB1'; theirs.courier = 'Blue Dart';
    await track(_id);
    let o = await read(_id);
    assert.equal(o.shipment.awb, 'NEWAWB1');
    assert.equal(o.shipment.courierName, 'Blue Dart');
    assert.equal(o.shipment.cancelledAwb, awb);
    assert.equal(o.shipment.labelUrl, '');
    assert.deepEqual(pushes.map((p) => [p.to, p.data.type]), [['SELLER', 'shipment_changed']]);
    await work.finishPendingCourierWork();
    o = await read(_id);
    assert.ok(o.shipment.pickupRequestedAt && o.shipment.labelUrl);
    assert.equal(sr.count('/orders/create/adhoc'), 1);
});

test('only the number was cancelled: booking again takes a new number on the same Shiprocket order', async () => {
    const { _id, awb, theirs } = await booked();
    theirs.awb = ''; theirs.status = 'NEW';
    await track(_id);
    const o = await read(_id);
    assert.equal(o.shipment.awb, null);
    assert.equal(o.shipment.providerOrderId, String(theirs.id));
    assert.notEqual((await book(_id)).awb, awb);
    assert.equal(sr.count('/orders/create/adhoc'), 1);
});

test('cancelled after pickup or delivery: the number stays, only the admin is told, once', async () => {
    for (const orderStatus of ['picked_up', 'delivered']) {
        const { _id, awb, theirs } = await booked();
        await db.collection('orders').updateOne({ _id }, { $set: { orderStatus } });
        theirs.status = 'CANCELED'; theirs.awb = '';
        await track(_id); await track(_id);
        const o = await read(_id);
        assert.equal(o.orderStatus, orderStatus);
        assert.equal(o.shipment.awb, awb);
        assert.equal(o.shipment.status, 'cancelled');
        assert.deepEqual(pushes.map((p) => p.to), ['ADMIN'], orderStatus);
        pushes.length = 0;
    }
});

test('an order left stuck by the old code is freed by the job', async () => {
    const { _id, theirs } = await booked();
    await db.collection('orders').updateOne({ _id }, { $set: { 'shipment.status': 'cancelled', 'shipment.lastTrackedAt': new Date(0) } });
    theirs.status = 'CANCELED'; theirs.awb = '';
    await admin.syncActiveShipmentTracking();
    assert.equal((await read(_id)).shipment.awb, null);
});

test('every Shiprocket status moves the order the right way; unknown words change nothing', async () => {
    const cases = {
        'PICKUP QUEUED': ['manifested', 'ready_for_pickup'], 'Out For Pickup': ['out_for_pickup', 'ready_for_pickup'],
        'REACHED AT DESTINATION HUB': ['in_transit', 'picked_up'], MISROUTED: ['in_transit', 'picked_up'], ' In  Transit ': ['in_transit', 'picked_up'],
        LOST: ['lost', 'picked_up'], DAMAGED: ['damaged', 'picked_up'], DESTROYED: ['destroyed', 'picked_up'], RTO_OFD: ['rto_in_transit', 'picked_up'],
    };
    for (const [word, [status, orderStatus]] of Object.entries(cases)) {
        const { _id } = await booked();
        sr.status = word;
        await track(_id);
        const o = await read(_id);
        assert.deepEqual([o.shipment.status, o.orderStatus], [status, orderStatus], word);
    }
    const { _id } = await booked();
    sr.status = 'OUT FOR DELIVERY'; await track(_id);
    for (const word of ['SOME NEW WORD', 'CANCELLATION REQUESTED', '']) {
        sr.status = word; await track(_id);
        assert.equal((await read(_id)).shipment.status, 'out_for_delivery', `'${word}'`);
    }
});

test('each step is told once; a second delivery try is told again', async () => {
    const { _id } = await booked();
    const types = () => pushes.filter((p) => p.to === 'USER').map((p) => p.title.replace(/Order ORD-\w+ /, ''));
    for (const word of ['IN TRANSIT', 'IN TRANSIT', 'OUT FOR DELIVERY', 'IN TRANSIT', 'OUT FOR DELIVERY']) { sr.status = word; await track(_id); }
    assert.deepEqual(types(), ['shipped', 'is out for delivery']);
    assert.match(pushes.at(-1).body, /₹500 ready/);
    assert.equal(pushes.at(-1).data.type, 'order_status_update');
    sr.scans = [{ date: '2026-12-29 11:00:00', status: 'NDR', activity: 'Undelivered: phone off', location: 'Delhi' }];
    sr.status = 'UNDELIVERED'; await track(_id); await track(_id);
    sr.status = 'OUT FOR DELIVERY'; await track(_id);
    sr.status = 'RTO INITIATED'; await track(_id);
    sr.status = 'RTO IN TRANSIT'; await track(_id);
    assert.deepEqual(types(), ['shipped', 'is out for delivery', 'could not be delivered', 'is out for delivery', 'is going back']);
    assert.equal(pushes.filter((p) => p.to === 'SELLER').length, 1);
    // The customer's website pops up on 'ready_for_pickup' updates, so courier steps there stay quiet.
    assert.equal(sent.some((e) => e.room.includes(String(userId)) && e.orderStatus === 'ready_for_pickup'), false);
});

test('customer tracking: newest scan first in Indian time, saved, one courier call in 2 minutes', async () => {
    const { _id, awb } = await booked();
    sr.status = 'IN TRANSIT'; sr.track = { etd: '2026-12-31 18:00:00' };
    sr.scans = [
        { date: '2026-12-29 09:00:00', status: 'PKD', 'sr-status-label': 'PICKED UP', activity: 'Picked up', location: 'Indore' },
        { date: '2026-12-29 14:30:00', status: 'IT', 'sr-status-label': 'IN TRANSIT', activity: 'Left hub', location: 'Bhopal' },
    ];
    const [a, b] = await Promise.all([asUser(_id), asUser(_id)]);
    const d = ok(a, 'track'); ok(b, 'track');
    ok(await call('GET', `/seller/orders/${_id}/shipment/track`, { as: sellerTok }), 'seller');
    assert.deepEqual(d.shipment, { awb, courierName: 'Delhivery', etd: '2026-12-31T12:30:00.000Z', status: 'in_transit' });
    assert.deepEqual(d.events.map((e) => [e.activity, e.location, e.at]), [['Left hub', 'Bhopal', '2026-12-29T09:00:00.000Z'], ['Picked up', 'Indore', '2026-12-29T03:30:00.000Z']]);
    assert.equal(sr.count('/courier/track/awb/'), 1);
    const o = await read(_id);
    assert.equal(o.orderStatus, 'picked_up');
    assert.equal(o.shipment.status, 'in_transit');
    assert.equal((await asUser(_id, otherTok)).status, 404, 'not someone else\'s order');
    assert.equal((await call('GET', `/orders/${_id}/shipment/track`)).status, 401);
});

test('customer tracking: before booking, after a panel cancel, and when Shiprocket is down', async () => {
    const { _id, theirs } = await booked();
    sr.status = 'OUT FOR DELIVERY'; await track(_id);
    sr.down.add('/courier/track');
    const d = ok(await asUser(_id), 'down');
    assert.equal(d.refreshed, false);
    assert.equal(d.shipment.status, 'out_for_delivery');
    const second = await booked();
    sr.down.clear(); second.theirs.status = 'CANCELED'; second.theirs.awb = '';
    assert.equal(ok(await asUser(second._id), 'cancelled').shipment, null);
    assert.equal(ok(await asUser(second._id), 'still').shipment, null);
    assert.ok(theirs);
});

test('courier updates need the token, use only the number, and are read back from Shiprocket', async () => {
    const { _id, awb } = await booked();
    assert.equal((await hook({ awb, current_status: 'DELIVERED' }, 'wrong')).status, 401);
    assert.equal((await hook({ awb: { $ne: null } })).status, 200);
    assert.equal((await hook({ awb: 'NOTOURS' })).status, 200);
    assert.equal(sr.count('/courier/track'), 0);
    sr.status = 'IN TRANSIT';
    assert.equal((await hook({ awb, current_status: 'DELIVERED' })).status, 200);
    await eventually(async () => (await read(_id)).shipment.status === 'in_transit', 'status saved');
    assert.equal((await read(_id)).orderStatus, 'picked_up', 'the body said delivered; Shiprocket did not');
    const token = process.env.COURIER_WEBHOOK_TOKEN;
    delete process.env.COURIER_WEBHOOK_TOKEN;
    assert.equal((await hook({ awb }, '')).status, 401, 'refused while no token is set');
    process.env.COURIER_WEBHOOK_TOKEN = token;
});

test('a wrong account number does not hide a good address number', async () => {
    const { theirs } = await booked({ customerPhone: '1234567890' });
    assert.equal(theirs.body.billing_phone, '9876543210');
});

test('times without a zone are Indian', () => {
    assert.equal(istDate('2026-12-29 14:30:00').toISOString(), '2026-12-29T09:00:00.000Z');
    assert.equal(istDate('2026-12-29T14:30:00Z').toISOString(), '2026-12-29T14:30:00.000Z');
    assert.equal(istDate('rubbish'), null);
    assert.equal(istDate(''), null);
});
