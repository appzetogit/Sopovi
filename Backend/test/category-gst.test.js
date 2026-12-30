/**
 * GST by category: product's own rate, else category, else parent, else the fee
 * settings; a second rate for pieces above a price; past orders keep their rate.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call, ok } from './helpers/app.js';

const AT = { lat: 12.9716, lng: 77.5946 };
const POINT = { type: 'Point', coordinates: [AT.lng, AT.lat] };
const ids = {};
let admin; let user; let M; let n = 0;

before(async () => {
    const db = await startApp();
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const { Product } = await import('../src/modules/commerce/admin/models/product.model.js');
    const { FeeSettings } = await import('../src/modules/commerce/admin/models/feeSettings.model.js');
    const { User } = await import('../src/core/users/user.model.js');
    const { Order } = await import('../src/modules/commerce/orders/models/order.model.js');
    const { Category } = await import('../src/modules/commerce/admin/models/category.model.js');
    M = { Product, Order, Category };
    await FeeSettings.create({ deliveryFee: 0, platformFee: 0, gstRate: 18, isActive: true });
    const adminId = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({ _id: adminId, email: 'gst@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    admin = tokenFor('ADMIN', adminId, { adminType: 'super_admin' });
    ids.seller = (await Seller.create({
        channels: { quick: { status: 'approved' }, shop: { status: 'approved' } }, sellerName: 'GST Mart', ownerName: 'A', ownerPhone: '9444400011',
        status: 'approved', isAcceptingOrders: true, location: { ...POINT, latitude: AT.lat, longitude: AT.lng, city: 'Bengaluru', state: 'Karnataka' },
    }))._id;
    user = tokenFor('USER', (await User.create({ name: 'Buyer', phone: '9444400012', isActive: true }))._id);
    const make = async (body) => { const d = ok(await call('POST', '/admin/categories', { as: admin, body }), 'category', 201); return String((d.category || d)._id || (d.category || d).id); };
    ids.men = await make({ name: 'Men', gstRate: 5, gstAbovePrice: 2500, gstRateAbove: 18, commissionPercent: 10 });
    ids.shirts = await make({ name: 'Shirts', parentId: ids.men });
    ids.books = await make({ name: 'Books', gstRate: 0 });
    ids.free = await make({ name: 'No rate' });
});
after(stopApp);

const product = (price, cat, over = {}) => M.Product.create({
    sellerId: ids.seller, approvalStatus: 'approved', isAvailable: true, categoryId: ids[cat], categoryName: cat, name: `Item ${n += 1}`, price, ...over,
});
const line = (p, quantity = 1) => ({ itemId: String(p._id), name: p.name, price: 1, quantity });
const quote = async (items) => ok(await call('POST', '/orders/calculate', {
    as: user, body: { sellerId: String(ids.seller), items, fulfilmentMode: 'standard', deliveryAddress: { location: POINT } },
}), 'calculate').pricing;
const patch = (id, body) => call('PATCH', `/admin/categories/${id}`, { as: admin, body });
const saved = (id) => M.Category.findById(id).lean();

test('own rate, then category, then parent, then fee settings; 0% is a real rate', async () => {
    const taxOf = async (...a) => (await quote([line(await product(...a))])).tax;
    // Men has 10% commission, so 1000 is sold at 1100.
    assert.equal(await taxOf(1000, 'men'), 55);
    assert.equal(await taxOf(1000, 'shirts'), 55, 'from the parent');
    assert.equal(await taxOf(1000, 'books'), 0);
    assert.equal(await taxOf(1000, 'free'), 180, 'from fee settings');
    assert.equal(await taxOf(1000, 'shirts', { gstRate: 12 }), 132, 'own rate first');
    assert.equal(await taxOf(1000, 'men', { gstRate: 0 }), 0, 'own 0% first');
});

test('the price limit is for one piece, as the customer pays it', async () => {
    const at = async (price, qty = 1) => (await quote([line(await product(price, 'shirts', { commissionPercent: 0 }), qty)]));
    const { customerPriceOf } = await import('../src/modules/commerce/shared/commission.js');
    const cheap = 2272.72; // sold at 2499.99
    assert.ok(customerPriceOf(cheap, { type: 'percentage', value: 10 }) <= 2500);
    assert.equal((await at(cheap)).tax, 125);
    assert.equal((await at(cheap, 3)).tax, 375, 'three cheap pieces stay at 5%');
    assert.equal((await at(2400)).tax, 475, '2640 with commission is above: 18%');
});

test('a mixed cart taxes each line, and a past order keeps its rate', async () => {
    const items = [line(await product(1000, 'shirts')), line(await product(500, 'books')), line(await product(100, 'free'))];
    const pricing = await quote(items);
    assert.equal(pricing.tax, 55 + 0 + 18);
    const placed = ok(await call('POST', '/orders', {
        as: user,
        body: {
            sellerId: String(ids.seller), items, fulfilmentMode: 'standard', paymentMethod: 'cash', pricing,
            address: { label: 'Home', name: 'Buyer', street: '1 MG Road', city: 'Bengaluru', state: 'KA', zipCode: '560001', phone: '9444400012', location: POINT },
        },
    }), 'place', 201);
    const id = String((placed.order || placed)._id || (placed.order || placed).orderMongoId);
    const rates = async () => { const o = await M.Order.findById(id).lean(); return [o.items.map((i) => i.gstRate), o.pricing.tax]; };
    assert.deepEqual(await rates(), [[5, 0, null], 73]);
    ok(await patch(ids.men, { gstRate: 12, gstAbovePrice: null, gstRateAbove: null }), 'new rate');
    assert.equal((await quote(items)).tax, 132 + 18, 'new carts at once');
    assert.deepEqual(await rates(), [[5, 0, null], 73]);
    ok(await patch(ids.men, { gstRate: 5, gstAbovePrice: 2500, gstRateAbove: 18 }), 'back');
});

test('wrong values are refused; empty clears; other edits leave GST alone', async () => {
    for (const bad of [{ gstRate: 20 }, { gstRate: -1 }, { gstRateAbove: 20 }, { gstAbovePrice: 0 }, { gstRateAbove: null }, { gstRate: 'abc' }]) {
        assert.equal((await patch(ids.men, bad)).status, 400, JSON.stringify(bad));
    }
    ok(await patch(ids.men, { name: 'Men' }), 'rename');
    const { gstRate, gstAbovePrice, gstRateAbove } = await saved(ids.men);
    assert.deepEqual([gstRate, gstAbovePrice, gstRateAbove], [5, 2500, 18]);
    for (const empty of [null, '']) {
        ok(await patch(ids.books, { gstRate: 0 }), 'set');
        ok(await patch(ids.books, { gstRate: empty }), 'clear');
        assert.equal((await saved(ids.books)).gstRate, null);
    }
    ok(await patch(ids.books, { gstRate: 0 }), 'back');
    const list = ok(await call('GET', '/admin/categories?limit=100', { as: admin }), 'list').categories;
    assert.deepEqual([list.find((c) => c.name === 'Men').gstRateAbove, list.find((c) => c.name === 'Shirts').gstRate], [18, null]);
});

test('an empty commission is saved as inherit, not as 0%', async () => {
    for (const empty of [null, '']) {
        ok(await patch(ids.shirts, { commissionPercent: empty }), 'clear');
        assert.equal((await saved(ids.shirts)).commissionPercent, null);
    }
});
