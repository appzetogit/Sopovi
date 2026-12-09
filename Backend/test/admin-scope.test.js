import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call } from './helpers/app.js';
import { migrateAdminsToRoles } from '../src/core/admin/staff.service.js';
import { clearRoleCache } from '../src/core/admin/adminAccess.js';

// Phase 5: zone (hub) / pincode / category access.
// An Indore-only ops lead sees no Bhopal seller, order, product, rider or payout,
// and gets 403 opening one by id.

let db;
const oid = () => new mongoose.Types.ObjectId();
const ownerId = oid();
const tokens = {};
const ids = {};
const roleIds = {};
const PASSWORD = 'Str0ng!Pass-' + Date.now();

const square = (lat, lng, d = 0.2) => [
    { latitude: lat - d, longitude: lng - d },
    { latitude: lat - d, longitude: lng + d },
    { latitude: lat + d, longitude: lng + d },
    { latitude: lat + d, longitude: lng - d },
];
const CITY = {
    indore: { lat: 22.72, lng: 75.86, pin: '452001' },
    bhopal: { lat: 23.26, lng: 77.41, pin: '462001' },
};

const get = async (who, path) => {
    const res = await call('GET', path, { as: tokens[who] });
    return { status: res.status, text: JSON.stringify(res.body), body: res.body };
};
const sees = (res, id) => res.text.includes(String(id));

before(async () => {
    db = await startApp();
    await db.collection('admins').insertOne({
        _id: ownerId, name: 'The Owner', email: 'owner@example.com', password: 'x', role: 'ADMIN',
        adminType: 'super_admin', isActive: true, isDeleted: false,
    });
    await migrateAdminsToRoles();
    clearRoleCache();
    tokens.owner = tokenFor('ADMIN', ownerId, { adminType: 'super_admin', sessionEpoch: 0 });
    const roles = await call('GET', '/admin/roles', { as: tokens.owner });
    for (const r of roles.body.data.items) roleIds[r.slug] = r._id;

    const now = new Date();
    const catId = oid();
    ids.category = catId;
    await db.collection('categories').insertOne({ _id: catId, name: 'Groceries', slug: 'groceries-scope', type: 'category', status: 'active', createdAt: now });

    for (const city of ['indore', 'bhopal']) {
        const c = CITY[city];
        const zoneId = oid();
        ids[`${city}Zone`] = zoneId;
        await db.collection('zones').insertOne({
            _id: zoneId, name: `${city} zone`, zoneName: `${city} zone`, country: 'India', unit: 'km',
            coordinates: square(c.lat, c.lng), isActive: true, createdAt: now,
        });
        const sellerId = oid();
        ids[`${city}Seller`] = sellerId;
        await db.collection('sellers').insertOne({
            _id: sellerId, shopName: `${city} store`, name: `${city} owner`, email: `${city}@store.example`,
            phone: `9${city === 'indore' ? '1' : '2'}00000001`, zoneId, pincode: c.pin,
            location: { type: 'Point', coordinates: [c.lng, c.lat], pincode: c.pin },
            status: 'approved', accountStatus: 'active', isActive: true, createdAt: now, updatedAt: now,
        });
        const productId = oid();
        ids[`${city}Product`] = productId;
        await db.collection('products').insertOne({
            _id: productId, name: `${city} rice`, slug: `${city}-rice`, sellerId, categoryId: catId,
            price: 100, salePrice: 90, stock: 10, status: 'active', approvalStatus: 'approved', createdAt: now, updatedAt: now,
        });
        const orderId = oid();
        ids[`${city}Order`] = orderId;
        ids[`${city}OrderCode`] = `ORD-SCOPE-${city.toUpperCase()}`;
        await db.collection('orders').insertOne({
            _id: orderId, orderId: ids[`${city}OrderCode`], sellerId, zoneId, userId: oid(),
            items: [], orderStatus: 'delivered', status: 'delivered', workflowStatus: 'DELIVERED',
            pricing: { total: 100, subtotal: 100 }, payment: { method: 'cash', status: 'paid' },
            createdAt: now, updatedAt: now,
        });
        const riderId = oid();
        ids[`${city}Rider`] = riderId;
        // The Indore rider has no zone set: placed by last location.
        await db.collection('delivery_partners').insertOne({
            _id: riderId, name: `${city} rider`, phone: `8${city === 'indore' ? '1' : '2'}00000001`,
            zoneId: city === 'indore' ? null : zoneId,
            lastLocation: { type: 'Point', coordinates: [c.lng, c.lat] },
            status: 'approved', accountStatus: 'active', isActive: true, createdAt: now, updatedAt: now,
        });
        const wId = oid();
        ids[`${city}Withdrawal`] = wId;
        await db.collection('seller_withdrawals').insertOne({ _id: wId, sellerId, amount: 50, status: 'pending', createdAt: now, updatedAt: now });
        const rwId = oid();
        ids[`${city}RiderWithdrawal`] = rwId;
        await db.collection('delivery_withdrawals').insertOne({ _id: rwId, deliveryPartnerId: riderId, amount: 40, status: 'pending', createdAt: now, updatedAt: now });
        const retId = oid();
        ids[`${city}Return`] = retId;
        await db.collection('return_requests').insertOne({ _id: retId, orderId, sellerId, userId: oid(), status: 'requested', items: [], createdAt: now, updatedAt: now });
    }

    // The owner makes an Indore-only ops lead.
    const res = await call('POST', '/admin/sub-admins', {
        as: tokens.owner,
        body: {
            name: 'Indore Ops', email: 'indore.ops@example.com', password: PASSWORD, roleId: roleIds.ops_lead,
            scope: { zoneIds: [String(ids.indoreZone)] },
        },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    ids.indoreOps = res.body.data.subAdmin._id;
    assert.deepEqual(res.body.data.subAdmin.scope.zoneIds.map(String), [String(ids.indoreZone)]);
    tokens.indoreOps = tokenFor('ADMIN', ids.indoreOps, { adminType: 'sub_admin', sessionEpoch: 0 });
});

after(stopApp);

test('seller list: the Indore ops lead sees the Indore store only; the owner sees both', async () => {
    const mine = await get('indoreOps', '/admin/sellers?limit=100');
    assert.equal(mine.status, 200, mine.text);
    assert.ok(sees(mine, ids.indoreSeller), 'Indore store listed');
    assert.ok(!sees(mine, ids.bhopalSeller), 'no Bhopal store');
    const all = await get('owner', '/admin/sellers?limit=100');
    assert.ok(sees(all, ids.indoreSeller) && sees(all, ids.bhopalSeller));
});

test('orders, products, riders and payouts are cut the same way', async () => {
    for (const [path, inside, outside] of [
        ['/admin/orders?limit=100', 'indoreOrder', 'bhopalOrder'],
        ['/admin/products?limit=100', 'indoreProduct', 'bhopalProduct'],
        ['/admin/delivery/partners?limit=100', 'indoreRider', 'bhopalRider'],
        ['/admin/withdrawals?limit=100', 'indoreWithdrawal', 'bhopalWithdrawal'],
    ]) {
        const mine = await get('indoreOps', path);
        assert.equal(mine.status, 200, `${path}: ${mine.text}`);
        assert.ok(!sees(mine, ids[outside]), `${path} must not show Bhopal`);
        const all = await get('owner', path);
        assert.ok(sees(all, ids[outside]), `${path}: owner sees Bhopal`);
        if (sees(all, ids[inside])) assert.ok(sees(mine, ids[inside]), `${path} shows Indore`);
    }
});

test('opening a Bhopal record by id is 403; the Indore one opens', async () => {
    for (const path of [
        `/admin/sellers/${ids.bhopalSeller}`,
        `/admin/kyc/sellers/${ids.bhopalSeller}`,
        `/admin/orders/${ids.bhopalOrder}`,
        `/admin/orders/${ids.bhopalOrderCode}`,
        `/admin/delivery/${ids.bhopalRider}`,
        `/admin/returns/${ids.bhopalReturn}`,
    ]) {
        const res = await get('indoreOps', path);
        assert.equal(res.status, 403, `${path}: ${res.text}`);
        assert.match(res.body.message, /outside your zone/);
    }
    const own = await get('indoreOps', `/admin/sellers/${ids.indoreSeller}`);
    assert.equal(own.status, 200, own.text);
    assert.equal((await get('owner', `/admin/sellers/${ids.bhopalSeller}`)).status, 200);
});

test('actions on a Bhopal record are refused and change nothing', async () => {
    const res = await call('PATCH', `/admin/sellers/${ids.bhopalSeller}/status`, {
        as: tokens.indoreOps, body: { status: 'rejected', reason: 'test' },
    });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    const p = await call('PATCH', `/admin/products/${ids.bhopalProduct}`, { as: tokens.indoreOps, body: { name: 'hijacked' } });
    assert.equal(p.status, 403, JSON.stringify(p.body));
    const w = await call('PATCH', `/admin/withdrawals/${ids.bhopalWithdrawal}`, { as: tokens.indoreOps, body: { status: 'approved' } });
    assert.equal(w.status, 403, JSON.stringify(w.body));
    const seller = await db.collection('sellers').findOne({ _id: ids.bhopalSeller });
    assert.equal(seller.accountStatus, 'active');
    assert.equal((await db.collection('products').findOne({ _id: ids.bhopalProduct })).name, 'bhopal rice');
    // Bulk paths that skip the id guard are still held by the query filter.
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const { runWithAuditContext } = await import('../src/core/audit/auditContext.js').catch(() => ({}));
    if (runWithAuditContext) {
        const { setRequestScope } = await import('../src/core/scope/adminScope.js');
        const count = await runWithAuditContext({}, async () => {
            setRequestScope({ scope: { zoneIds: [String(ids.indoreZone)] } });
            return Seller.countDocuments({ _id: { $in: [ids.indoreSeller, ids.bhopalSeller] } });
        });
        assert.equal(count, 1);
    }
});

test('a pincode-only scope works too', async () => {
    const res = await call('PATCH', `/admin/sub-admins/${ids.indoreOps}`, {
        as: tokens.owner, body: { scope: { pincodes: [CITY.bhopal.pin] } },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const mine = await get('indoreOps', '/admin/sellers?limit=100');
    assert.ok(sees(mine, ids.bhopalSeller) && !sees(mine, ids.indoreSeller));
    const log = await db.collection('audit_logs').findOne({ action: 'staff.scope_change', 'target.id': String(ids.indoreOps) });
    assert.ok(log, 'scope change is in the activity log');
    // Back to Indore for the next test.
    await call('PATCH', `/admin/sub-admins/${ids.indoreOps}`, { as: tokens.owner, body: { scope: { zoneIds: [String(ids.indoreZone)] } } });
});

test('a limited officer can only give the scope they hold', async () => {
    const make = (scope, n) => call('POST', '/admin/sub-admins', {
        as: tokens.indoreOps,
        body: { name: `Exec ${n}`, email: `exec${n}@example.com`, password: PASSWORD, roleId: roleIds.onboarding_kyc_executive, ...(scope === undefined ? {} : { scope }) },
    });
    const bhopal = await make({ zoneIds: [String(ids.bhopalZone)] }, 1);
    assert.equal(bhopal.status, 403, JSON.stringify(bhopal.body));
    const unlimited = await make({ zoneIds: [] }, 2);
    assert.equal(unlimited.status, 403, 'cannot hand out "no limit"');
    const inherited = await make(undefined, 3);
    assert.equal(inherited.status, 201, JSON.stringify(inherited.body));
    assert.deepEqual(inherited.body.data.subAdmin.scope.zoneIds.map(String), [String(ids.indoreZone)]);
    const narrower = await make({ zoneIds: [String(ids.indoreZone)], pincodes: ['452001'] }, 4);
    assert.equal(narrower.status, 201, JSON.stringify(narrower.body));
});
