import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call } from './helpers/app.js';
import { migrateAdminsToRoles } from '../src/core/admin/staff.service.js';
import { clearRoleCache } from '../src/core/admin/adminAccess.js';

// Phase 1: roles and the permission matrix. Each built-in role is checked
// against its row of the role matrix over HTTP; "allowed" means the permission
// layer let the request through (any status but 401/403).

let db;
const ownerId = new mongoose.Types.ObjectId();
const legacyId = new mongoose.Types.ObjectId();
const tokens = {};
const ids = {};
const roleIds = {};
const fake = () => String(new mongoose.Types.ObjectId());
const PASSWORD = 'Str0ng!Pass-' + Date.now();

const allowed = (res) => res.status !== 401 && res.status !== 403;
const as = (who) => tokens[who];

before(async () => {
    db = await startApp();
    await db.collection('admins').insertMany([
        { _id: ownerId, email: 'owner@example.com', password: 'x', role: 'ADMIN', adminType: 'super_admin', isActive: true, isDeleted: false },
        // A sub-admin from before roles existed.
        {
            _id: legacyId, email: 'legacy@example.com', password: 'x', role: 'ADMIN', adminType: 'sub_admin',
            isActive: true, isDeleted: false, permissions: { seller_management: ['view', 'edit'] },
        },
    ]);
    await migrateAdminsToRoles();
    clearRoleCache();
    tokens.owner = tokenFor('ADMIN', ownerId, { adminType: 'super_admin', sessionEpoch: 0 });
    tokens.legacy = tokenFor('ADMIN', legacyId, { adminType: 'sub_admin', sessionEpoch: 0 });

    const roles = await call('GET', '/admin/roles', { as: as('owner') });
    assert.equal(roles.status, 200);
    for (const r of roles.body.data.items) roleIds[r.slug] = r._id;

    const staff = {
        ops: 'ops_lead',
        kyc: 'onboarding_kyc_executive',
        catalog: 'catalog_manager',
        support: 'support_finance_executive',
    };
    for (const [who, slug] of Object.entries(staff)) {
        const res = await call('POST', '/admin/sub-admins', {
            as: as('owner'),
            body: { name: who, email: `${who}@example.com`, password: PASSWORD, roleId: roleIds[slug] },
        });
        assert.equal(res.status, 201, `create ${who}: ${JSON.stringify(res.body)}`);
        ids[who] = res.body.data.subAdmin._id;
        tokens[who] = tokenFor('ADMIN', ids[who], { adminType: 'sub_admin', sessionEpoch: 0 });
    }
});

after(stopApp);

test('migration: owner gets the Owner role, legacy sub-admin keeps its access', async () => {
    const owner = await db.collection('admins').findOne({ _id: ownerId });
    assert.equal(String(owner.roleId), roleIds.owner);
    const legacy = await db.collection('admins').findOne({ _id: legacyId });
    assert.ok(legacy.roleId, 'legacy admin has a role');
    // seller_management:edit used to cover approving sellers.
    assert.ok(allowed(await call('PATCH', `/admin/sellers/${fake()}/approve`, { as: as('legacy'), body: {} })));
    assert.equal((await call('GET', '/admin/fee-settings', { as: as('legacy') })).status, 403);
});

test('all five built-in roles are seeded', () => {
    for (const slug of ['owner', 'ops_lead', 'onboarding_kyc_executive', 'catalog_manager', 'support_finance_executive']) {
        assert.ok(roleIds[slug], `missing role ${slug}`);
    }
});

// [label, request, { who: expectedAllowed }]
const MATRIX = [
    ['create staff ID', () => ['POST', '/admin/sub-admins', { name: 'x', email: `x${Date.now()}@example.com`, password: PASSWORD, roleId: roleIds.onboarding_kyc_executive }],
        { owner: true, ops: true, kyc: false, catalog: false, support: false }],
    ['create seller ID', () => ['POST', '/admin/sellers', {}],
        { owner: true, ops: true, kyc: true, catalog: false, support: false }],
    ['view seller applications', () => ['GET', '/admin/sellers/pending'],
        { owner: true, ops: true, kyc: true, catalog: false, support: false }],
    ['approve / activate seller', () => ['PATCH', `/admin/sellers/${fake()}/approve`, {}],
        { owner: true, ops: true, kyc: false, catalog: false, support: false }],
    ['approve product listing', () => ['PATCH', `/admin/products/${fake()}/approve`, {}],
        { owner: true, ops: true, kyc: false, catalog: true, support: false }],
    ['create category', () => ['POST', '/admin/categories', {}],
        { owner: true, ops: false, kyc: false, catalog: true, support: false }],
    ['issue refund', () => ['POST', `/admin/orders/${fake()}/refund`, {}],
        { owner: true, ops: false, kyc: false, catalog: false, support: true }],
    ['view payouts', () => ['GET', '/admin/withdrawals'],
        { owner: true, ops: true, kyc: false, catalog: false, support: true }],
    ['approve payout', () => ['PATCH', `/admin/withdrawals/${fake()}`, {}],
        { owner: true, ops: false, kyc: false, catalog: false, support: true }],
    ['support tickets', () => ['GET', '/admin/contact-messages'],
        { owner: true, ops: true, kyc: false, catalog: false, support: true }],
    ['commission settings (owner only)', () => ['GET', '/admin/seller-commissions'],
        { owner: true, ops: false, kyc: false, catalog: false, support: false }],
    ['fee settings (owner only)', () => ['PUT', '/admin/fee-settings', {}],
        { owner: true, ops: false, kyc: false, catalog: false, support: false }],
    ['global settings (owner only)', () => ['GET', '/admin/business-settings'],
        { owner: true, ops: false, kyc: false, catalog: false, support: false }],
    ['create role (owner only)', () => ['POST', '/admin/roles', { name: `R${Date.now()}`, level: 30, permissions: {} }],
        { owner: true, ops: false, kyc: false, catalog: false, support: false }],
];

for (const [label, build, expected] of MATRIX) {
    test(`matrix: ${label}`, async () => {
        for (const [who, want] of Object.entries(expected)) {
            const [method, path, body] = build();
            const res = await call(method, path, { as: as(who), body });
            assert.equal(allowed(res), want, `${who} ${method} ${path} → ${res.status} ${JSON.stringify(res.body?.message)}`);
        }
    });
}

test('delegation: ops lead cannot create a peer or someone above', async () => {
    const peer = await call('POST', '/admin/sub-admins', {
        as: as('ops'),
        body: { name: 'peer', email: `peer${Date.now()}@example.com`, password: PASSWORD, roleId: roleIds.ops_lead },
    });
    assert.equal(peer.status, 403);
    const owner = await call('POST', '/admin/sub-admins', {
        as: as('ops'),
        body: { name: 'boss', email: `boss${Date.now()}@example.com`, password: PASSWORD, roleId: roleIds.owner },
    });
    assert.equal(owner.status, 403);
});

test('delegation: ops lead cannot assign a role with permissions they lack', async () => {
    const strong = await call('POST', '/admin/roles', {
        as: as('owner'),
        body: { name: `Payout approver ${Date.now()}`, level: 30, permissions: { payouts: ['view', 'approve'] } },
    });
    assert.equal(strong.status, 201);
    const res = await call('POST', '/admin/sub-admins', {
        as: as('ops'),
        body: { name: 'pa', email: `pa${Date.now()}@example.com`, password: PASSWORD, roleId: strong.body.data.role._id },
    });
    assert.equal(res.status, 403);
});

test('delegation: extra permissions must be held by the grantor', async () => {
    const res = await call('POST', '/admin/sub-admins', {
        as: as('ops'),
        body: {
            name: 'kx', email: `kx${Date.now()}@example.com`, password: PASSWORD,
            roleId: roleIds.onboarding_kyc_executive, extraPermissions: { refunds: ['view', 'approve'] },
        },
    });
    assert.equal(res.status, 403);
});

test('owner-only sections cannot be put in a role', async () => {
    const res = await call('POST', '/admin/roles', {
        as: as('owner'),
        body: { name: `Bad ${Date.now()}`, level: 20, permissions: { commission_fees: ['view'] } },
    });
    assert.equal(res.status, 400);
});

test('staff list: ops lead sees only people below them and cannot manage peers', async () => {
    const res = await call('GET', '/admin/sub-admins', { as: as('ops') });
    assert.equal(res.status, 200);
    const emails = res.body.data.items.map((i) => i.email);
    assert.ok(emails.includes('kyc@example.com'));
    assert.ok(!emails.includes('owner@example.com'));
    const deactivateOwner = await call('PATCH', `/admin/sub-admins/${ownerId}/status`, { as: as('ops'), body: { isActive: false } });
    assert.equal(deactivateOwner.status, 403);
});

test('per-person override: owner removes payouts:approve from one support executive', async () => {
    const upd = await call('PATCH', `/admin/sub-admins/${ids.support}`, {
        as: as('owner'),
        body: { revokedPermissions: { payouts: ['approve'] } },
    });
    assert.equal(upd.status, 200);
    clearRoleCache();
    const res = await call('PATCH', `/admin/withdrawals/${fake()}`, { as: as('support'), body: {} });
    assert.equal(res.status, 403);
    const view = await call('GET', '/admin/withdrawals', { as: as('support') });
    assert.ok(allowed(view));
});

test('login response carries role and effective permissions', async () => {
    const res = await call('POST', '/auth/admin/login', { body: { email: 'kyc@example.com', password: PASSWORD } });
    assert.equal(res.status, 200);
    const user = res.body.data.user;
    assert.equal(user.isOwner, false);
    assert.equal(user.adminRole.slug, 'onboarding_kyc_executive');
    assert.deepEqual(user.effectivePermissions.kyc_verification, ['view', 'verify']);
    assert.deepEqual(user.effectivePermissions.seller_activation, []);
});
