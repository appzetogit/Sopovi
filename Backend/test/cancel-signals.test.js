/**
 * Who hears of a cancelled order, in whose words; what a store or customer may
 * not cancel; and what a customer sees of a return's history.
 */
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

// The runner reads results from the same stream as the server's log lines.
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
    namedExports: {
        ...realPush,
        sendNotificationToOwner: async ({ ownerType, ownerId, payload }) => { pushes.push({ to: ownerType, id: String(ownerId), ...payload }); },
        sendNotificationToOwners: async (to, p) => { for (const t of to) pushes.push({ to: t.ownerType, id: String(t.ownerId), ...p }); },
    },
});

const oid = () => new mongoose.Types.ObjectId();
const ids = { user: null, seller: null, rider: oid(), other: oid(), admin: oid() };
let Order; let ReturnRequest; let orders; let rooms;
let userTok; let sellerTok; let adminTok; let riderTok;

before(async () => {
    const db = await startApp();
    ({ Order } = await import('../src/modules/commerce/orders/models/order.model.js'));
    ({ ReturnRequest } = await import('../src/modules/commerce/orders/models/returnRequest.model.js'));
    orders = await import('../src/modules/commerce/orders/services/order.service.js');
    ({ rooms } = realSocket);
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const { User } = await import('../src/core/users/user.model.js');
    const { DeliveryPartner } = await import('../src/modules/commerce/delivery/models/deliveryPartner.model.js');
    ids.seller = (await Seller.create({
        channels: { quick: { status: 'approved' }, shop: { status: 'approved' } },
        sellerName: 'Tee Store', ownerName: 'Owner', ownerPhone: '9200000001', phone: '9200000001', status: 'approved',
        location: { type: 'Point', coordinates: [77.59, 12.97] },
    }))._id;
    ids.user = (await User.create({ name: 'Buyer', phone: '9200000002', isActive: true }))._id;
    await DeliveryPartner.collection.insertOne({ _id: ids.rider, name: 'Rahul', phone: '9200000003', status: 'approved', isActive: true });
    await db.collection('admins').insertOne({ _id: ids.admin, email: 'cs_admin@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    userTok = tokenFor('USER', ids.user);
    sellerTok = tokenFor('SELLER', ids.seller);
    riderTok = tokenFor('DELIVERY_PARTNER', ids.rider);
    adminTok = tokenFor('ADMIN', ids.admin, { adminType: 'super_admin' });
});
after(stopApp);
beforeEach(() => { sent.length = 0; pushes.length = 0; });

const make = (orderStatus, extra = {}) => Order.create({
    userId: ids.user, sellerId: ids.seller, fulfilmentMode: 'quick', orderStatus,
    items: [{ itemId: 'X', name: 'Tee', price: 500, quantity: 1 }],
    deliveryAddress: { name: 'Buyer', street: '1 MG Road', city: 'Bengaluru', state: 'KA', zipCode: '560001', phone: '9200000002', location: { type: 'Point', coordinates: [77.62, 12.93] } },
    pricing: { subtotal: 500, total: 500 },
    payment: { method: 'cash', status: 'cod_pending' },
    ...extra,
});
const carried = { dispatch: { status: 'accepted', deliveryPartnerId: ids.rider } };
const ringing = {
    dispatch: { status: 'unassigned', offeredTo: [{ partnerId: ids.rider }, { partnerId: ids.other }, { partnerId: ids.other }, { partnerId: oid(), action: 'rejected' }] },
};
const cancel = (o) => call('PATCH', `/orders/${o._id}/cancel`, { as: userTok, body: { reason: 'Changed my mind' } });
const sellerCancel = (o) => call('PATCH', `/seller/orders/${o._id}/status`, { as: sellerTok, body: { orderStatus: 'cancelled_by_seller', reason: 'out_of_stock' } });
const to = (who) => pushes.filter((p) => p.to === who);

test('a customer cancel is pushed to the rider, and the store gets its own words', async () => {
    const o = await make('ready_for_pickup', carried);
    ok(await cancel(o), 'cancel');
    const [rider] = to('DELIVERY_PARTNER');
    assert.equal(to('DELIVERY_PARTNER').length, 1);
    assert.equal(rider.id, String(ids.rider));
    assert.match(rider.title, /cancelled/);
    assert.equal(rider.data.orderStatus, 'cancelled_by_user');
    assert.equal(rider.data.orderId, String(o._id));

    const [store] = to('SELLER');
    assert.match(`${store.title} ${store.body}`, /cancelled by the customer.*Stop packing.*Changed my mind/);
    assert.doesNotMatch(store.body, /your order/i);
    assert.equal(store.data.type, 'order_cancelled');
    assert.match(to('USER')[0].body, /Your order has been cancelled/);
    assert.doesNotMatch(sent.find((s) => s.room === rooms.seller(ids.seller)).message, /successfully|your refund/i);
    assert.ok(!sent.some((s) => s.event === 'order_claimed'), 'no offer to withdraw once a rider has it');
});

test('an offer still ringing is withdrawn whoever cancels', async () => {
    const ways = {
        customer: cancel,
        store: sellerCancel,
        admin: (o) => call('PATCH', `/admin/orders/${o._id}/reject`, { as: adminTok, body: { reason: 'Test' } }),
    };
    for (const [who, run] of Object.entries(ways)) {
        sent.length = 0; pushes.length = 0;
        const o = await make('confirmed', ringing);
        ok(await run(o), who);
        const claimed = sent.filter((s) => s.event === 'order_claimed');
        assert.deepEqual(claimed.map((s) => s.room).sort(), [rooms.delivery(ids.rider), rooms.delivery(ids.other)].sort(), `${who}: each ringing rider once`);
        assert.equal(claimed[0].orderId, String(o._id));
        assert.equal(claimed[0].reason, 'cancelled');
        const quiet = to('DELIVERY_PARTNER').filter((p) => p.data.type === 'order_taken');
        assert.equal(quiet.length, 2, who);
        assert.ok(quiet.every((p) => p.dataOnly), 'it closes a screen and shows nothing');
    }
});

test('a Quick order not accepted in time is pushed to customer and store, once', async () => {
    const o = await make('created', { acceptanceDeadlineAt: new Date(Date.now() - 1000) });
    await orders.expireUnacceptedOrderById(o._id);
    await orders.expireUnacceptedOrderById(o._id);
    assert.equal((await Order.findById(o._id).lean()).orderStatus, 'cancelled_by_seller');
    assert.equal(to('USER').length, 1);
    assert.equal(to('SELLER').length, 1);
    assert.match(to('USER')[0].body, /didn't respond in time/);
    assert.match(to('SELLER')[0].body, /not accepted in time/);
    assert.equal(to('USER')[0].data.orderStatus, 'cancelled_by_seller');
});

test('a store cannot cancel a Quick order its rider has collected', async () => {
    for (const [status, extra] of [['picked_up', {}], ['reached_drop', {}], ['ready_for_pickup', { deliveryState: { pickedUpAt: new Date() } }]]) {
        const o = await make(status, { ...carried, ...extra });
        const r = await sellerCancel(o);
        assert.equal(r.status, 400, status);
        assert.match(r.body.message, /already picked up/);
        assert.equal((await Order.findById(o._id).lean()).orderStatus, status);
    }
    ok(await sellerCancel(await make('ready_for_pickup', carried)), 'before pickup it still can');
});

test('a free replacement can be cancelled by neither store nor customer', async () => {
    const o = await make('confirmed', { fulfilmentMode: 'standard', replacementOf: { orderId: oid(), orderReadableId: 'ORD-1' } });
    for (const run of [sellerCancel, cancel]) {
        const r = await run(o);
        assert.equal(r.status, 400);
        assert.match(r.body.message, /free replacement/);
    }
    assert.equal((await Order.findById(o._id).lean()).orderStatus, 'confirmed');
});

test('rejecting after pickup sends the rider to support', async () => {
    const o = await make('picked_up', carried);
    const r = await call('PATCH', `/delivery/orders/${o._id}/reject`, { as: riderTok });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /call support/);
    assert.doesNotMatch(r.body.message, /emergency/i);
});

test('customer and store see no technical errors or admin notes on a return; the admin does', async () => {
    const o = await make('delivered', { fulfilmentMode: 'standard', deliveryState: { deliveredAt: new Date() } });
    const at = new Date();
    const r = await ReturnRequest.create({
        orderId: o._id, orderReadableId: 'ORD-1', userId: ids.user, sellerId: ids.seller,
        items: [{ itemId: 'X', name: 'Tee', price: 500, quantity: 1 }], reason: 'Too small', status: 'received',
        reverseShipment: { error: 'Shiprocket 422: SECRETISH' },
        refund: { status: 'failed', error: 'E11000 SECRETISH' },
        history: [
            { at, status: 'requested', byRole: 'USER', byId: String(ids.user) },
            { at, status: 'approved', byRole: 'ADMIN', byId: String(ids.admin), note: 'SECRETISH customer returns a lot' },
            { at, status: 'received', byRole: 'ADMIN', byId: String(ids.admin), note: 'Replacement not possible (SECRETISH undefined); refunded instead' },
        ],
    });
    const mine = ok(await call('GET', `/orders/${o._id}/returns`, { as: userTok }), 'customer').returns[0];
    const stores = ok(await call('GET', '/seller/returns', { as: sellerTok }), 'store').data[0];
    for (const seen of [mine, stores]) {
        assert.doesNotMatch(JSON.stringify(seen), /SECRETISH/);
        assert.equal(seen._id, String(r._id));
        assert.equal(seen.reverseShipment, null);
        assert.equal(seen.refund.status, 'failed');
        assert.equal(seen.history.length, 3);
        assert.match(seen.history[2].note, /couldn't send a replacement/);
        assert.equal(seen.history[1].byId, undefined);
    }
    const full = ok(await call('GET', `/admin/returns/${r._id}`, { as: adminTok }), 'admin');
    assert.match(full.reverseShipment.error, /SECRETISH/);
    assert.match(full.history[1].note, /SECRETISH/);
});
