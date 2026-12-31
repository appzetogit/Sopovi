/**
 * Services per pincode, stores per pincode, Cash on Delivery per pincode and
 * customer, the Quick/Shop choice, the preferred delivery time, the store's
 * pickup code, and labels / Excel for many orders at once.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { startApp, stopApp, tokenFor, call, ok } from './helpers/app.js';

const AT = { lat: 12.9716, lng: 77.5946 };
const POINT = { type: 'Point', coordinates: [AT.lng, AT.lat] };
const ZONE = [[12.8, 77.4], [12.8, 77.8], [13.2, 77.8], [13.2, 77.4]].map(([latitude, longitude]) => ({ latitude, longitude }));
const ids = {}; const M = {};
let admin; let officer; let user; let api; let raw;

before(async () => {
    const db = await startApp();
    const load = async (name, path) => { M[name] = (await import(`../src/${path}`))[name]; };
    await load('Seller', 'modules/commerce/seller/models/seller.model.js');
    await load('Product', 'modules/commerce/admin/models/product.model.js');
    await load('Zone', 'modules/commerce/admin/models/zone.model.js');
    await load('User', 'core/users/user.model.js');
    await load('Order', 'modules/commerce/orders/models/order.model.js');
    await load('PincodeRule', 'modules/commerce/admin/models/pincodeRule.model.js');
    const person = async (extra) => { const _id = new mongoose.Types.ObjectId(); await db.collection('admins').insertOne({ _id, email: `${_id}@example.com`, role: 'ADMIN', isActive: true, ...extra }); return _id; };
    admin = tokenFor('ADMIN', await person({ adminType: 'super_admin' }), { adminType: 'super_admin' });
    officer = tokenFor('ADMIN', await person({ adminType: 'sub_admin', sessionEpoch: 0, permissions: { seller_management: ['view', 'create', 'edit', 'delete'] }, scope: { pincodes: ['560002'] } }), { adminType: 'sub_admin', sessionEpoch: 0 });
    ids.zone = (await M.Zone.create({ name: 'Zone', country: 'India', coordinates: ZONE, isActive: true, etaMinutes: 15 }))._id;
    for (const key of ['a', 'b']) {
        ids[key] = String((await M.Seller.create({
            channels: { quick: { status: 'approved' }, shop: { status: 'approved' } }, sellerName: `Store ${key}`, ownerName: 'O', ownerPhone: `944440002${key === 'a' ? 1 : 2}`,
            status: 'approved', isAcceptingOrders: true, zoneId: ids.zone, location: { ...POINT, latitude: AT.lat, longitude: AT.lng, city: 'Bengaluru', state: 'Karnataka', pincode: '560001', addressLine1: '1 Main Road' },
        }))._id);
        ids[`p${key}`] = String((await M.Product.create({ sellerId: ids[key], name: `Item ${key}`, price: 100, stock: { quick: 900, shop: 900 }, isAvailable: true, approvalStatus: 'approved' }))._id);
    }
    ids.user = (await M.User.create({ name: 'Buyer', phone: '9444400030', isActive: true }))._id;
    user = tokenFor('USER', ids.user);
    api = (method, path, body) => call(method, `/admin${path}`, { as: admin, body });
});
after(stopApp);

const address = (zipCode) => ({ label: 'Home', name: 'Buyer', street: '1 MG Road', city: 'Bengaluru', state: 'KA', zipCode, phone: '9444400030', location: POINT });
const line = (s) => ({ itemId: ids[`p${s}`], sellerId: ids[s], name: `Item ${s}`, price: 100, quantity: 1 });
const single = (pin, extra = {}) => call('POST', '/orders', { as: user, body: {
    sellerId: ids.a, items: [line('a')], fulfilmentMode: 'standard', paymentMethod: 'cash', pricing: { subtotal: 100, total: 100 }, address: address(pin), ...extra,
} });
const split = (pin, extra = {}) => call('POST', '/orders/checkout', { as: user, body: {
    items: [line('a'), line('b')], deliveryAddress: address(pin), fulfilmentMode: 'standard', paymentMethod: 'cash', ...extra,
} });
const options = async (q, as) => ok(await call('GET', `/catalog/service-options?${q}`, { as }), 'options');
const idOf = (d) => String((d.order || d)._id || (d.order || d).orderMongoId);

test('without rules nothing changes: every pincode is served, with cash', async () => {
    ok(await single('110001'), 'order', 201);
    ok(await split('110001', { fulfilmentMode: 'quick' }), 'checkout', 201);
    const o = await options(`pincode=110001&lat=${AT.lat}&lng=${AT.lng}`);
    assert.deepEqual([o.quick.available, o.quick.etaMinutes, o.shop.available, o.cod.available], [true, 15, true, true]);
    assert.ok(o.shop.fromDate <= o.shop.toDate && o.shop.toDate < o.shop.preference.to);
});

test('pincodes are added in bulk, ranges included, and changed without touching the rest', async () => {
    const added = ok(await api('POST', '/pincodes', { pincodes: '560001, 560002\n560010-560012', area: 'Bengaluru', cod: false }), 'add');
    assert.deepEqual(added, { added: 5, updated: 0 });
    assert.deepEqual(ok(await api('POST', '/pincodes', { pincodes: ['560001'], quick: false }), 'change'), { added: 0, updated: 1 });
    const rule = await M.PincodeRule.findOne({ pincode: '560001' }).lean();
    assert.deepEqual([rule.quick, rule.shop, rule.cod, rule.area], [false, true, false, 'Bengaluru']);
    for (const bad of ['', '5600', '056001', '560012-560010', '100000-999999', '1-2-3']) assert.equal((await api('POST', '/pincodes', { pincodes: bad })).status, 400, bad);
    assert.equal((await api('PATCH', '/pincodes/560001', { quick: 'yes' })).status, 400);
    assert.equal((await api('PATCH', '/pincodes/560099', { quick: true })).status, 404);
    const list = ok(await api('GET', '/pincodes?search=56000'), 'list');
    assert.deepEqual([list.total, list.pincodes[0].storesHere, list.unlistedPincodes], [2, 2, 'allowed']);
    assert.equal(ok(await api('GET', '/pincodes?off=quick'), 'off').total, 1);
});

test('an officer limited to some pincodes manages only those', async () => {
    const as = officer;
    assert.deepEqual(ok(await call('GET', '/admin/pincodes', { as }), 'list').pincodes.map((r) => r.pincode), ['560002']);
    ok(await call('PATCH', '/admin/pincodes/560002', { as, body: { area: 'Fort' } }), 'own');
    assert.equal((await call('PATCH', '/admin/pincodes/560001', { as, body: { quick: true } })).status, 403);
    assert.equal((await call('POST', '/admin/pincodes', { as, body: { pincodes: '560002, 560003' } })).status, 403);
    assert.equal((await call('DELETE', '/admin/pincodes/560001', { as })).status, 403);
});

test('a service switched off at a pincode is refused, hidden and left out of the choice', async () => {
    const quick = await single('560001', { fulfilmentMode: 'quick', paymentMethod: 'wallet' });
    assert.match(quick.body.message, /Quick delivery is not available at this pincode/);
    assert.match((await split('560001', { fulfilmentMode: 'quick', paymentMethod: 'wallet' })).body.message, /Quick delivery is not available/);
    const o = await options(`pincode=560001&lat=${AT.lat}&lng=${AT.lng}`);
    assert.deepEqual([o.quick.available, o.shop.available, o.cod.available], [false, true, false]);
    const stores = async (mode) => ok(await call('GET', `/catalog/stores?pincode=560001&fulfilmentMode=${mode}`), 'stores').sellers.length;
    assert.deepEqual([await stores('quick'), await stores('standard')], [0, 2]);
    await M.Seller.createIndexes();
    const near = async (mode) => ok(await call('GET', `/catalog/stores/nearby?lat=${AT.lat}&lng=${AT.lng}&pincode=560001&fulfilmentMode=${mode}`), 'nearby').stores.length;
    assert.deepEqual([await near('quick'), await near('standard')], [0, 2]);
});

test('cash can be stopped for a pincode and for a customer, on both ways to order', async () => {
    for (const place of [single, split]) assert.match((await place('560001')).body.message, /Cash on Delivery is not available at this pincode/);
    assert.match((await single('560001', { paymentMethod: 'razorpay_qr' })).body.message, /at this pincode/);
    assert.match(ok(await call('POST', '/orders/checkout/calculate', { as: user, body: { items: [line('a')], deliveryAddress: address('560001'), fulfilmentMode: 'standard' } }), 'quote').cod.message, /at this pincode/);

    const saved = ok(await api('PATCH', `/customers/${ids.user}/cod`, { codAllowed: false, reason: 'Refused 3 parcels' }), 'block');
    assert.deepEqual(saved, { codAllowed: false, codBlockedReason: 'Refused 3 parcels' });
    for (const place of [single, split]) {
        const { message } = (await place('110001')).body;
        assert.match(message, /not available for your account/);
        assert.doesNotMatch(message, /parcels/);
    }
    assert.equal((await options('pincode=110001', user)).cod.available, false);
    assert.equal((await options('pincode=110001')).cod.available, true, 'someone else');
    assert.equal(ok(await api('GET', '/customers'), 'customers').customers.find((c) => String(c._id) === String(ids.user)).codAllowed, false);
    assert.doesNotMatch(JSON.stringify((await call('GET', '/user/profile', { as: user })).body || {}), /Refused 3/);
    ok(await api('PATCH', `/customers/${ids.user}/cod`, { codAllowed: true }), 'allow');
    ok(await single('110001'), 'order', 201);
});

test('only the chosen stores deliver to a pincode', async () => {
    ok(await api('PATCH', '/pincodes/560002', { sellerIds: [ids.a], cod: true }), 'stores');
    ok(await single('560002'), 'store a', 201);
    assert.match((await split('560002')).body.message, /One of the stores in your cart does not deliver/);
    assert.match((await single('560002', { sellerId: ids.b, items: [line('b')] })).body.message, /This store does not deliver/);
    const listed = ok(await call('GET', '/catalog/products?pincode=560002&fulfilmentMode=standard'), 'products').products;
    assert.deepEqual([...new Set(listed.map((p) => String(p.sellerId?._id || p.sellerId)))], [ids.a]);
    const found = ok(await call('GET', '/catalog/search/products?q=item&pincode=560002&fulfilmentMode=standard'), 'search');
    assert.equal(found.total, 1);
    assert.equal((await api('PATCH', '/pincodes/560002', { sellerIds: [String(new mongoose.Types.ObjectId())] })).status, 400);
    ok(await api('PATCH', '/pincodes/560002', { sellerIds: [] }), 'all again');
    ok(await split('560002'), 'both', 201);
});

test('pincodes not on the list can be closed', async () => {
    ok(await api('PATCH', '/pincodes/settings', { unlistedPincodes: 'blocked' }), 'close');
    assert.match((await single('110001')).body.message, /not available at this pincode/);
    assert.match((await options('pincode=110001')).shop.reason, /not available/);
    ok(await single('560002'), 'listed', 201);
    ok(await api('PATCH', '/pincodes/settings', { unlistedPincodes: 'allowed' }), 'open');
    ok(await api('DELETE', '/pincodes/560012'), 'remove');
    assert.equal(await M.PincodeRule.countDocuments(), 4);
});

test('a zone keeps its pincodes, and answers for a customer without a map point', async () => {
    assert.equal((await options('pincode=560002')).quick.needsLocation, true);
    ok(await api('PATCH', `/zones/${ids.zone}`, { pincodes: ['560002', '560010'] }), 'zone');
    const { quick } = await options('pincode=560002');
    assert.deepEqual([quick.available, quick.etaMinutes], [true, 15]);
    assert.equal(ok(await api('GET', '/pincodes?search=560002'), 'list').pincodes[0].zones[0].name, 'Zone');
    ok(await api('PATCH', `/zones/${ids.zone}`, { etaMinutes: 20 }), 'eta only');
    assert.equal((await M.Zone.findById(ids.zone)).pincodes.length, 2);
    assert.equal((await api('PATCH', `/zones/${ids.zone}`, { pincodes: ['12'] })).status, 400);
});

test('a preferred day and time are kept on a Shop order; a bad one is refused', async () => {
    const day = (n) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + n * 864e5);
    const wish = { date: day(5), slot: 'evening' };
    const one = await M.Order.findById(idOf(ok(await single('110001', { deliveryPreference: wish }), 'one', 201))).lean();
    assert.deepEqual(one.deliveryPreference, wish);
    ok(await split('110001', { deliveryPreference: wish }), 'two', 201);
    assert.equal(await M.Order.countDocuments({ 'deliveryPreference.date': wish.date }), 3);
    for (const bad of [{ date: day(0) }, { date: day(40) }, { date: '2026-02-31' }, { slot: 'night' }]) {
        assert.equal((await single('110001', { deliveryPreference: bad })).status, 400, JSON.stringify(bad));
        assert.equal((await split('110001', { deliveryPreference: bad })).status, 400, JSON.stringify(bad));
    }
    ok(await single('110001', { deliveryPreference: { slot: 'any' } }), 'any', 201);
});

test('the rider needs the store\'s code at pickup, once the setting is on', async () => {
    const riderId = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection((await import('../src/modules/commerce/delivery/models/deliveryPartner.model.js')).DeliveryPartner.collection.name)
        .insertOne({ _id: riderId, name: 'Rider', phone: '9444400040', status: 'approved', isActive: true });
    const rider = tokenFor('DELIVERY_PARTNER', riderId);
    const make = async () => {
        const id = idOf(ok(await single('110001', { fulfilmentMode: 'quick' }), 'quick', 201));
        await M.Order.updateOne({ _id: id }, { $set: { orderStatus: 'ready_for_pickup', 'dispatch.deliveryPartnerId': riderId, 'dispatch.status': 'accepted' } });
        return id;
    };
    const store = async (id) => { const d = ok(await call('GET', `/seller/orders/${id}`, { as: tokenFor('SELLER', ids.a) }), 'store view'); return (d.order || d).pickupOtp; };
    const pick = (id, otp) => call('PATCH', `/delivery/orders/${id}/confirm-pickup`, { as: rider, body: { otp } });

    const free = await make();
    assert.deepEqual(await store(free), { required: false, code: null });
    const picked = await pick(free);
    ok(picked, 'off: no code needed');
    assert.doesNotMatch(JSON.stringify(picked.body), /"deliveryOtp"|"pickupOtp"/);

    ok(await api('PATCH', '/seller-settings/pickup-otp', { requirePickupOtp: true }), 'on');
    const id = await make();
    assert.equal(((d) => (d.order || d).pickupOtpRequired)(ok(await call('PATCH', `/delivery/orders/${id}/reached-pickup`, { as: rider }), 'reached')), true);
    assert.equal(ok(await call('GET', '/delivery/orders/current', { as: rider }), 'current').activeOrders.find((o) => String(o._id) === id).pickupOtpRequired, true);
    assert.equal((await pick(id)).body.data.code, 'PICKUP_OTP_REQUIRED');
    assert.equal((await pick(id, '1234')).body.data.code, 'PICKUP_OTP_NOT_READY');
    const { code } = await store(id);
    assert.match(code, /^\d{4}$/);
    assert.equal((await store(id)).code, code, 'the same code each time');
    const wrong = code === '1111' ? '2222' : '1111';
    for (let i = 0; i < 4; i += 1) assert.equal((await pick(id, wrong)).body.data.code, 'PICKUP_OTP_WRONG');
    assert.equal((await pick(id, wrong)).body.data.code, 'PICKUP_OTP_NOT_READY', 'the fifth ends the code');
    assert.equal((await pick(id, code)).status, 400);
    const next = (await store(id)).code;
    for (const as of [user, rider]) {
        const seen = JSON.stringify((await call('GET', `${as === user ? '' : '/delivery'}/orders/${id}`, { as })).body);
        assert.ok(!seen.includes('"pickupOtp"'), 'never shown to customer or rider');
    }
    ok(await pick(id, next), 'right code');
    assert.equal((await M.Order.findById(id)).orderStatus, 'picked_up');
    assert.deepEqual(await store(id), { required: true, code: null });
    ok(await api('PATCH', '/seller-settings/pickup-otp', { requirePickupOtp: false }), 'off');
});

test('labels of many orders come in one PDF, and what has none is named', async () => {
    const base = await (async () => { const { default: app } = await import('../src/app.js'); return new Promise((r) => { const s = app.listen(0, () => r(s)); }); })();
    raw = async (path, as, body) => {
        const res = await fetch(`http://127.0.0.1:${base.address().port}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${as}` }, body: JSON.stringify(body) });
        return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
    };
    try {
        const booked = [];
        for (let i = 0; i < 4; i += 1) {
            const id = idOf(ok(await single('110001'), 'order', 201));
            await M.Order.updateOne({ _id: id }, { $set: { shipment: { awb: `AWB00${i}`, provider: 'shiprocket', courierName: 'Delhivery', status: 'manifested', weightGrams: 500 } } });
            booked.push(id);
        }
        const plain = idOf(ok(await single('110001'), 'order', 201));
        const a = tokenFor('SELLER', ids.a);
        const pages = (b) => (b.toString('latin1').match(/\/Type \/Page\b(?!s)/g) || []).length;
        const roll = await raw('/seller/orders/labels/pdf', a, { orderIds: [...booked, plain] });
        assert.deepEqual([roll.status, roll.headers.get('x-label-count'), pages(roll.buffer)], [200, '4', 4]);
        assert.match(roll.headers.get('x-label-skipped'), /:NOT_BOOKED$/);
        const a4 = await raw('/admin/orders/labels/pdf', admin, { orderIds: booked, layout: 'a4' });
        assert.deepEqual([a4.status, pages(a4.buffer)], [200, 2]);
        assert.equal((await raw('/seller/orders/labels/pdf', tokenFor('SELLER', ids.b), { orderIds: booked })).status, 400, 'not their orders');
        assert.equal((await raw('/seller/orders/labels/pdf', a, { orderIds: [plain] })).status, 400);
        assert.equal((await raw('/seller/orders/labels/pdf', a, { orderIds: [] })).status, 400);

        const rowsOf = async (r) => { const b = new ExcelJS.Workbook(); await b.xlsx.load(r.buffer); return b.worksheets[0]; };
        const mine = await rowsOf(await raw('/seller/orders/export', a, { orderIds: [...booked, plain] }));
        assert.equal(mine.rowCount, 6);
        assert.ok(!mine.getRow(1).values.includes('Store'));
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
        const theirs = await rowsOf(await raw('/seller/orders/export', tokenFor('SELLER', ids.b), { from: today, to: today }));
        assert.equal(theirs.rowCount - 1, await M.Order.countDocuments({ sellerId: ids.b }));
        assert.ok((await rowsOf(await raw('/admin/orders/export', admin, { orderIds: booked }))).getRow(1).values.includes('Store'));
        assert.equal((await raw('/seller/orders/export', a, {})).status, 400);
    } finally {
        base.close();
    }
});
