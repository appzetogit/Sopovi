import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call } from './helpers/app.js';
import { migrateAdminsToRoles } from '../src/core/admin/staff.service.js';
import { clearRoleCache } from '../src/core/admin/adminAccess.js';
import { clearMakerCheckerCache } from '../src/core/approvals/makerChecker.service.js';

// Phase 4: maker-checker. The person who prepared an ID can't approve it.

let db;
const ownerId = new mongoose.Types.ObjectId();
const tokens = {};
const ids = {};
const roleIds = {};
const PASSWORD = 'Str0ng!Pass-' + Date.now();
let seq = 0;

const storeBody = () => {
    seq += 1;
    return {
        sellerName: `Draft Store ${seq}`, ownerName: 'Owner', ownerEmail: `mc${seq}@example.com`,
        ownerPhone: `97000000${String(seq).padStart(2, '0')}`, primaryContactNumber: `97000000${String(seq).padStart(2, '0')}`,
        sellIn: ['shop'], location: { addressLine1: '1 Road', pincode: '560001' },
        panNumber: 'ABCDE1234F', accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountHolderName: 'Owner',
        aadhaarNumber: '234567890124', aadhaarFrontImage: 'https://files.example/af.jpg', aadhaarBackImage: 'https://files.example/ab.jpg',
    };
};
const move = (who, id, action, reason) => call('POST', `/admin/kyc/sellers/${id}/status`, { as: tokens[who], body: { action, reason } });
const verifyAll = async (who, id) => {
    const view = await call('GET', `/admin/kyc/sellers/${id}`, { as: tokens[who] });
    for (const d of view.body.data.documents.filter((x) => x.present)) {
        const r = await call('PATCH', `/admin/kyc/sellers/${id}/documents/${d.key}`, { as: tokens[who], body: { decision: 'verified' } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
    }
};
const queue = async (who, box) => {
    const res = await call('GET', `/admin/approvals?box=${box}`, { as: tokens[who] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data.items;
};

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
    // Two ops leads and a KYC executive, made by the owner (owner-made IDs are live at once).
    for (const [who, slug] of [['ops', 'ops_lead'], ['ops2', 'ops_lead'], ['kyc', 'onboarding_kyc_executive']]) {
        const res = await call('POST', '/admin/sub-admins', {
            as: tokens.owner,
            body: { name: who, email: `${who}@example.com`, password: PASSWORD, roleId: roleIds[slug] },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        assert.equal(res.body.data.subAdmin.isActive, true, 'owner-made staff are active');
        ids[who] = res.body.data.subAdmin._id;
        tokens[who] = tokenFor('ADMIN', ids[who], { adminType: 'sub_admin', sessionEpoch: 0 });
    }
});

after(stopApp);

test('an executive creates a store as a draft and cannot activate it; the ops lead can', async () => {
    const created = await call('POST', '/admin/sellers', { as: tokens.kyc, body: storeBody() });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data._id;
    const raw = await db.collection('sellers').findOne({ _id: new mongoose.Types.ObjectId(id) });
    assert.equal(raw.accountStatus, 'draft');
    assert.equal(String(raw.preparedById), String(ids.kyc));
    assert.equal(raw.status, 'pending', 'not live');

    // Prepared, documents verified and submitted by the executive...
    await verifyAll('kyc', id);
    assert.equal((await move('kyc', id, 'submit')).status, 200);
    // ...who still can't activate it.
    assert.equal((await move('kyc', id, 'activate')).status, 403);
    assert.equal((await call('PATCH', `/admin/sellers/${id}/approve`, { as: tokens.kyc, body: {} })).status, 403);

    // It is in the ops lead's queue and in the executive's "sent".
    assert.ok((await queue('ops', 'waiting')).some((i) => i.id === id));
    assert.ok((await queue('kyc', 'sent')).some((i) => i.id === id));

    const ok = await move('ops', id, 'activate');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await db.collection('sellers').findOne({ _id: new mongoose.Types.ObjectId(id) })).status, 'approved');
});

test('an ops lead cannot approve a store they prepared themselves', async () => {
    const created = await call('POST', '/admin/sellers', { as: tokens.ops, body: storeBody() });
    const id = created.body.data._id;
    await verifyAll('ops', id);
    assert.equal((await move('ops', id, 'submit')).status, 200);

    const view = await call('GET', `/admin/kyc/sellers/${id}`, { as: tokens.ops });
    const activate = view.body.data.actions.find((a) => a.key === 'activate');
    assert.ok(activate.blockedBy.some((b) => /someone else must approve/.test(b)), 'button explains why');
    const res = await move('ops', id, 'activate');
    assert.equal(res.status, 403);
    assert.match(res.body.message, /maker-checker/);
    assert.ok(!(await queue('ops', 'waiting')).some((i) => i.id === id), 'not in their own queue');

    // A second ops lead approves it.
    assert.equal((await move('ops2', id, 'activate')).status, 200);
    const audit = await db.collection('audit_logs').findOne({ action: 'seller.activate', 'target.id': id });
    assert.equal(String(audit.actor.id), String(ids.ops2));
});

test('a checker can send a store back; it shows in the maker\'s "returned"', async () => {
    const created = await call('POST', '/admin/sellers', { as: tokens.kyc, body: storeBody() });
    const id = created.body.data._id;
    assert.equal((await move('kyc', id, 'submit')).status, 200);
    assert.equal((await move('ops', id, 'return_to_maker', '')).status, 400, 'needs a reason');
    assert.equal((await move('ops', id, 'return_to_maker', 'Add the GST number')).status, 200);
    const returned = await queue('kyc', 'returned');
    const item = returned.find((i) => i.id === id);
    assert.ok(item, 'in returned');
    assert.equal(item.reason, 'Add the GST number');
});

test('the owner can turn the rule off for sellers; then the maker may approve', async () => {
    assert.equal((await call('PUT', '/admin/approvals/settings', { as: tokens.ops, body: { seller: false } })).status, 403);
    const saved = await call('PUT', '/admin/approvals/settings', { as: tokens.owner, body: { seller: false, slaHours: 12 } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.slaHours, 12);
    clearMakerCheckerCache();
    const created = await call('POST', '/admin/sellers', { as: tokens.ops, body: storeBody() });
    const id = created.body.data._id;
    await verifyAll('ops', id);
    await move('ops', id, 'submit');
    assert.equal((await move('ops', id, 'activate')).status, 200);
    await call('PUT', '/admin/approvals/settings', { as: tokens.owner, body: { seller: true, slaHours: 24 } });
    clearMakerCheckerCache();
});

test('a staff ID made by an ops lead waits inactive; they cannot approve it, the other ops lead can', async () => {
    const res = await call('POST', '/admin/sub-admins', {
        as: tokens.ops,
        body: { name: 'New KYC', email: 'newkyc@example.com', password: PASSWORD, roleId: roleIds.onboarding_kyc_executive },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const id = res.body.data.subAdmin._id;
    assert.equal(res.body.data.subAdmin.isActive, false);
    assert.equal(res.body.data.subAdmin.approval.status, 'pending');

    // Neither the approve button nor the old on/off switch lets the maker activate it.
    assert.equal((await call('POST', `/admin/sub-admins/${id}/approve`, { as: tokens.ops, body: {} })).status, 403);
    assert.equal((await call('PATCH', `/admin/sub-admins/${id}/status`, { as: tokens.ops, body: { isActive: true } })).status, 403);
    // The KYC executive can't approve staff at all.
    assert.equal((await call('POST', `/admin/sub-admins/${id}/approve`, { as: tokens.kyc, body: {} })).status, 403);

    const waiting = await queue('ops2', 'waiting');
    assert.ok(waiting.some((i) => i.type === 'staff' && i.id === id));
    assert.ok((await queue('ops', 'sent')).some((i) => i.id === id));

    // Sent back, fixed, sent again, approved.
    assert.equal((await call('POST', `/admin/sub-admins/${id}/return`, { as: tokens.ops2, body: { reason: 'Wrong email' } })).status, 200);
    assert.ok((await queue('ops', 'returned')).some((i) => i.id === id));
    assert.equal((await call('POST', `/admin/sub-admins/${id}/resubmit`, { as: tokens.ops })).status, 200);
    const approved = await call('POST', `/admin/sub-admins/${id}/approve`, { as: tokens.ops2, body: {} });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.data.subAdmin.isActive, true);
    const raw = await db.collection('admins').findOne({ _id: new mongoose.Types.ObjectId(id) });
    assert.equal(String(raw.approval.decidedById), String(ids.ops2));
});

test('queue items carry age and an overdue flag against the SLA', async () => {
    const created = await call('POST', '/admin/sellers', { as: tokens.kyc, body: storeBody() });
    const id = created.body.data._id;
    await move('kyc', id, 'submit');
    // Pretend it has waited two days.
    await db.collection('sellers').updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { statusChangedAt: new Date(Date.now() - 48 * 36e5) } });
    const item = (await queue('ops', 'waiting')).find((i) => i.id === id);
    assert.ok(item.ageHours >= 47);
    assert.equal(item.overdue, true);
    const counts = await call('GET', '/admin/approvals/counts', { as: tokens.ops });
    assert.ok(counts.body.data.overdue >= 1);
});
