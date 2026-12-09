import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call, callText } from './helpers/app.js';
import { migrateAdminsToRoles } from '../src/core/admin/staff.service.js';
import { clearRoleCache } from '../src/core/admin/adminAccess.js';
import { AuditLog } from '../src/core/audit/auditLog.model.js';
import { sanitizeForAudit } from '../src/core/audit/audit.service.js';

// Phase 2: the activity log. Who did what, before/after, scoped viewing,
// and entries that nobody can change.

let db;
const ownerId = new mongoose.Types.ObjectId();
const tokens = {};
const ids = {};
const roleIds = {};
const PASSWORD = 'Str0ng!Pass-' + Date.now();

const newSeller = async (extra = {}) => {
    const _id = new mongoose.Types.ObjectId();
    await db.collection('sellers').insertOne({
        _id,
        sellerName: `Shop ${String(_id).slice(-5)}`,
        ownerName: 'Owner',
        phone: `9${String(Date.now()).slice(-9)}`,
        status: 'pending',
        isDeleted: false,
        ...extra,
    });
    return _id;
};

const logs = (who, query = '') => call('GET', `/admin/audit-logs${query}`, { as: tokens[who] });

before(async () => {
    db = await startApp();
    await db.collection('admins').insertOne({
        _id: ownerId, name: 'The Owner', email: 'owner@example.com', password: 'x', role: 'ADMIN',
        adminType: 'super_admin', isActive: true, isDeleted: false,
    });
    await migrateAdminsToRoles();
    clearRoleCache();
    tokens.owner = tokenFor('ADMIN', ownerId, { adminType: 'super_admin', sessionEpoch: 0 });
    ids.owner = String(ownerId);

    const roles = await call('GET', '/admin/roles', { as: tokens.owner });
    for (const r of roles.body.data.items) roleIds[r.slug] = r._id;

    const make = async (who, slug, reportsTo) => {
        const res = await call('POST', '/admin/sub-admins', {
            as: tokens.owner,
            body: { name: who, email: `${who}@example.com`, password: PASSWORD, roleId: roleIds[slug], reportsTo },
        });
        assert.equal(res.status, 201, `create ${who}: ${JSON.stringify(res.body)}`);
        ids[who] = res.body.data.subAdmin._id;
        tokens[who] = tokenFor('ADMIN', ids[who], { adminType: 'sub_admin', sessionEpoch: 0 });
    };
    await make('ops', 'ops_lead');
    await make('kyc', 'onboarding_kyc_executive', undefined);
    await make('teamkyc', 'onboarding_kyc_executive', null);
    await make('catalog', 'catalog_manager');
    // teamkyc reports to ops.
    await call('PATCH', `/admin/sub-admins/${ids.teamkyc}`, { as: tokens.owner, body: { reportsTo: ids.ops } });
    clearRoleCache();
});

after(stopApp);

test('creating a staff ID is logged with the actor and the role given', async () => {
    const entry = await AuditLog.findOne({ action: 'staff.create', 'target.id': String(ids.kyc) }).lean();
    assert.ok(entry, 'staff.create entry exists');
    assert.equal(String(entry.actor.id), ids.owner);
    assert.equal(entry.actor.name, 'The Owner');
    assert.equal(entry.outcome, 'success');
    assert.ok(!JSON.stringify(entry).includes(PASSWORD), 'password never stored');
});

test('rejecting a seller records before, after and the reason', async () => {
    const sellerId = await newSeller();
    const res = await call('PATCH', `/admin/sellers/${sellerId}/reject`, { as: tokens.ops, body: { reason: 'Blurry PAN card' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const entry = await AuditLog.findOne({ action: 'seller.reject', 'target.id': String(sellerId) }).lean();
    assert.ok(entry, 'seller.reject entry exists');
    assert.equal(String(entry.actor.id), String(ids.ops));
    assert.equal(entry.actor.roleSlug, 'ops_lead');
    assert.equal(entry.reason, 'Blurry PAN card');
    assert.equal(entry.before.status, 'pending');
    assert.equal(entry.after.status, 'rejected');
    assert.ok(entry.changes.includes('status'));
    assert.ok(entry.ip, 'ip recorded');
    assert.ok(entry.requestId, 'request id recorded');
});

test('deleting a seller is a soft delete and is logged', async () => {
    const sellerId = await newSeller({ status: 'approved' });
    const res = await call('DELETE', `/admin/sellers/${sellerId}`, { as: tokens.owner });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const raw = await db.collection('sellers').findOne({ _id: sellerId });
    assert.ok(raw, 'the record is kept');
    assert.equal(raw.isDeleted, true);
    assert.equal(String(raw.deletedBy), ids.owner);

    const detail = await call('GET', `/admin/sellers/${sellerId}`, { as: tokens.owner });
    assert.equal(detail.status, 404, 'deleted seller is hidden from the app');

    const entry = await AuditLog.findOne({ action: 'seller.delete', 'target.id': String(sellerId) }).lean();
    assert.ok(entry, 'seller.delete entry exists');
    assert.equal(entry.after.isDeleted, true);
});

test('a refused request is logged as denied', async () => {
    const res = await call('GET', '/admin/fee-settings', { as: tokens.kyc });
    assert.equal(res.status, 403);
    // Written once the response has finished, so allow it a moment.
    let entry = null;
    for (let i = 0; i < 20 && !entry; i += 1) {
        entry = await AuditLog.findOne({ action: 'permission.denied', 'actor.id': new mongoose.Types.ObjectId(String(ids.kyc)) }).lean();
        if (!entry) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(entry, 'denied entry exists');
    assert.equal(entry.outcome, 'denied');
    assert.equal(entry.statusCode, 403);
});

test('log entries cannot be changed or deleted, even directly', async () => {
    const entry = await AuditLog.findOne({}).sort({ createdAt: -1 });
    assert.ok(entry);
    await assert.rejects(AuditLog.updateOne({ _id: entry._id }, { $set: { reason: 'edited' } }), /cannot be changed/);
    await assert.rejects(AuditLog.findOneAndUpdate({ _id: entry._id }, { $set: { reason: 'edited' } }), /cannot be changed/);
    await assert.rejects(AuditLog.deleteOne({ _id: entry._id }), /cannot be changed/);
    await assert.rejects(AuditLog.deleteMany({}), /cannot be changed/);
    await assert.rejects(AuditLog.findByIdAndDelete(entry._id), /cannot be changed/);
    entry.reason = 'edited';
    await assert.rejects(entry.save(), /cannot be changed/);
    const still = await AuditLog.findById(entry._id).lean();
    assert.notEqual(still.reason, 'edited');
});

test('there is no API route that edits or deletes a log entry', async () => {
    const id = String((await AuditLog.findOne({}).lean())._id);
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
        const res = await call(method, `/admin/audit-logs/${id}`, { as: tokens.owner, body: method === 'DELETE' ? undefined : {} });
        assert.ok([403, 404].includes(res.status), `${method} returned ${res.status}`);
    }
    assert.ok(await AuditLog.findById(id).lean(), 'entry still there');
});

test('scopes: owner sees all, own sees own, team sees reports, module sees its sections', async () => {
    const at = (who, section, action = 'test.entry') => ({
        actor: { id: new mongoose.Types.ObjectId(String(ids[who])), type: 'admin', name: who },
        action, section, target: { type: 'test', id: who, label: `by ${who}` }, outcome: 'success', source: 'service',
    });
    await AuditLog.insertMany([
        at('kyc', 'seller_onboarding'),
        at('teamkyc', 'seller_onboarding'),
        at('ops', 'seller_activation'),
        at('owner', 'product_management'),
        at('owner', 'commission_fees'),
    ]);
    const labels = async (who) => {
        const res = await logs(who, '?action=test.entry&limit=100');
        assert.equal(res.status, 200, JSON.stringify(res.body));
        return res.body.data.items.map((e) => e.target.label).sort();
    };
    assert.deepEqual(await labels('owner'), ['by kyc', 'by ops', 'by owner', 'by owner', 'by teamkyc']);
    assert.deepEqual(await labels('kyc'), ['by kyc']);
    assert.deepEqual(await labels('ops'), ['by ops', 'by teamkyc']);
    // Catalog manager: product_management only, not commission or seller entries.
    assert.deepEqual(await labels('catalog'), ['by owner']);
    assert.equal((await logs('kyc', '?action=test.entry')).body.data.scope, 'own');
});

test('filters: person, action prefix, target and date', async () => {
    const byOps = await logs('owner', `?actorId=${ids.ops}&action=seller.`);
    assert.ok(byOps.body.data.items.length >= 1);
    assert.ok(byOps.body.data.items.every((e) => String(e.actor.id) === String(ids.ops) && e.action.startsWith('seller.')));
    const sellers = await logs('owner', '?targetType=seller');
    assert.ok(sellers.body.data.items.every((e) => e.target.type === 'seller'));
    const future = await logs('owner', '?from=2999-01-01');
    assert.equal(future.body.data.items.length, 0);
    const facets = await call('GET', '/admin/audit-logs/facets', { as: tokens.owner });
    assert.equal(facets.status, 200);
    assert.ok(facets.body.data.actions.includes('seller.reject'));
});

test('staff without audit_logs view cannot read the log', async () => {
    // Remove audit_logs from the catalog manager for this check.
    await call('PATCH', `/admin/sub-admins/${ids.catalog}`, {
        as: tokens.owner,
        body: { revokedPermissions: { audit_logs: ['view'] } },
    });
    clearRoleCache();
    assert.equal((await logs('catalog')).status, 403);
});

test('Excel export: owner can export, staff without export permission cannot', async () => {
    const ownerExport = await callText('GET', '/admin/audit-logs/export', { as: tokens.owner });
    assert.equal(ownerExport.status, 200);
    assert.ok(ownerExport.text.startsWith('PK'), 'xlsx is a zip file');
    const kycExport = await callText('GET', '/admin/audit-logs/export', { as: tokens.kyc });
    assert.equal(kycExport.status, 403);
});

test('sensitive values are stripped or masked before logging', () => {
    const clean = sanitizeForAudit({
        password: 'secret', otp: '1234', accessToken: 'abc', bankDetails: { accountNumber: '123456789012' }, panNumber: 'ABCDE1234F',
        name: 'Shop',
    });
    assert.equal(clean.password, undefined);
    assert.equal(clean.otp, undefined);
    assert.equal(clean.accessToken, undefined);
    assert.equal(clean.name, 'Shop');
    assert.ok(!JSON.stringify(clean).includes('123456789012'));
    assert.ok(!JSON.stringify(clean).includes('ABCDE1234F'));
});
