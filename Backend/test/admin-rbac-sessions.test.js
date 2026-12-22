import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call } from './helpers/app.js';
import {
    resolveSectionFromRequest,
    ANY_ADMIN,
    SUPER_ADMIN_ONLY,
} from '../src/modules/commerce/admin/routes/adminRouteSections.js';
import { isAdminSessionLive } from '../src/core/admin/adminSession.js';

// Phase 0 hardening: admin routes deny by default, admin sessions are checked
// on every request and can be revoked.

let db;
const superId = new mongoose.Types.ObjectId();
const subId = new mongoose.Types.ObjectId();

const insertAdmin = (_id, extra = {}) =>
    db.collection('admins').insertOne({
        _id,
        email: `${_id}@example.com`,
        password: 'x',
        role: 'ADMIN',
        adminType: 'sub_admin',
        isActive: true,
        isDeleted: false,
        sessionEpoch: 0,
        permissions: {},
        ...extra,
    });

before(async () => {
    db = await startApp();
    await insertAdmin(superId, { adminType: 'super_admin' });
    await insertAdmin(subId, { permissions: { seller_management: ['view'] } });
});

after(stopApp);

test('route map: unknown admin paths fall back to super-admin only', () => {
    assert.equal(resolveSectionFromRequest('/something-new', 'GET'), SUPER_ADMIN_ONLY);
    assert.equal(resolveSectionFromRequest('/seller-commissions', 'POST'), 'commission_fees');
    assert.equal(resolveSectionFromRequest('/fee-settings', 'PUT'), 'commission_fees');
    assert.equal(resolveSectionFromRequest('/referral-settings', 'PUT'), 'referral_rewards');
    assert.equal(resolveSectionFromRequest('/cashback-settings', 'GET'), 'referral_rewards');
    assert.equal(resolveSectionFromRequest('/contact-messages', 'GET'), 'support_management');
    assert.equal(resolveSectionFromRequest('/safety-emergency-reports/x', 'DELETE'), 'support_management');
    assert.equal(resolveSectionFromRequest('/seller-app-banners', 'POST'), 'banner_management');
    assert.equal(resolveSectionFromRequest('/driver-registration-fields', 'POST'), 'delivery_management');
    assert.equal(resolveSectionFromRequest('/analytics/daily-metrics', 'GET'), 'dashboard');
    assert.equal(resolveSectionFromRequest('/global-search', 'GET'), ANY_ADMIN);
    assert.equal(resolveSectionFromRequest('/shipping-settings', 'GET'), SUPER_ADMIN_ONLY);
    assert.equal(resolveSectionFromRequest('/shipping-settings', 'PUT'), SUPER_ADMIN_ONLY);
});

test('isAdminSessionLive', () => {
    assert.equal(isAdminSessionLive(null, 0), false);
    assert.equal(isAdminSessionLive({ isActive: false }, 0), false);
    assert.equal(isAdminSessionLive({ isDeleted: true }, 0), false);
    assert.equal(isAdminSessionLive({ isActive: true, sessionEpoch: 2 }, 1), false);
    assert.equal(isAdminSessionLive({ isActive: true, sessionEpoch: 2 }, 2), true);
    assert.equal(isAdminSessionLive({ isActive: true, sessionEpoch: 2 }, undefined), true);
});

test('sub-admin is refused on routes outside the map and outside its grants', async () => {
    const as = tokenFor('ADMIN', subId, { adminType: 'sub_admin', sessionEpoch: 0 });
    const fees = await call('GET', '/admin/fee-settings', { as });
    assert.equal(fees.status, 403);
    const commissions = await call('GET', '/admin/seller-settings', { as });
    assert.notEqual(commissions.status, 403);
    const settlements = await call('POST', '/payments/admin/settlements', { as, body: {} });
    assert.equal(settlements.status, 403);
});

test('super admin still reaches previously unmapped routes', async () => {
    const as = tokenFor('ADMIN', superId, { adminType: 'super_admin', sessionEpoch: 0 });
    const fees = await call('GET', '/admin/fee-settings', { as });
    assert.notEqual(fees.status, 403);
    assert.notEqual(fees.status, 401);
});

test('a stale or deactivated admin token is refused on the next request', async () => {
    const as = tokenFor('ADMIN', subId, { adminType: 'sub_admin', sessionEpoch: 0 });
    await db.collection('admins').updateOne({ _id: subId }, { $set: { sessionEpoch: 1 } });
    const stale = await call('GET', '/admin/seller-commissions', { as });
    assert.equal(stale.status, 401);

    const fresh = tokenFor('ADMIN', subId, { adminType: 'sub_admin', sessionEpoch: 1 });
    await db.collection('admins').updateOne({ _id: subId }, { $set: { isActive: false } });
    const inactive = await call('GET', '/admin/seller-commissions', { as: fresh });
    assert.equal(inactive.status, 401);

    // A token whose admin was never stored is refused too.
    const ghost = tokenFor('ADMIN', new mongoose.Types.ObjectId(), { adminType: 'super_admin' });
    const gone = await call('GET', '/admin/sub-admins', { as: ghost });
    assert.equal(gone.status, 401);
});
