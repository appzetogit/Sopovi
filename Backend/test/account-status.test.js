import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call } from './helpers/app.js';
import { migrateAdminsToRoles } from '../src/core/admin/staff.service.js';
import { clearRoleCache } from '../src/core/admin/adminAccess.js';
import { migrateAccountStatuses } from '../src/core/kyc/accountStatus.service.js';
import { Seller } from '../src/modules/commerce/seller/models/seller.model.js';

// Phase 3: one account status set, per-document KYC, and the activation guard.

let db;
const ownerId = new mongoose.Types.ObjectId();
const tokens = {};
const ids = {};
const PASSWORD = 'Str0ng!Pass-' + Date.now();
let phoneSeq = 0;
const phone = () => `98${String(Date.now()).slice(-6)}${String(phoneSeq++).padStart(2, '0')}`;

const sellerDocs = (extra = {}) => ({
    sellerName: `Shop ${phoneSeq}`,
    ownerName: 'Owner',
    phone: phone(),
    panNumber: 'ABCDE1234F',
    panImage: 'https://files.example/pan.jpg',
    aadhaarNumber: '234567890124',
    aadhaarFrontImage: 'https://files.example/aadhaar-front.jpg',
    aadhaarBackImage: 'https://files.example/aadhaar-back.jpg',
    gstRegistered: true,
    gstNumber: '29ABCDE1234F1Z5',
    gstImage: 'https://files.example/gst.jpg',
    accountNumber: '123456789012',
    ifscCode: 'HDFC0001234',
    accountHolderName: 'Owner',
    isDeleted: false,
    tokenVersion: 0,
    ...extra,
});

const insertSeller = async (extra) => {
    const _id = new mongoose.Types.ObjectId();
    await db.collection('sellers').insertOne({ _id, ...sellerDocs(extra) });
    await migrateAccountStatuses();
    return _id;
};

const kyc = (who, id) => call('GET', `/admin/kyc/sellers/${id}`, { as: tokens[who] });
const review = (who, id, doc, decision, reason) =>
    call('PATCH', `/admin/kyc/sellers/${id}/documents/${doc}`, { as: tokens[who], body: { decision, reason } });
const move = (who, id, action, reason, extra = {}) =>
    call('POST', `/admin/kyc/sellers/${id}/status`, { as: tokens[who], body: { action, reason, ...extra } });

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
    const roleIds = Object.fromEntries(roles.body.data.items.map((r) => [r.slug, r._id]));
    for (const [who, slug] of [['ops', 'ops_lead'], ['kyc', 'onboarding_kyc_executive']]) {
        const res = await call('POST', '/admin/sub-admins', {
            as: tokens.owner,
            body: { name: who, email: `${who}@example.com`, password: PASSWORD, roleId: roleIds[slug] },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        ids[who] = res.body.data.subAdmin._id;
        tokens[who] = tokenFor('ADMIN', ids[who], { adminType: 'sub_admin', sessionEpoch: 0 });
    }
});

after(stopApp);

test('migration: approved → active with documents verified, "Disabled by admin" → suspended, rider deactivated → suspended', async () => {
    const approved = new mongoose.Types.ObjectId();
    const disabled = new mongoose.Types.ObjectId();
    const rejected = new mongoose.Types.ObjectId();
    const rider = new mongoose.Types.ObjectId();
    await db.collection('sellers').insertMany([
        { _id: approved, ...sellerDocs({ status: 'approved', approvedAt: new Date() }) },
        { _id: disabled, ...sellerDocs({ status: 'rejected', rejectionReason: 'Disabled by admin' }) },
        { _id: rejected, ...sellerDocs({ status: 'rejected', rejectionReason: 'Fake documents' }) },
    ]);
    await db.collection('delivery_partners').insertOne({ _id: rider, name: 'Rider', phone: phone(), status: 'deactivated', aadharNumber: '1234' });
    await migrateAccountStatuses();

    const a = await db.collection('sellers').findOne({ _id: approved });
    assert.equal(a.accountStatus, 'active');
    assert.equal(a.kyc.pan.status, 'verified');
    assert.equal(a.kyc.gst.status, 'verified');
    assert.equal((await db.collection('sellers').findOne({ _id: disabled })).accountStatus, 'suspended');
    const r = await db.collection('sellers').findOne({ _id: rejected });
    assert.equal(r.accountStatus, 'rejected');
    assert.equal(r.statusReason, 'Fake documents');
    assert.equal((await db.collection('delivery_partners').findOne({ _id: rider })).accountStatus, 'suspended');

    // Running it again changes nothing.
    const again = await migrateAccountStatuses();
    assert.deepEqual(again, { seller: 0, rider: 0, reseller: 0 });
});

test('a seller with a rejected GST document is asked to re-upload only GST', async () => {
    const id = await insertSeller();
    tokens.seller = tokenFor('SELLER', id, { tokenVersion: 0 });

    let res = await review('kyc', id, 'pan', 'verified');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    res = await review('kyc', id, 'aadhaar', 'verified');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    res = await review('kyc', id, 'gst', 'rejected', '');
    assert.equal(res.status, 400, 'rejecting a document needs a reason');
    res = await review('kyc', id, 'gst', 'rejected', 'Certificate is cut off');
    assert.equal(res.status, 200);
    res = await review('kyc', id, 'bank', 'verified');
    assert.equal(res.status, 200);

    res = await move('kyc', id, 'request_reupload', 'Please send the full GST certificate');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.accountStatus, 'need_reupload');

    const own = await call('GET', '/seller/kyc', { as: tokens.seller });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.data.accountStatus, 'need_reupload');
    assert.deepEqual(own.body.data.toFix.map((d) => d.key), ['gst']);
    assert.equal(own.body.data.toFix[0].reason, 'Certificate is cut off');
    assert.equal(own.body.data.documents.find((d) => d.key === 'gst').number, undefined, 'no reviewer data for the owner');

    const inbox = await db.collection('notifications').findOne({ ownerId: id, source: 'ACCOUNT_STATUS' });
    assert.ok(inbox, 'in-app notification created');
    assert.match(inbox.message, /GST certificate/);

    const raw = await db.collection('sellers').findOne({ _id: id });
    assert.equal(raw.status, 'pending', 'old status field kept in step');
    ids.reuploadSeller = id;
});

test('nobody can activate until every required document is verified', async () => {
    const id = ids.reuploadSeller;
    // Need re-upload can't go straight to active.
    let res = await move('ops', id, 'activate');
    assert.equal(res.status, 400);
    res = await move('ops', id, 'resume_review', 'Checking again');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    res = await move('ops', id, 'activate');
    assert.equal(res.status, 400);
    assert.match(res.body.message, /GST certificate \(rejected\)/);
    // The old approve button follows the same rule.
    res = await call('PATCH', `/admin/sellers/${id}/approve`, { as: tokens.ops, body: {} });
    assert.equal(res.status, 400);
    assert.equal((await db.collection('sellers').findOne({ _id: id })).status, 'pending');
});

test('the seller re-uploads GST; it goes back to pending and can then be activated', async () => {
    const id = ids.reuploadSeller;
    // Put it back in need_reupload first, then the seller uploads a new file.
    await move('ops', id, 'request_reupload', 'Please send the full GST certificate');
    const res = await call('PATCH', '/seller/profile', { as: tokens.seller, body: { gstImage: 'https://files.example/gst-new.jpg' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    let raw = await db.collection('sellers').findOne({ _id: id });
    assert.equal(raw.kyc.gst.status, 'pending', 'new file → document pending');
    assert.equal(raw.kyc.pan.status, 'verified', 'other documents untouched');
    assert.equal(raw.accountStatus, 'pending', 'back in the review queue');

    // KYC executive verifies but cannot activate.
    assert.equal((await review('kyc', id, 'gst', 'verified')).status, 200);
    assert.equal((await move('kyc', id, 'activate')).status, 403);
    const ok = await move('ops', id, 'activate');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    raw = await db.collection('sellers').findOne({ _id: id });
    assert.equal(raw.accountStatus, 'active');
    assert.equal(raw.status, 'approved');
    assert.ok(raw.statusHistory.length >= 4, 'history kept');
    const last = raw.statusHistory.at(-1);
    assert.equal(last.action, 'activate');
    assert.equal(String(last.byId), String(ids.ops));

    const audit = await db.collection('audit_logs').find({ 'target.id': String(id) }).toArray();
    const actions = audit.map((a) => a.action);
    for (const a of ['kyc.document_rejected', 'kyc.document_verified', 'seller.request_reupload', 'seller.activate']) {
        assert.ok(actions.includes(a), `audit has ${a}`);
    }
});

test('re-saving the same document value does not reset its review', async () => {
    const id = ids.reuploadSeller;
    await Seller.updateOne({ _id: id }, { $set: { panNumber: 'ABCDE1234F', ownerName: 'Owner Two' } });
    const raw = await db.collection('sellers').findOne({ _id: id });
    assert.equal(raw.kyc.pan.status, 'verified');
});

test('suspend needs a reason, signs the seller out, and is separate from rejected', async () => {
    const id = ids.reuploadSeller;
    assert.equal((await move('ops', id, 'suspend', '')).status, 400);
    const res = await move('ops', id, 'suspend', 'Customer complaints');
    assert.equal(res.status, 200);
    const raw = await db.collection('sellers').findOne({ _id: id });
    assert.equal(raw.accountStatus, 'suspended');
    assert.equal(raw.status, 'rejected', 'off every public listing');
    assert.equal(raw.statusReason, 'Customer complaints');
    assert.equal((await call('GET', '/seller/kyc', { as: tokens.seller })).status, 401, 'signed out');
    // Reactivate also needs a reason; documents are still verified.
    assert.equal((await move('ops', id, 'reactivate', '')).status, 400);
    assert.equal((await move('ops', id, 'reactivate', 'Complaints resolved')).status, 200);
    assert.equal((await db.collection('sellers').findOne({ _id: id })).status, 'approved');
});

test('the old ban button suspends with a reason', async () => {
    const id = await insertSeller({ status: 'approved', approvedAt: new Date() });
    let res = await call('PATCH', `/admin/sellers/${id}/status`, { as: tokens.ops, body: { isActive: false } });
    assert.equal(res.status, 400, 'reason required');
    res = await call('PATCH', `/admin/sellers/${id}/status`, { as: tokens.ops, body: { isActive: false, reason: 'Fraud check' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await db.collection('sellers').findOne({ _id: id })).accountStatus, 'suspended');
});

test('moves not in the table are refused', async () => {
    const id = await insertSeller();
    assert.equal((await move('ops', id, 'suspend', 'x')).status, 400, 'pending cannot be suspended');
    assert.equal((await move('ops', id, 'fly', 'x')).status, 400);
    const view = await kyc('kyc', id);
    assert.equal(view.status, 200);
    const keys = view.body.data.actions.map((a) => a.key).sort();
    assert.deepEqual(keys, ['hold', 'request_reupload', 'start_review'], 'KYC executive sees only verify moves');
});

test('rider: deactivate from the old screen suspends and signs the rider out', async () => {
    const rider = new mongoose.Types.ObjectId();
    await db.collection('delivery_partners').insertOne({
        _id: rider, name: 'Rider', phone: phone(), status: 'approved', tokenVersion: 0,
        aadharNumber: '123412341234', drivingLicenseNumber: 'DL123', bankAccountNumber: '111',
    });
    await migrateAccountStatuses();
    const res = await call('DELETE', `/admin/delivery/${rider}`, { as: tokens.ops, body: { reason: 'Repeated no-shows' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const raw = await db.collection('delivery_partners').findOne({ _id: rider });
    assert.equal(raw.accountStatus, 'suspended');
    assert.equal(raw.status, 'deactivated');
    assert.equal(raw.tokenVersion, 1);
});
