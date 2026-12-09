import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call, ok } from './helpers/app.js';

// Deleted Accounts → Sellers: delete is a soft delete; the store shows under
// /admin/sellers/deleted, can be restored as it was, or removed for good (orders
// and money records kept). Open orders or money in the wallet block removal.

let db;
let owner;
const as = () => ({ as: owner });

const seller = async (name, phone, extra = {}) => {
    const _id = new mongoose.Types.ObjectId();
    await db.collection('sellers').insertOne({
        _id, sellerName: name, ownerName: `${name} owner`, ownerPhone: phone,
        sellerNameNormalized: name.toLowerCase(), ownerPhoneLast10: phone.slice(-10),
        status: 'approved', accountStatus: 'active', isDeleted: false, createdAt: new Date(), ...extra,
    });
    return _id;
};

before(async () => {
    db = await startApp();
    const id = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({ _id: id, email: 'del_owner@example.com', name: 'Owner', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    owner = tokenFor('ADMIN', id, { adminType: 'super_admin' });
});

after(() => stopApp());

test('delete hides the store, lists it under Deleted Sellers, and restore brings it back as it was', async () => {
    const id = await seller('Restore Me', '9000000001');
    const prod = (name, extra = {}) => ({
        name, sellerId: id, channels: { quick: true, shop: true }, stock: { quick: null, shop: null },
        availableIn: { quick: true, shop: true }, isAvailable: true, ...extra,
    });
    await db.collection('products').insertMany([
        prod('RM on sale'),
        prod('RM was off', { stockOffMode: 'manual', availableIn: { quick: false, shop: false }, isAvailable: false }),
    ]);

    ok(await call('DELETE', `/admin/sellers/${id}`, as()), 'soft delete');
    const doc = await db.collection('sellers').findOne({ _id: id });
    assert.equal(doc.isDeleted, true, 'record kept');
    assert.equal(doc.deletedSnapshot.status, 'approved');
    assert.equal((await db.collection('products').countDocuments({ sellerId: id, $or: [{ 'availableIn.quick': true }, { 'availableIn.shop': true }, { isAvailable: true }] })), 0, 'off sale');
    assert.equal((await call('GET', `/admin/sellers/${id}`, as())).status, 404, 'hidden from the normal list');

    const list = ok(await call('GET', '/admin/sellers/deleted?search=restore', as()), 'deleted list');
    assert.equal(list.total, 1);
    assert.equal(list.items[0].sellerName, 'Restore Me');
    assert.equal(list.items[0].deletedBy.name, 'Owner');

    const restored = ok(await call('PATCH', `/admin/sellers/${id}/restore`, as()), 'restore');
    assert.equal(restored.productsRestored, 1);
    const back = await db.collection('sellers').findOne({ _id: id });
    assert.equal(back.isDeleted, false);
    assert.equal(back.status, 'approved');
    assert.equal(back.ownerPhoneLast10, '9000000001');
    assert.equal(back.deletedSnapshot, undefined);
    const onSale = await db.collection('products').findOne({ name: 'RM on sale' });
    assert.deepEqual([onSale.availableIn, onSale.isAvailable], [{ quick: true, shop: true }, true]);
    const off = await db.collection('products').findOne({ name: 'RM was off' });
    assert.deepEqual([off.availableIn, off.isAvailable], [{ quick: false, shop: false }, false], 'stays as the seller left it');
    assert.equal((ok(await call('GET', '/admin/sellers/deleted?search=restore', as()), 'list')).total, 0);
});

test('restore is refused while another live store uses the same owner phone', async () => {
    const old = await seller('Old Shop', '9000000002');
    ok(await call('DELETE', `/admin/sellers/${old}`, as()), 'delete');
    await seller('New Shop', '9000000002');
    const res = await call('PATCH', `/admin/sellers/${old}/restore`, as());
    assert.equal(res.status, 400);
    assert.match(res.body.message, /New Shop/);
});

test('permanent delete only works on a deleted store, is blocked by open orders and wallet money, and keeps orders', async () => {
    const id = await seller('Gone Shop', '9000000003');
    await db.collection('products').insertOne({ name: 'GS product', sellerId: id });
    await db.collection('categories').insertOne({ name: 'GS private', sellerId: id });
    const done = new mongoose.Types.ObjectId();
    const open = new mongoose.Types.ObjectId();
    await db.collection('orders').insertMany([
        { _id: done, orderId: 'GS-DONE', sellerId: id, orderStatus: 'delivered', createdAt: new Date() },
        { _id: open, orderId: 'GS-OPEN', sellerId: id, orderStatus: 'preparing', createdAt: new Date() },
    ]);

    assert.equal((await call('DELETE', `/admin/sellers/${id}/permanent`, as())).status, 404, 'must be soft-deleted first');
    ok(await call('DELETE', `/admin/sellers/${id}`, as()), 'soft delete');

    let res = await call('DELETE', `/admin/sellers/${id}/permanent`, as());
    assert.equal(res.status, 400);
    assert.match(res.body.message, /1 order/);
    await db.collection('orders').updateOne({ _id: open }, { $set: { orderStatus: 'cancelled_by_admin' } });

    const { SellerWallet } = await import('../src/modules/commerce/seller/models/sellerWallet.model.js');
    await SellerWallet.create({ sellerId: id, balance: 120 });
    res = await call('DELETE', `/admin/sellers/${id}/permanent`, as());
    assert.equal(res.status, 400);
    assert.match(res.body.message, /wallet/);
    await SellerWallet.updateOne({ sellerId: id }, { $set: { balance: 0 } });

    const gone = ok(await call('DELETE', `/admin/sellers/${id}/permanent`, as()), 'permanent');
    assert.equal(gone.removed.products, 1);
    assert.equal(gone.removed.categories, 1);
    assert.equal(await db.collection('sellers').countDocuments({ _id: id }), 0);
    assert.equal(await db.collection('products').countDocuments({ sellerId: id }), 0);
    assert.equal(await SellerWallet.countDocuments({ sellerId: id }), 0);
    assert.equal(await db.collection('orders').countDocuments({ sellerId: id }), 2, 'orders kept');

    const log = await db.collection('audit_logs').findOne({ action: 'seller.delete_permanent', 'target.id': String(id) });
    assert.ok(log, 'activity log entry');
    assert.equal(log.before.sellerName, 'Gone Shop', 'full record kept in the log');
    assert.equal((await call('PATCH', `/admin/sellers/${id}/restore`, as())).status, 404);
});

test('the deleted list, restore and permanent delete need seller_management delete', async () => {
    const { resolveAccessFromRequest } = await import('../src/modules/commerce/admin/routes/adminRouteSections.js');
    const id = '0123456789abcdef01234567';
    assert.deepEqual(resolveAccessFromRequest('/sellers/deleted', 'GET'), { section: 'seller_management', action: 'delete' });
    assert.deepEqual(resolveAccessFromRequest(`/sellers/${id}/restore`, 'PATCH'), { section: 'seller_management', action: 'delete' });
    assert.deepEqual(resolveAccessFromRequest(`/sellers/${id}/permanent`, 'DELETE'), { section: 'seller_management', action: 'delete' });
    assert.equal((await call('GET', '/admin/sellers/deleted')).status, 401);
});
