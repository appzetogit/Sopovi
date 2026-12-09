/**
 * Journey (Phase 7): a reseller shares a link, a customer orders through it,
 * the order is delivered, the return window closes, the commission is
 * confirmed and the payout is approved by two people and paid, with an audit
 * trail. Also: no commission on your own order, cancel reverses, repeat orders
 * from one address are flagged, invite-only sign-up.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
    startApp, stopApp, call, ok, tokenFor, createAdmin, createZone, createCustomer, createRider,
    onboardSeller, listProduct, orderDoc, sellerPrepares, riderDelivers, addressAt, CUSTOMER_AT,
} from './lib/harness.js';
import { migrateAdminsToRoles } from '../../src/core/admin/staff.service.js';
import { clearRoleCache } from '../../src/core/admin/adminAccess.js';
import { settleCommissions, clearResellerSettingsCache } from '../../src/core/reseller/reseller.service.js';

let db;
const w = {};
const DAY = 24 * 60 * 60 * 1000;
const PASSWORD = 'Str0ng!Pass-' + Date.now();

const commissionOf = (orderId) => db.collection('reseller_commissions').findOne({ orderId: new mongoose.Types.ObjectId(String(orderId)) });
const audits = (action) => db.collection('audit_logs').find({ action }).toArray();

async function makeStaff(roleSlug, name) {
    const roles = ok(await call('GET', '/admin/roles', { as: w.admin.as }), 'roles').items;
    const role = roles.find((r) => r.slug === roleSlug);
    const res = ok(await call('POST', '/admin/sub-admins', {
        as: w.admin.as, body: { name, email: `${name.replace(/\W/g, '').toLowerCase()}_${Date.now()}@example.com`, password: PASSWORD, roleId: role._id },
    }), `create ${name}`, 201);
    const id = res.subAdmin._id;
    return { id, as: tokenFor('ADMIN', id, { adminType: 'sub_admin', sessionEpoch: 0 }) };
}

/** A customer becomes an active reseller: signs up with PAN + bank, admin verifies and activates. */
async function becomeReseller(customer, extra = {}) {
    const me = ok(await call('POST', '/reseller/signup', {
        as: customer.as,
        body: { name: 'Riya Reseller', panNumber: 'ABCDE1234F', nameOnPan: 'Riya', accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountHolderName: 'Riya', ...extra },
    }), 'reseller signs up', 201);
    const id = me.reseller.id || me.reseller._id;
    assert.equal(me.reseller.accountStatus, 'pending', 'complete details go straight to review');
    const view = ok(await call('GET', `/admin/kyc/resellers/${id}`, { as: w.admin.as }), 'open reseller KYC');
    for (const d of view.documents.filter((x) => x.present && x.status !== 'verified')) {
        ok(await call('PATCH', `/admin/kyc/resellers/${id}/documents/${d.key}`, { as: w.admin.as, body: { decision: 'verified' } }), `verify ${d.key}`);
    }
    ok(await call('POST', `/admin/kyc/resellers/${id}/status`, { as: w.admin.as, body: { action: 'activate' } }), 'activate reseller');
    const after = ok(await call('GET', '/reseller/me', { as: customer.as }), 'reseller me');
    assert.equal(after.reseller.accountStatus, 'active');
    return { id: String(id), code: after.reseller.code };
}

const address = (phone) => addressAt(CUSTOMER_AT, { phone });
const line = () => ({
    itemId: String(w.product._id), variantId: String(w.variant._id), sellerId: String(w.seller.id),
    name: 'Kurta', price: 1000, quantity: 1,
});
async function orderVia(customer, clickId, phone = '9811100001') {
    const placed = ok(await call('POST', '/orders/checkout', {
        as: customer.as,
        body: { items: [line()], deliveryAddress: address(phone), fulfilmentMode: 'quick', paymentMethod: 'cash', ...(clickId ? { resellerRef: clickId } : {}) },
    }), 'checkout', 201);
    return String(placed.childOrders[0]._id || placed.childOrders[0].id);
}
const click = async (code) => ok(await call('POST', '/reseller-links/click', { body: { code, target: '/product/kurta' } }), 'link opened');

before(async () => {
    db = await startApp();
    w.admin = await createAdmin(db);
    await migrateAdminsToRoles();
    clearRoleCache();
    w.zoneId = await createZone(w.admin);
    w.seller = await onboardSeller(w.admin, { name: 'Kurta House', zoneId: w.zoneId });
    w.product = await listProduct(w.seller, w.admin, {
        name: 'Kurta', channels: { quick: true, shop: true },
        variants: [{ attributes: { Size: 'M' }, price: 1000, mrp: 1200, stock: { quick: 50, shop: 50 } }],
    });
    w.variant = w.product.variants[0];
    w.rider = await createRider();
    w.resellerUser = await createCustomer(db, 'Riya');
    w.buyer = await createCustomer(db, 'Buyer');
    w.finance1 = await makeStaff('support_finance_executive', 'Finance One');
    w.finance2 = await makeStaff('support_finance_executive', 'Finance Two');

    // Owner rules: 10 % default via the standard tier, small payouts need one approver, above ₹50 two.
    ok(await call('PUT', '/admin/resellers/settings', {
        as: w.admin.as,
        body: { enabled: true, signupMode: 'open', defaultRate: 10, tiers: [{ key: 'standard', label: 'Standard', rate: 10 }], minPayout: 10, payoutCheckerAbove: 50, fraudRepeatThreshold: 3 },
    }), 'owner sets reseller rules');
    clearResellerSettingsCache();
    w.reseller = await becomeReseller(w.resellerUser);
});
after(stopApp);

test('link → order → delivered → window closes → confirmed → two-person payout → paid', async () => {
    const c = await click(w.reseller.code);
    assert.ok(c.clickId, 'click recorded');
    assert.ok(new Date(c.expiresAt) > new Date(Date.now() + 6 * DAY), 'kept for 7 days');

    const orderId = await orderVia(w.buyer, c.clickId);
    let row = await commissionOf(orderId);
    assert.ok(row, 'order attributed to the reseller');
    assert.equal(row.status, 'pending');
    assert.equal(row.amount, 100, '10 % of ₹1000');
    assert.equal(String(row.resellerId), w.reseller.id);

    // Not delivered yet: settling does nothing.
    await settleCommissions({ now: new Date(Date.now() + 30 * DAY) });
    assert.equal((await commissionOf(orderId)).status, 'pending');

    await sellerPrepares(w.seller, orderId);
    await riderDelivers(w.rider, w.buyer, orderId);
    assert.equal((await orderDoc(orderId)).orderStatus, 'delivered');

    // Inside the return window: still pending.
    await settleCommissions({ now: new Date() });
    assert.equal((await commissionOf(orderId)).status, 'pending', 'held until the return window closes');

    // Past the window: confirmed.
    await settleCommissions({ now: new Date(Date.now() + 30 * DAY) });
    row = await commissionOf(orderId);
    assert.equal(row.status, 'confirmed');

    const me = ok(await call('GET', '/reseller/me', { as: w.resellerUser.as }), 'panel');
    assert.equal(me.balance.available, 100);
    const mine = ok(await call('GET', '/reseller/commissions', { as: w.resellerUser.as }), 'my commission');
    assert.ok(JSON.stringify(mine).includes(String(row.orderCode)), 'the order shows in the panel');

    // Too much is refused; ₹80 is above the ₹50 line, so it needs two people.
    const tooMuch = await call('POST', '/reseller/payouts', { as: w.resellerUser.as, body: { amount: 500 } });
    assert.equal(tooMuch.status, 400, JSON.stringify(tooMuch.body));
    const req = ok(await call('POST', '/reseller/payouts', { as: w.resellerUser.as, body: { amount: 80 } }), 'payout requested', 201);
    const payoutId = String(req.payout._id);

    // A reseller manager without payout permission cannot approve.
    const kyc = await makeStaff('onboarding_kyc_executive', 'KYC Exec');
    if (kyc) {
        const denied = await call('POST', `/admin/resellers/payouts/${payoutId}/approve`, { as: kyc.as });
        assert.equal(denied.status, 403, JSON.stringify(denied.body));
    }

    const first = ok(await call('POST', `/admin/resellers/payouts/${payoutId}/approve`, { as: w.finance1.as }), 'first approval');
    assert.equal(first.status, 'checker_pending');
    const again = await call('POST', `/admin/resellers/payouts/${payoutId}/approve`, { as: w.finance1.as });
    assert.equal(again.status, 403, 'the same person cannot approve twice');
    const early = await call('POST', `/admin/resellers/payouts/${payoutId}/paid`, { as: w.finance1.as, body: { reference: 'UTR1' } });
    assert.equal(early.status, 400, 'not payable before the second approval');
    const second = ok(await call('POST', `/admin/resellers/payouts/${payoutId}/approve`, { as: w.finance2.as }), 'second approval');
    assert.equal(second.status, 'approved');
    ok(await call('POST', `/admin/resellers/payouts/${payoutId}/paid`, { as: w.finance2.as, body: { reference: 'UTR12345' } }), 'marked paid');

    const after = ok(await call('GET', '/reseller/me', { as: w.resellerUser.as }), 'panel after');
    assert.equal(after.balance.paid, 80);
    assert.equal(after.balance.available, 20);

    for (const a of ['reseller.signup', 'reseller.payout_request', 'reseller.payout_approve', 'reseller.payout_paid']) {
        assert.ok((await audits(a)).length >= 1, `audit entry ${a}`);
    }
    assert.equal((await audits('reseller.payout_approve')).length >= 2, true, 'both approvals logged');
});

test('own order earns nothing; a cancelled order reverses', async () => {
    const c = await click(w.reseller.code);
    const own = await orderVia(w.resellerUser, c.clickId, '9811100002');
    const ownRow = await commissionOf(own);
    assert.equal(ownRow.status, 'rejected');
    assert.equal(ownRow.reason, 'Own order: no commission');

    const c2 = await click(w.reseller.code);
    const orderId = await orderVia(w.buyer, c2.clickId, '9811100003');
    assert.equal((await commissionOf(orderId)).status, 'pending');
    await db.collection('orders').updateOne({ _id: new mongoose.Types.ObjectId(orderId) }, { $set: { orderStatus: 'cancelled_by_customer' } });
    await settleCommissions({});
    const row = await commissionOf(orderId);
    assert.equal(row.status, 'reversed');
    assert.equal(row.reason, 'Order cancelled');
});

test('repeat orders from one address are flagged with an alert', async () => {
    const before = (await audits('reseller.fraud_alert')).length;
    let last;
    for (let i = 0; i < 3; i += 1) {
        const c = await click(w.reseller.code);
        last = await orderVia(w.buyer, c.clickId, '9811100009');
    }
    const row = await commissionOf(last);
    assert.equal(row.flagged, true, JSON.stringify(row));
    assert.ok((await audits('reseller.fraud_alert')).length > before, 'alert in the audit log');
});

test('unknown or expired links do not attribute; invite-only sign-up', async () => {
    const none = await click('NOSUCHCODE');
    assert.equal(none.clickId, null);
    const c = await click(w.reseller.code);
    await db.collection('reseller_clicks').updateOne({ _id: new mongoose.Types.ObjectId(c.clickId) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const orderId = await orderVia(w.buyer, c.clickId, '9811100010');
    assert.equal(await commissionOf(orderId), null, 'expired link: no commission');

    ok(await call('PUT', '/admin/resellers/settings', { as: w.admin.as, body: { signupMode: 'invite_only' } }), 'invite only');
    clearResellerSettingsCache();
    const stranger = await createCustomer(db, 'Stranger');
    const refused = await call('POST', '/reseller/signup', { as: stranger.as, body: { name: 'Stranger' } });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    const viaCode = ok(await call('POST', '/reseller/signup', { as: stranger.as, body: { name: 'Stranger', referralCode: w.reseller.code } }), 'join by referral', 201);
    assert.equal(viaCode.reseller.joinedVia, 'referral');
    assert.equal(viaCode.reseller.accountStatus, 'draft', 'no KYC yet');

    const invite = ok(await call('POST', '/admin/resellers/invites', { as: w.admin.as, body: { tier: 'standard' } }), 'invite', 201);
    const token = invite.token || invite.invite?.token;
    assert.ok(token, JSON.stringify(invite));
    const invited = await createCustomer(db, 'Invited');
    const joined = ok(await call('POST', '/reseller/signup', { as: invited.as, body: { name: 'Invited', inviteToken: token } }), 'join by invite', 201);
    assert.equal(joined.reseller.joinedVia, 'invite');
    const reuse = await call('POST', '/reseller/signup', { as: (await createCustomer(db, 'Late')).as, body: { name: 'Late', inviteToken: token } });
    assert.equal(reuse.status, 400, 'an invite works once');
});
