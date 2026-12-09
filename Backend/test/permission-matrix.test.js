import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import mongoose from 'mongoose';

// Phase 8: the full role × action matrix, over HTTP.
//
// Every admin route in the routes snapshot is mapped to the permission it
// needs (section + action, via adminRouteSections). Each built-in role is then
// expected to be let through exactly when its row of the matrix grants that
// permission, and refused (403) otherwise. "Let through" means any status but
// 401/403: the handler may still answer 400/404 for the fake ids used here.
//
// This test reads the roles from constants/permissions.js, so changing a role
// there changes what is expected here. A new admin route is covered as soon as
// it is in the routes snapshot.

process.env.RATE_LIMIT_ENABLED = 'false';
const { startApp, stopApp, tokenFor, call } = await import('./helpers/app.js');
const { migrateAdminsToRoles } = await import('../src/core/admin/staff.service.js');
const { clearRoleCache } = await import('../src/core/admin/adminAccess.js');
const { resolveAccessFromRequest, ANY_ADMIN, SUPER_ADMIN_ONLY } = await import('../src/modules/commerce/admin/routes/adminRouteSections.js');
const { BUILT_IN_ROLES, OWNER_ONLY_SECTIONS } = await import('../src/constants/permissions.js');

const STAFF = ['ops_lead', 'onboarding_kyc_executive', 'catalog_manager', 'support_finance_executive'];
const PASSWORD = 'Str0ng!Pass-' + Date.now();
const fakeId = '6b0000000000000000000001';
const tokens = {};
const roleIds = {};

// Routes whose handler makes its own, finer decision after the route-level
// check. The route lets the person in; the service then refuses some of them.
// Each is covered by its own test file (named here).
const SERVICE_DECIDES = new Map([
    // Who may manage whom (delegation): admin-roles.test.js
    ['POST /sub-admins', 'delegation'],
    ['POST /staff', 'delegation'],
    // Opening an ID's KYC needs view on its list; verify/approve are checked per change: account-status.test.js
    ['PATCH /kyc/:type/:id/documents/:doc', 'kyc'],
    ['POST /kyc/:type/:id/status', 'kyc'],
    ['GET /kyc/:type/:id', 'kyc'],
    // Owner-only parts of login security: admin-security.test.js
    ['PUT /security/settings', 'owner-only in service'],
    ['GET /security/alerts', 'owner-only in service'],
    ['POST /sub-admins/:id/reset-2fa', 'owner-only in service'],
    // Reseller rules are the owner's: reseller-journey.test.js
    ['PUT /resellers/settings', 'owner-only in service'],
    ['POST /resellers/commissions/settle', 'checked in controller'],
    // Roles are the owner's to create or change: admin-roles.test.js
    ['POST /roles', 'owner-only in service'],
    ['PATCH /roles/:id', 'owner-only in service'],
    ['POST /roles/:id/copy', 'owner-only in service'],
    ['DELETE /roles/:id', 'owner-only in service'],
    // 2FA can't be turned off where it is compulsory: admin-security.test.js
    ['POST /security/2fa/disable', '2FA compulsory'],
]);

// Shared lookups (lists used by pickers and reports): any one of these grants opens them.
const VIEW = (...sections) => sections.map((section) => ({ section, action: 'view' }));
const SELLER_LOOKUP = VIEW('seller_management', 'point_of_sale', 'report_management', 'banner_management');
const ANY_OF = new Map([
    ['GET /customers', VIEW('customer_management', 'report_management')],
    ['GET /orders', VIEW('order_management', 'report_management')],
    ['GET /orders/user-carts', VIEW('order_management', 'report_management')],
    ['GET /sellers', SELLER_LOOKUP],
    ['GET /sellers/:id', SELLER_LOOKUP],
    ['GET /sellers/:id/analytics', SELLER_LOOKUP],
]);

const ROUTES = fs.readFileSync(new URL('./fixtures/routes.txt', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^(GET|POST|PUT|PATCH|DELETE) \/api\/v1\/admin\//.test(l))
    .map((l) => {
        const [method, full] = l.split(' ');
        const pattern = full.replace('/api/v1/admin', '');
        const path = pattern.replace(/:type\b/, 'sellers').replace(/:doc\b/, 'pan').replace(/:[A-Za-z]+/g, fakeId);
        return { method, pattern, path, key: `${method} ${pattern}` };
    });

const grants = Object.fromEntries(BUILT_IN_ROLES.map((r) => [r.slug, r.permissions]));
const expectAllowed = (slug, { section, action }, key) => {
    if (slug === 'owner') return true;
    if (ANY_OF.has(key)) return ANY_OF.get(key).some((n) => (grants[slug]?.[n.section] || []).includes(n.action));
    if (section === ANY_ADMIN) return true;
    if (section === SUPER_ADMIN_ONLY || OWNER_ONLY_SECTIONS.includes(section)) return false;
    return (grants[slug]?.[section] || []).includes(action);
};
const passed = (res) => res.status !== 401 && res.status !== 403;

before(async () => {
    const db = await startApp();
    const ownerId = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({
        _id: ownerId, name: 'Owner', email: 'owner@example.com', password: 'x', role: 'ADMIN',
        adminType: 'super_admin', isActive: true, isDeleted: false,
    });
    await migrateAdminsToRoles();
    clearRoleCache();
    tokens.owner = tokenFor('ADMIN', ownerId, { adminType: 'super_admin', sessionEpoch: 0 });
    const roles = await call('GET', '/admin/roles', { as: tokens.owner });
    for (const r of roles.body.data.items) roleIds[r.slug] = r._id;
    for (const slug of STAFF) {
        const res = await call('POST', '/admin/sub-admins', {
            as: tokens.owner, body: { name: slug, email: `${slug}@example.com`, password: PASSWORD, roleId: roleIds[slug] },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        tokens[slug] = tokenFor('ADMIN', res.body.data.subAdmin._id, { adminType: 'sub_admin', sessionEpoch: 0 });
    }
});
after(stopApp);

test('the matrix covers every admin route', () => {
    assert.ok(ROUTES.length > 250, `only ${ROUTES.length} admin routes found`);
    // Every route resolves to a known section (or ANY_ADMIN / owner-only).
    for (const r of ROUTES) {
        const need = resolveAccessFromRequest(r.path, r.method);
        assert.ok(need.section, r.key);
    }
});

test('no one can be granted the owner-only sections', async () => {
    const res = await call('POST', '/admin/roles', {
        as: tokens.owner, body: { name: `Sneaky ${Date.now()}`, level: 40, permissions: { commission_fees: ['view'] } },
    });
    assert.equal(res.status, 400, JSON.stringify(res.body));
});

for (const slug of STAFF) {
    test(`matrix row: ${slug}`, async () => {
        const wrong = [];
        for (const r of ROUTES) {
            if (SERVICE_DECIDES.has(r.key)) continue;
            const need = resolveAccessFromRequest(r.path, r.method);
            const want = expectAllowed(slug, need, r.key);
            const res = await call(r.method, `/admin${r.path}`, { as: tokens[slug], body: r.method === 'GET' || r.method === 'DELETE' ? undefined : {} });
            if (passed(res) !== want) {
                wrong.push(`${r.key} [${need.section}:${need.action}] expected ${want ? 'allowed' : 'denied'}, got ${res.status} ${res.body?.message || ''}`);
            }
        }
        assert.deepEqual(wrong, [], `${slug}:\n${wrong.join('\n')}`);
    });
}

test('matrix row: owner passes every route (read-only routes)', async () => {
    // Writes as the owner would really change settings, so only reads here;
    // owner writes are covered by the feature tests.
    const wrong = [];
    for (const r of ROUTES.filter((x) => x.method === 'GET')) {
        const res = await call('GET', `/admin${r.path}`, { as: tokens.owner });
        if (!passed(res)) wrong.push(`${r.key} → ${res.status} ${res.body?.message || ''}`);
    }
    assert.deepEqual(wrong, []);
});

test('no token, or a customer token, is refused on every admin route', async () => {
    const customer = tokenFor('USER', new mongoose.Types.ObjectId());
    const wrong = [];
    for (const r of ROUTES) {
        for (const as of [undefined, customer]) {
            const res = await call(r.method, `/admin${r.path}`, { as, body: r.method === 'GET' || r.method === 'DELETE' ? undefined : {} });
            if (passed(res)) wrong.push(`${r.key} (${as ? 'customer' : 'no token'}) → ${res.status}`);
        }
    }
    assert.deepEqual(wrong, []);
});
