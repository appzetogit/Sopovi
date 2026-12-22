/** Seller analytics sales, payout dates, photo limits, stock errors, order search and the low-stock link. */
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Photos these tests upload must not land in the developer's own uploads folder.
process.env.UPLOAD_STORAGE_ROOT = path.join(os.tmpdir(), `sopovi-test-uploads-${process.pid}`);

const { startApp, stopApp, tokenFor, call, callForm, ok } = await import('./helpers/app.js');

let db;
let as;
let admin;
let sellerId;
const id = () => new mongoose.Types.ObjectId();
before(async () => {
    db = await startApp();
    const adminId = id();
    await db.collection('admins').insertOne({ _id: adminId, email: 'fix_admin@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    admin = tokenFor('ADMIN', adminId, { adminType: 'super_admin' });
    sellerId = id();
    await db.collection('sellers').insertOne({ _id: sellerId, sellerName: 'Fix Store', status: 'approved', isActive: true, channels: { quick: { status: 'approved' }, shop: { status: 'approved' } } });
    as = tokenFor('SELLER', sellerId);
});
after(async () => {
    await fs.rm(process.env.UPLOAD_STORAGE_ROOT, { recursive: true, force: true });
    await stopApp();
});

let n = 0;
/** A delivered order that earned `share`, delivered `day` December. */
async function order({ share, day, customerName = 'Asha', userId = id(), seller = sellerId }) {
    n += 1;
    const _id = id();
    const tx = id();
    const pricing = { subtotal: 500, tax: 25, deliveryFee: 40, platformFee: 5, total: 570 };
    await db.collection('orders').insertOne({
        _id, order_id: `ORD-F${n}`, orderId: `ORD-F${n}`, sellerId: seller, userId, customerName, transactionId: tx, orderStatus: 'delivered', fulfilmentMode: 'standard',
        createdAt: new Date(), statusHistory: [{ to: 'delivered', at: new Date(`2026-12-${day}T10:00:00Z`) }],
        items: [{ itemId: 'a', name: 'Kurti', price: 250, quantity: 2 }], pricing, payment: { method: 'cash', status: 'paid' },
    });
    await db.collection(mongoose.model('OrderTransaction').collection.name).insertOne({ _id: tx, orderId: _id, sellerId: seller, pricing, amounts: { sellerShare: share }, settlement: { isSellerSettled: false } });
    return tx;
}
const settlement = async (tx) => (await mongoose.model('OrderTransaction').findById(tx).lean()).settlement;

test('orders become settled as withdrawals are paid, oldest delivery first', async () => {
    const late = await order({ share: 300, day: '12' });
    const early = await order({ share: 200, day: '10' });
    let wallet = ok(await call('GET', '/seller/finance', { as }), 'finance').wallet;
    assert.equal(wallet.payoutDate, null);
    assert.equal(wallet.lastPayout, null);

    const w = ok(await call('POST', '/seller/withdraw', { as, body: { amount: 250 } }), 'withdraw', 201);
    assert.equal((await settlement(early)).isSellerSettled, false, 'asking is not being paid');
    ok(await call('PATCH', `/admin/withdrawals/${w._id}`, { as: admin, body: { status: 'approved', transactionId: 'UTR1' } }), 'approve');
    assert.equal((await settlement(early)).isSellerSettled, true);
    assert.ok((await settlement(early)).sellerSettledAt);
    assert.equal((await settlement(late)).isSellerSettled, false, '50 of 300 paid');

    wallet = ok(await call('GET', '/seller/finance', { as }), 'finance').wallet;
    assert.ok(wallet.payoutDate);
    assert.deepEqual([wallet.lastPayout.amount, wallet.lastPayout.transactionId], [250, 'UTR1']);
    assert.deepEqual(wallet.orders.map((o) => [o.orderId, o.isSettled]).sort(), [['ORD-F1', false], ['ORD-F2', true]]);

    const w2 = ok(await call('POST', '/seller/withdraw', { as, body: { amount: 250 } }), 'withdraw 2', 201);
    ok(await call('PATCH', `/admin/withdrawals/${w2._id}`, { as: admin, body: { status: 'approved' } }), 'approve 2');
    assert.equal((await settlement(late)).isSellerSettled, true);

    ok(await call('PATCH', `/admin/withdrawals/${w2._id}`, { as: admin, body: { status: 'rejected' } }), 'undo');
    assert.equal((await settlement(late)).isSellerSettled, false);
    assert.equal((await settlement(late)).sellerSettledAt, undefined);
    assert.equal((await settlement(early)).isSellerSettled, true);
});

test('analytics sales are item value and match the product list', async () => {
    const a = ok(await call('GET', '/seller/analytics', { as }), 'analytics');
    assert.equal(a.totalOrders, 2);
    assert.equal(a.totalSales, 1000);
    assert.equal(a.averageOrderValue, 500);
    assert.equal(a.totalCustomerPaid, 1140);
    assert.equal(a.topProducts.reduce((s, p) => s + p.sales, 0), a.totalSales);
    assert.equal(a.daily.reduce((s, d) => s + d.sales, 0), a.totalSales);
});

test('order search finds the number, the address name and the account name', async () => {
    const userId = id();
    await db.collection('users').insertOne({ _id: userId, name: 'Meera Joshi', phone: '9000000001' });
    await order({ share: 1, day: '13', customerName: 'Ravi Kumar', userId });
    const other = id();
    await order({ share: 1, day: '13', customerName: 'Ravi Kumar', userId, seller: other });
    const count = async (q) => ok(await call('GET', `/seller/orders?search=${encodeURIComponent(q)}`, { as }), q);
    for (const q of ['ravi', 'Meera', 'ORD-F3']) {
        const d = await count(q);
        const list = d.orders || d.docs || d.data || d.items;
        assert.equal(list.length, 1, `${q} ${JSON.stringify(Object.keys(d))}`);
    }
    const none = await count('nobody (');
    assert.equal((none.orders || none.docs || none.data || none.items).length, 0);
});

test('failed stock rows say which channel', async () => {
    const itemId = String(id());
    const d = ok(await call('PATCH', '/seller/products/stock', { as, body: [
        { itemId, channel: 'quick', qty: 4 }, { itemId, channel: 'shop', qty: 4 }, { itemId: 'bad', channel: 'Shop', qty: 1 }, { itemId, qty: 1 },
    ] }), 'stock');
    assert.deepEqual(d.failed.map((f) => f.channel), ['quick', 'shop', 'shop', null]);
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const photos = (count) => {
    const form = new FormData();
    for (let i = 0; i < count; i += 1) form.append('files', new Blob([PNG], { type: 'image/png' }), `${i}.png`);
    return form;
};

test('gallery and banners take 10 photos in one go, and 11 says why not', async () => {
    for (const route of ['/seller/media/gallery', '/seller/banners']) {
        const over = await callForm('POST', route, { as, form: photos(11) });
        assert.equal(over.status, 400);
        assert.match(over.body.message, /Too many files/);
        const res = await callForm('POST', route, { as, form: photos(10) });
        assert.ok(res.status === 200 || res.status === 201, `${route}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    const s = await db.collection('sellers').findOne({ _id: sellerId });
    assert.equal(s.galleryImages.length, 10);
    assert.equal(s.coverImages.length, 10);
});

test('registration is not refused for sending more than 5 photos', async () => {
    const form = new FormData();
    for (const f of ['profileImage', 'panImage', 'aadhaarFrontImage', 'aadhaarBackImage', 'gstImage', 'fssaiImage', 'coverImage']) form.append(f, new Blob([PNG], { type: 'image/png' }), `${f}.png`);
    const res = await callForm('POST', '/seller/register', { form });
    assert.doesNotMatch(String(res.body?.message), /files|upload/i);
});

test('the low-stock alert opens the stock screen', async () => {
    const { Product } = await import('../src/modules/commerce/admin/models/product.model.js');
    const pushes = [];
    const url = new URL('../src/core/notifications/firebase.service.js', import.meta.url).href;
    const m = mock.module(url, { namedExports: { ...(await import(url)), notifyOwnerSafely: async (to, payload) => pushes.push({ to, payload }) } });
    const p = await Product.create({ sellerId, name: 'Tea', price: 10, stock: { quick: 1, shop: null }, lowStockThreshold: { quick: 2, shop: null } });
    const { notifyLowStock } = await import('../src/modules/commerce/orders/services/inventory.service.js');
    assert.equal(await notifyLowStock(p._id, null, 'quick'), true);
    m.restore();
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].payload.data.link, '/stock');
    assert.equal(pushes[0].payload.data.type, 'low_stock');
});
