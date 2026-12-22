/**
 * Commission is added on top of the seller's price: a seller listing 500 at 10%
 * is owed 500, customers see and pay 550 (plus GST and fees in the cart), and
 * the platform keeps 50. An order keeps its own split; a return takes it back.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call, ok } from './helpers/app.js';

const AT = { lat: 12.9716, lng: 77.5946 };
const POINT = { type: 'Point', coordinates: [AT.lng, AT.lat] };
const ids = {};
let admin;
let user;
let seller;
let M;
let n = 0;

before(async () => {
    const db = await startApp();
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const { Product } = await import('../src/modules/commerce/admin/models/product.model.js');
    const { Category } = await import('../src/modules/commerce/admin/models/category.model.js');
    const { FeeSettings } = await import('../src/modules/commerce/admin/models/feeSettings.model.js');
    const { User } = await import('../src/core/users/user.model.js');
    const { Order } = await import('../src/modules/commerce/orders/models/order.model.js');
    const { OrderTransaction } = await import('../src/modules/commerce/orders/models/orderTransaction.model.js');
    const { ReturnRequest } = await import('../src/modules/commerce/orders/models/returnRequest.model.js');
    M = { Seller, Product, Category, Order, OrderTransaction };
    await Promise.all([Product.init(), Seller.init(), ReturnRequest.init()]);
    await FeeSettings.create({ deliveryFee: 0, platformFee: 120, quickDeliveryFee: 20, gstRate: 20, isActive: true });
    const cats = await Category.collection.insertMany([10, 15, 0, 100, null].map((commissionPercent, i) => ({
        name: `Cat ${i}`, commissionPercent, isActive: true, approvalStatus: 'approved', createdAt: new Date(),
    })));
    ids.cat = Object.values(cats.insertedIds);
    const s = await Seller.create({
        channels: { quick: { status: 'approved' }, shop: { status: 'approved' } }, sellerName: 'Markup Mart', ownerName: 'A', ownerPhone: '9444400001',
        status: 'approved', isAcceptingOrders: true, location: { ...POINT, latitude: AT.lat, longitude: AT.lng, city: 'Bengaluru', state: 'Karnataka' },
    });
    ids.seller = s._id;
    seller = tokenFor('SELLER', s._id, { tokenVersion: 0 });
    const u = await User.create({ name: 'Buyer', phone: '9444400002', isActive: true });
    user = tokenFor('USER', u._id);
    const adminId = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({ _id: adminId, email: 'markup@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    admin = tokenFor('ADMIN', adminId, { adminType: 'super_admin' });
});
after(stopApp);

const product = (price, cat, over = {}) => M.Product.create({
    sellerId: ids.seller, approvalStatus: 'approved', isAvailable: true, categoryId: ids.cat[cat], categoryName: `Cat ${cat}`, name: `Item ${n += 1}`, price, ...over,
});
const line = (p, quantity = 1, variantId) => ({ itemId: String(p._id), name: p.name, price: 1, quantity, ...(variantId ? { variantId: String(variantId) } : {}) });
const quote = async (items) => ok(await call('POST', '/orders/calculate', {
    as: user, body: { sellerId: String(ids.seller), items, fulfilmentMode: 'standard', deliveryAddress: { location: POINT } },
}), 'calculate');
async function place(items) {
    const { pricing } = await quote(items);
    const placed = ok(await call('POST', '/orders', {
        as: user,
        body: {
            sellerId: String(ids.seller), items, fulfilmentMode: 'standard', paymentMethod: 'cash', pricing,
            address: { label: 'Home', name: 'Buyer', street: '1 MG Road', city: 'Bengaluru', state: 'KA', zipCode: '560001', phone: '9444400002', location: POINT },
        },
    }), 'place', 201);
    const id = String((placed.order || placed)._id || (placed.order || placed).orderMongoId);
    return { id, placed, order: await M.Order.findById(id).lean(), tx: await M.OrderTransaction.findOne({ orderId: id }).lean() };
}
const deliver = (id) => M.Order.updateOne({ _id: id }, { $set: { orderStatus: 'delivered', 'payment.status': 'paid', 'deliveryState.deliveredAt': new Date() } });
const wallet = async () => ok(await call('GET', '/seller/finance', { as: seller }), 'finance').wallet;
const PRIVATE = /sellerPrice|sellerSubtotal|sellerCommission|commissionAmount|commissionPercent|sellerShare|platformProfit|platformNetProfit/;

for (const [price, cat, customer, commission] of [[500, 0, 550, 50], [1000, 0, 1100, 100], [2000, 1, 2300, 300], [500, 2, 500, 0], [500, 3, 1000, 500], [500, 4, 500, 0], [99.99, 0, 109.99, 10]]) {
    test(`Rs ${price} at category ${cat}: customer ${customer}, platform ${commission}, seller ${price}`, async () => {
        const p = await product(price, cat);
        const shown = ok(await call('GET', `/catalog/products/${p._id}`), 'product').product;
        assert.deepEqual([shown.price, shown.finalPrice], [customer, customer]);
        const { order, tx } = await place([line(p, 2)]);
        assert.equal(order.pricing.subtotal, Math.round(customer * 200) / 100);
        assert.equal(order.pricing.sellerCommission, commission * 2);
        assert.equal(order.pricing.sellerSubtotal, Math.round(price * 200) / 100);
        assert.deepEqual([order.items[0].price, order.items[0].sellerPrice, order.items[0].commissionAmount], [customer, price, commission]);
        assert.deepEqual([tx.amounts.sellerShare, tx.amounts.sellerCommission], [Math.round(price * 200) / 100, commission * 2]);
        assert.equal((await M.Product.findById(p._id).lean()).price, price, 'the product keeps the seller price');
    });
}

test('GST and the platform fee come on top in the cart: 550 + 110 + 120', async () => {
    const { pricing } = await quote([line(await product(500, 0))]);
    assert.deepEqual([pricing.subtotal, pricing.tax, pricing.platformFee, pricing.total], [550, 110, 120, 780]);
});

test('every customer list shows the same price, filters and sorts by it, and variants are marked too', async () => {
    const p = await product(500, 0, { name: 'Zebra Kurta', otherPrice: 540, variants: [{ name: 'M', price: 500, otherPrice: 540 }, { name: 'L', price: 600, otherPrice: 900 }] });
    const get = async (path) => ok(await call('GET', path, { as: user }), path);
    await call('POST', `/user/favorites/products/${p._id}`, { as: user });
    ok(await call('POST', '/user/saved-for-later', { as: user, body: { mode: 'shop', productId: String(p._id), variantId: String(p.variants[1]._id), qty: 1 } }), 'save', 201);
    const search = async (q) => (await get(`/catalog/search/products?fulfilmentMode=standard&q=zebra&${q}`)).products;
    const menu = await get(`/catalog/stores/${ids.seller}/products?fulfilmentMode=standard`);
    const lists = {
        products: (await get('/catalog/products?fulfilmentMode=standard')).products,
        search: await search(''),
        menu: (menu.menu?.sections || menu.sections).flatMap((s) => s.items),
        wishlist: (await get('/user/favorites')).products,
        detail: [(await get(`/catalog/products/${p._id}`)).product],
    };
    for (const [where, list] of Object.entries(lists)) {
        const item = list.find((x) => x.name === 'Zebra Kurta');
        assert.equal(item.finalPrice, 550, where);
        assert.equal(item.price, 550, where);
        assert.deepEqual(item.variants.map((v) => [v.price, v.finalPrice, v.otherPrice || 0]), [[550, 550, 0], [660, 660, 900]], where);
        assert.doesNotMatch(JSON.stringify(item), PRIVATE, where);
    }
    const saved = (await get('/user/saved-for-later?mode=shop')).items[0];
    assert.deepEqual([saved.price, saved.finalPrice, saved.otherPrice], [660, 660, 900]);
    assert.equal((await search('minPrice=550&maxPrice=550')).length, 1);
    assert.equal((await search('minPrice=600&maxPrice=659')).length, 0);
    assert.equal((await search('minPrice=660&maxPrice=660')).length, 1);
});

test('the database works out the same price as the code, paise and MRP included', async () => {
    const { customerPriceExpression, forCustomer, loadCommission } = await import('../src/modules/commerce/shared/commission.js');
    const made = [];
    for (let i = 0; i < 60; i += 1) made.push(await product(Math.round((i * 37.13 + 1.01) * 100) / 100, i % 5, i % 3 ? {} : { mrp: Math.round(i * 40 + 5) }));
    const commission = await loadCommission();
    const rows = await M.Product.aggregate([{ $match: { _id: { $in: made.map((p) => p._id) } } }, { $addFields: { db: customerPriceExpression('$price', '$mrp', commission) } }]);
    for (const row of rows) assert.equal(row.db, forCustomer(row, commission).price, `${row.price} mrp ${row.mrp}`);
});

test('customers never see the split; the seller and the admin do', async () => {
    const { id, placed } = await place([line(await product(500, 0))]);
    const list = ok(await call('GET', '/orders', { as: user }), 'my orders');
    const one = ok(await call('GET', `/orders/${id}`, { as: user }), 'my order');
    for (const body of [placed, list, one, await quote([line(await product(500, 0))])]) assert.doesNotMatch(JSON.stringify(body), PRIVATE);
    const mine = ok(await call('GET', `/seller/orders/${id}`, { as: seller }), 'seller order');
    const { finance } = mine.order || mine;
    assert.deepEqual([finance.itemTotal, finance.commission, finance.sellerSubtotal, finance.netPayout], [550, 50, 500, 500]);
});

test('a new rate changes what customers see at once, not the product or past orders', async () => {
    const p = await product(500, 0);
    const { id } = await place([line(p)]);
    ok(await call('PATCH', `/admin/categories/${ids.cat[0]}`, { as: admin, body: { commissionPercent: 20 } }), 'rate');
    try {
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(ok(await call('GET', `/catalog/products/${p._id}`), 'product').product.price, 600);
        assert.equal((await quote([line(p)])).pricing.subtotal, 600);
        assert.equal((await M.Product.findById(p._id).lean()).price, 500);
        const tx = await M.OrderTransaction.findOne({ orderId: id }).lean();
        assert.deepEqual([tx.amounts.sellerShare, tx.amounts.sellerCommission], [500, 50]);
        for (const bad of [-1, 101]) assert.equal((await call('PATCH', `/admin/categories/${ids.cat[0]}`, { as: admin, body: { commissionPercent: bad } })).status, 400);
    } finally {
        ok(await call('PATCH', `/admin/categories/${ids.cat[0]}`, { as: admin, body: { commissionPercent: 10 } }), 'rate back');
        await new Promise((r) => setTimeout(r, 50));
    }
});

test("a store's own rule comes first; a fixed sum is per unit", async () => {
    const p = await product(500, 0);
    const rule = ok(await call('POST', '/admin/seller-commissions', { as: admin, body: { sellerId: String(ids.seller), defaultCommission: { type: 'amount', value: 30 } } }), 'rule', 201).commission;
    await new Promise((r) => setTimeout(r, 50));
    try {
        const { tx } = await place([line(p, 2)]);
        assert.deepEqual([tx.pricing.subtotal, tx.amounts.sellerShare, tx.amounts.sellerCommission], [1060, 1000, 60]);
        const found = ok(await call('GET', `/catalog/search/products?fulfilmentMode=standard&minPrice=530&maxPrice=530`), 'search').products;
        assert.ok(found.some((x) => String(x._id) === String(p._id)));
    } finally {
        ok(await call('DELETE', `/admin/seller-commissions/${rule._id}`, { as: admin }), 'delete rule');
        await new Promise((r) => setTimeout(r, 50));
    }
});

test('nothing is charged above its MRP, and a seller is told before saving', async () => {
    const p = await product(500, 0, { mrp: 520 });
    const { tx } = await place([line(p)]);
    assert.deepEqual([tx.pricing.subtotal, tx.amounts.sellerShare, tx.amounts.sellerCommission], [520, 500, 20]);
    const edit = (body) => call('PATCH', `/seller/products/${p._id}`, { as: seller, body });
    const refused = await edit({ price: 510 });
    assert.equal(refused.status, 400);
    assert.match(refused.body.message, /customer price is ₹561, above the MRP of ₹520.*at most ₹472\.72/);
    assert.equal((await edit({ price: 472.72 })).status, 200);
    assert.equal((await edit({ description: 'Only words' })).status, 200);
    const preview = ok(await call('GET', `/seller/commission-preview?categoryId=${ids.cat[0]}&price=500`, { as: seller }), 'preview');
    assert.deepEqual([preview.value, preview.commission, preview.customerPrice, preview.youReceive], [10, 50, 550, 500]);
});

test('a refunded return takes the seller share and commission back once, line by line', async () => {
    const [a, b] = [await product(500, 0), await product(2000, 1)];
    const start = (await wallet()).totalEarnings;
    const { id, tx } = await place([line(a, 2), line(b)]);
    assert.deepEqual([tx.amounts.sellerShare, tx.amounts.sellerCommission], [3000, 400]);
    await deliver(id);
    assert.equal((await wallet()).totalEarnings - start, 3000);

    const giveBack = async (items) => {
        const r = ok(await call('POST', `/orders/${id}/returns`, { as: user, body: { items, reason: 'Damaged' } }), 'request', 201);
        const rid = (r.return || r)._id;
        ok(await call('POST', `/admin/returns/${rid}/approve`, { as: admin, body: {} }), 'approve');
        ok(await call('POST', `/admin/returns/${rid}/receive`, { as: admin, body: {} }), 'receive');
        return rid;
    };
    const rid = await giveBack([{ itemId: String(a._id), quantity: 1 }]);
    let now = await M.OrderTransaction.findOne({ orderId: id }).lean();
    assert.deepEqual([now.amounts.sellerShare, now.amounts.sellerCommission], [2500, 350]);
    assert.equal((await wallet()).totalEarnings - start, 2500);

    const { reverseReturnedShare } = await import('../src/modules/commerce/orders/services/orderTransaction.service.js');
    const ret = await mongoose.connection.db.collection('return_requests').findOne({ _id: new mongoose.Types.ObjectId(String(rid)) });
    if (ret) assert.equal(await reverseReturnedShare(await M.Order.findById(id).lean(), ret), null, 'once per return');

    await giveBack([{ itemId: String(a._id), quantity: 1 }, { itemId: String(b._id), quantity: 1 }]);
    now = await M.OrderTransaction.findOne({ orderId: id }).lean();
    assert.deepEqual([now.amounts.sellerShare, now.amounts.sellerCommission], [0, 0]);
    assert.equal((await wallet()).totalEarnings - start, 0);
});

test('a cancelled order earns the seller nothing', async () => {
    const start = (await wallet()).totalEarnings;
    const { id } = await place([line(await product(500, 0))]);
    await M.Order.updateOne({ _id: id }, { $set: { orderStatus: 'cancelled_by_user' } });
    assert.equal((await wallet()).totalEarnings, start);
});

test('orders from before keep commission taken out of the seller price, also in the report', async () => {
    const { createInitialTransaction } = await import('../src/modules/commerce/orders/services/orderTransaction.service.js');
    const report = async () => ok(await call('GET', '/admin/reports/commission', { as: admin }), 'report').totals;
    const start = await report();
    const base = (await M.Order.findOne({ sellerId: ids.seller }).lean());
    const old = await M.Order.create({
        ...base, _id: new mongoose.Types.ObjectId(), order_id: undefined, transactionId: undefined, orderStatus: 'delivered', createdAt: undefined,
        items: [{ itemId: 'OLD', name: 'Old', price: 500, quantity: 1, categoryId: ids.cat[0] }],
        pricing: { subtotal: 500, tax: 0, platformFee: 0, total: 500, sellerCommission: 0 },
    });
    const tx = await createInitialTransaction(old);
    assert.deepEqual([tx.amounts.sellerShare, tx.amounts.sellerCommission], [450, 50]);
    const end = await report();
    assert.deepEqual([end.grossItemValue - start.grossItemValue, Math.round((end.commission - start.commission) * 100) / 100, end.netPayable - start.netPayable], [500, 50, 450]);
});
