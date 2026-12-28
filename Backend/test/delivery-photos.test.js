/**
 * Photos of the products at the customer's door: who may upload them and when,
 * a repeated upload replacing the last one, the optional server-side rule, and
 * that only the rider and admins ever receive them.
 */
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import sharp from 'sharp';

const uploads = path.join(os.tmpdir(), `sopovi-delivery-photos-${process.pid}`);
process.env.UPLOAD_STORAGE_ROOT = uploads;
process.env.UPLOAD_BASE_URL = '/uploads';
process.env.REQUIRE_DELIVERY_PHOTO = '';

const { startApp, stopApp, tokenFor, call, callForm, ok } = await import('./helpers/app.js');

// Records what each socket room is sent.
const sent = [];
const socket = await import('../src/config/socket.js');
mock.module('../src/config/socket.js', {
    namedExports: {
        ...socket,
        getIO: () => ({ to: (room) => ({ emit: (event, payload) => sent.push({ room, event, payload: JSON.parse(JSON.stringify(payload)) }) }) }),
    },
});

const ids = {};
const as = {};
let Order;
let jpeg;
let png;

before(async () => {
    const db = await startApp();
    ({ Order } = await import('../src/modules/commerce/orders/models/order.model.js'));
    const { DeliveryPartner } = await import('../src/modules/commerce/delivery/models/deliveryPartner.model.js');
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const { User } = await import('../src/core/users/user.model.js');

    ids.seller = (await Seller.create({
        channels: { quick: { status: 'approved' }, shop: { status: 'approved' } },
        sellerName: 'Trends', ownerName: 'Owner', ownerPhone: '9300000101', phone: '9300000101', status: 'approved',
        location: { type: 'Point', coordinates: [75.89, 22.75] },
    }))._id;
    ids.user = (await User.create({ name: 'Buyer', phone: '9300000102', isActive: true }))._id;
    const rider = (name, phone) => DeliveryPartner.create({ name, phone, status: 'approved', availabilityStatus: 'online' });
    ids.rider = (await rider('Rahul', '9300000201'))._id;
    ids.other = (await rider('Imran', '9300000202'))._id;
    ids.admin = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({ _id: ids.admin, email: 'dp_admin@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });

    as.rider = tokenFor('DELIVERY_PARTNER', ids.rider);
    as.other = tokenFor('DELIVERY_PARTNER', ids.other);
    as.user = tokenFor('USER', ids.user);
    as.seller = tokenFor('SELLER', ids.seller);
    as.admin = tokenFor('ADMIN', ids.admin, { adminType: 'super_admin' });

    const image = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#c33' } });
    jpeg = await image().jpeg().toBuffer();
    png = await image().png().toBuffer();
});

after(async () => {
    await stopApp();
    await fs.rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
    process.env.REQUIRE_DELIVERY_PHOTO = '';
    sent.length = 0;
    await Order.deleteMany({});
});

let seq = 1000;
const makeOrder = (extra = {}) => Order.create({
    orderId: `DP${seq++}`,
    userId: ids.user, sellerId: ids.seller, fulfilmentMode: 'quick',
    items: [{ itemId: 'TEE', name: 'Tee', price: 500, quantity: 1 }],
    deliveryAddress: { name: 'Buyer', street: '12 Scheme 54', city: 'Indore', state: 'MP', zipCode: '452010', phone: '9300000102', location: { type: 'Point', coordinates: [75.9, 22.76] } },
    customerName: 'Buyer', customerPhone: '9300000102',
    pricing: { subtotal: 500, discount: 0, deliveryFee: 0, tax: 0, total: 500 },
    payment: { method: 'wallet', status: 'paid' },
    orderStatus: 'picked_up', deliveryOtp: '4321',
    dispatch: { status: 'accepted', deliveryPartnerId: ids.rider },
    deliveryState: { currentPhase: 'en_route_to_delivery', status: 'picked_up', pickedUpAt: new Date() },
    ...extra,
});
const atDoor = (extra = {}) => makeOrder({ deliveryState: { currentPhase: 'at_drop', status: 'reached_drop', pickedUpAt: new Date(), reachedDropAt: new Date() }, ...extra });

const form = (files, field = 'photos') => {
    const f = new FormData();
    if (!files.length) f.append('note', 'no photo');
    files.forEach(([buffer, type], i) => f.append(field, new Blob([buffer], { type }), `p${i}`));
    return f;
};
const url = (id) => `/delivery/orders/${id}/delivery-photos`;
const upload = (id, files, token = as.rider) => callForm('POST', url(id), { as: token, form: form(files) });
const jpegs = (n) => Array.from({ length: n }, () => [jpeg, 'image/jpeg']);
const refused = (res, status, message) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.equal(res.body.message, message);
};
const filesOnDisk = async () => (await fs.readdir(path.join(uploads, 'delivery/proof')).catch(() => [])).sort();
const nameOf = (u) => u.split('/').pop();

test('the whole trip: reach the door, OTP, photos, complete; the photos stay on the order', async () => {
    const o = await makeOrder();
    refused(await upload(o._id, jpegs(1)), 400, 'Confirm that you have reached the customer first.');

    ok(await call('PATCH', `/delivery/orders/${o._id}/reached-drop`, { as: as.rider }), 'reached drop');
    ok(await call('POST', `/delivery/orders/${o._id}/verify-drop-otp`, { as: as.rider, body: { otp: '4321' } }), 'otp');
    const res = await upload(o._id, [[jpeg, 'image/jpeg'], [png, 'image/png']]);
    const { photos } = ok(res, 'upload');
    assert.equal(res.body.message, 'Delivery photos saved');
    assert.equal(photos.length, 2);
    for (const p of photos) {
        assert.match(p, /^\/uploads\/delivery\/proof\/[\w-]+\.webp$/);
        assert.equal((await sharp(path.join(uploads, 'delivery/proof', nameOf(p))).metadata()).format, 'webp', 'a readable picture');
    }

    const trip = ok(await call('GET', '/delivery/orders/current', { as: as.rider }), 'current');
    assert.deepEqual(trip.activeOrder.deliveryState.deliveryPhotos, photos);

    const done = ok(await call('PATCH', `/delivery/orders/${o._id}/complete`, { as: as.rider, body: {} }), 'complete');
    assert.deepEqual(done.order.deliveryState.deliveryPhotos, photos);
    const doc = await Order.findById(o._id).lean();
    assert.equal(doc.orderStatus, 'delivered');
    assert.equal(doc.deliveryState.currentPhase, 'delivered');
    assert.ok(doc.deliveryState.pickedUpAt && doc.deliveryState.reachedDropAt && doc.deliveryState.deliveredAt);
    assert.ok(doc.deliveryState.deliveryPhotosAt);
    assert.deepEqual(doc.deliveryState.deliveryPhotos, photos);

    refused(await upload(o._id, jpegs(1)), 400, 'This order is already closed.');
    assert.deepEqual((await Order.findById(o._id).lean()).deliveryState.deliveryPhotos, photos);
});

test('sending again replaces the photos and clears the old files', async () => {
    const before = await filesOnDisk();
    const o = await atDoor();
    ok(await upload(o._id, jpegs(3)), 'three');
    const { photos } = ok(await upload(o._id, jpegs(1)), 'one');
    assert.deepEqual((await Order.findById(o._id).lean()).deliveryState.deliveryPhotos, photos);
    assert.deepEqual((await filesOnDisk()).filter((f) => !before.includes(f)), photos.map(nameOf));
});

test('the same upload sent twice at once leaves one set, with its files', async () => {
    const before = await filesOnDisk();
    const o = await atDoor();
    const all = await Promise.all([1, 2, 3].map(() => upload(o._id, jpegs(2))));
    all.forEach((r) => ok(r, 'upload'));
    const saved = (await Order.findById(o._id).lean()).deliveryState.deliveryPhotos;
    assert.equal(saved.length, 2);
    assert.deepEqual((await filesOnDisk()).filter((f) => !before.includes(f)), saved.map(nameOf).sort());
});

test('an order finished while photos are being saved does not lose the saved ones', async () => {
    const o = await atDoor();
    const stale = await Order.findById(o._id);
    const { photos } = ok(await upload(o._id, jpegs(1)), 'upload');
    // What completeDelivery does with a copy read before the upload landed.
    stale.set({ 'deliveryState.currentPhase': 'delivered' });
    await stale.save();
    assert.deepEqual((await Order.findById(o._id).lean()).deliveryState.deliveryPhotos, photos);
});

test('bad uploads are refused with the message the rider sees, and leave nothing behind', async () => {
    const before = await filesOnDisk();
    const o = await atDoor();
    refused(await upload(o._id, []), 400, 'Please add a photo of the products.');
    refused(await call('POST', url(o._id), { as: as.rider, body: {} }), 400, 'Please add a photo of the products.');
    refused(await upload(o._id, jpegs(6)), 400, 'You can upload up to 5 photos.');
    refused(await upload(o._id, [[jpeg, 'image/jpeg'], [Buffer.from('not a picture'), 'image/jpeg']]), 400, 'Only JPEG and PNG images are allowed.');
    refused(await upload(o._id, [[await sharp(jpeg).webp().toBuffer(), 'image/jpeg']]), 400, 'Only JPEG and PNG images are allowed.');
    refused(await upload(o._id, jpegs(1), as.other), 403, 'Not your order');
    refused(await upload(new mongoose.Types.ObjectId(), jpegs(1)), 404, 'Order not found');
    assert.equal((await upload(o._id, jpegs(1), as.user)).status, 403, 'customers cannot upload');
    const cancelled = await atDoor({ orderStatus: 'cancelled_by_admin' });
    refused(await upload(cancelled._id, jpegs(1)), 400, 'This order is already closed.');
    assert.deepEqual(await filesOnDisk(), before);

    assert.equal(ok(await upload(o._id, jpegs(5)), 'five is fine').photos.length, 5);
    ok(await upload(o._id, [[jpeg, 'application/octet-stream']]), 'a real photo sent without its type');
});

test('only the rider and admins receive the photos', async () => {
    const o = await atDoor();
    const { photos } = ok(await upload(o._id, jpegs(1)), 'upload');
    const has = (value) => JSON.stringify(value).includes('deliveryPhotos');

    const admin = ok(await call('GET', `/admin/orders/${o._id}`, { as: as.admin }), 'admin');
    const adminOrder = admin.order || admin;
    assert.deepEqual(adminOrder.deliveryState.deliveryPhotos, photos);
    assert.ok(adminOrder.deliveryState.deliveryPhotosAt);

    const checkOthers = async (when) => {
        for (const [who, p] of [['user', `/orders/${o._id}`], ['user', '/orders'], ['seller', `/seller/orders/${o._id}`], ['seller', '/seller/orders']]) {
            const res = await call('GET', p, { as: as[who] });
            ok(res, `${who} ${p}`);
            assert.ok(JSON.stringify(res.body).includes('Tee'), `${who} ${p} has the order`);
            assert.ok(!has(res.body), `${who} ${p} ${when}`);
        }
    };
    await checkOthers('at the door');

    ok(await call('PATCH', `/delivery/orders/${o._id}/reached-drop`, { as: as.rider }), 'reached drop again');
    ok(await call('PATCH', `/delivery/orders/${o._id}/complete`, { as: as.rider, body: { otp: '4321' } }), 'complete');
    const updates = sent.filter((s) => s.event === 'order_status_update' && s.payload.deliveryState);
    const toRider = updates.filter((s) => s.room.includes(String(ids.rider)));
    const toOthers = updates.filter((s) => !s.room.includes(String(ids.rider)));
    assert.ok(toRider.length && toRider.every((s) => has(s.payload)), 'the rider app keeps its photos');
    assert.ok(toOthers.length >= 4 && !toOthers.some((s) => has(s.payload)), 'live updates to the store and customer have none');
    await checkOthers('after delivery');
});

test('an admin marking it delivered keeps the photos, and tells nobody else about them', async () => {
    const o = await atDoor();
    const { photos } = ok(await upload(o._id, jpegs(1)), 'upload');
    sent.length = 0;
    const { markOrderDeliveredAdmin } = await import('../src/modules/commerce/orders/services/order.service.js');
    await markOrderDeliveredAdmin(String(o._id), String(ids.admin));
    const doc = await Order.findById(o._id).lean();
    assert.equal(doc.orderStatus, 'delivered');
    assert.ok(doc.deliveryState.reachedDropAt);
    assert.deepEqual(doc.deliveryState.deliveryPhotos, photos);
    assert.ok(sent.length && !JSON.stringify(sent).includes('deliveryPhotos'));
});

test('REQUIRE_DELIVERY_PHOTO: off lets the old app finish, on asks for a photo on every rider route', async () => {
    const message = 'Upload a photo of the products before completing delivery.';
    ok(await call('PATCH', `/delivery/orders/${(await atDoor())._id}/complete`, { as: as.rider, body: {} }), 'off');

    process.env.REQUIRE_DELIVERY_PHOTO = 'true';
    const o = await atDoor();
    refused(await call('PATCH', `/delivery/orders/${o._id}/complete`, { as: as.rider, body: {} }), 400, message);
    refused(await call('PATCH', `/delivery/orders/${o._id}/status`, { as: as.rider, body: { orderStatus: 'delivered' } }), 400, message);
    assert.equal((await Order.findById(o._id).lean()).orderStatus, 'picked_up');
    ok(await upload(o._id, jpegs(1)), 'upload');
    ok(await call('PATCH', `/delivery/orders/${o._id}/complete`, { as: as.rider, body: {} }), 'on, with a photo');
});
