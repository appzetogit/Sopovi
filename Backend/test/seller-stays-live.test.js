import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';

// A live store that edits its details keeps selling; only the changed document is checked again.

process.env.UPLOAD_STORAGE_ROOT = path.join(os.tmpdir(), `sopovi-live-${process.pid}`);
const { startApp, stopApp, tokenFor, call, callForm } = await import('./helpers/app.js');

let db;
let admin;
let n = 0;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const verified = () => ({ status: 'verified', reviewedAt: new Date() });

async function store(over = {}) {
    const _id = new mongoose.Types.ObjectId();
    n += 1;
    await db.collection('sellers').insertOne({
        _id, sellerName: `Live Store ${n}`, ownerName: 'Owner', ownerPhone: `90000000${10 + n}`,
        status: 'approved', accountStatus: 'active', approvedAt: new Date('2026-01-01'),
        aadhaarNumber: '234123412346', aadhaarFrontImage: '/a.jpg', panNumber: 'ABCDE1234F', panImage: '/p.jpg',
        accountHolderName: 'Owner', accountNumber: '111122223333', ifscCode: 'SBIN0001234',
        kyc: { aadhaar: verified(), pan: verified(), bank: verified() },
        channels: { quick: { status: 'approved' }, shop: { status: 'approved' } },
        ...over,
    });
    return { id: _id, as: tokenFor('SELLER', _id, { tokenVersion: 0 }), row: () => db.collection('sellers').findOne({ _id }) };
}
const queue = async () => (await call('GET', '/admin/approvals?box=waiting', { as: admin })).body.data.items;
const photo = (field, count = 1) => {
    const form = new FormData();
    for (let i = 0; i < count; i += 1) form.append(field, new Blob([PNG], { type: 'image/png' }), `${i}.png`);
    return form;
};
const assertLive = (row) => {
    assert.equal(row.status, 'approved');
    assert.equal(row.accountStatus, 'active');
    assert.equal(row.approvedAt.toISOString(), '2026-01-01T00:00:00.000Z');
};

before(async () => {
    db = await startApp();
    const id = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({ _id: id, email: 'live@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    admin = tokenFor('ADMIN', id, { adminType: 'super_admin', sessionEpoch: 0 });
});
after(async () => {
    fs.rmSync(process.env.UPLOAD_STORAGE_ROOT, { recursive: true, force: true });
    await stopApp();
});

test('new bank details keep the store live and wait in the approval queue until verified', async () => {
    const s = await store();
    const res = await call('PATCH', '/seller/profile', { as: s.as, body: { accountNumber: '999988887777', ifscCode: 'HDFC0001234' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.seller.status, 'approved');
    assert.deepEqual(res.body.data.seller.profileUpdateApprovalStatus, { bank: 'pending', compliance: 'approved' });
    const row = await s.row();
    assertLive(row);
    assert.equal(row.accountNumber, '999988887777');
    assert.equal(row.kyc.bank.status, 'pending');
    assert.equal(row.kyc.pan.status, 'verified');

    const item = (await queue()).find((i) => i.id === String(s.id));
    assert.equal(item?.statusLabel, 'Live – check Bank details');
    assert.ok(!('accountNumber' in item));

    const kyc = await call('GET', `/admin/kyc/sellers/${s.id}`, { as: admin });
    assert.deepEqual(kyc.body.data.documents.find((d) => d.key === 'bank').details, [{ label: 'IFSC', value: 'HDFC0001234' }, { label: 'Name', value: 'Owner' }]);
    const ok = await call('PATCH', `/admin/kyc/sellers/${s.id}/documents/bank`, { as: admin, body: { decision: 'verified' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await queue()).some((i) => i.id === String(s.id)), false);
    assertLive(await s.row());
    const me = await call('GET', '/seller/current', { as: s.as });
    assert.equal((me.body.data.seller || me.body.data).profileUpdateApprovalStatus.bank, 'approved');
});

test('the public store page still opens after the edit', async () => {
    const s = await store();
    await call('PATCH', '/seller/profile', { as: s.as, body: { upiId: 'owner@okbank' } });
    const res = await call('GET', `/catalog/stores/${s.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
});

test('name, email and photos: live at once, with old and new values in the activity log', async () => {
    const s = await store();
    const before = (await s.row()).sellerName;
    const res = await call('PATCH', '/seller/profile', { as: s.as, body: { name: 'Renamed Store', ownerEmail: 'new@example.com' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    for (const [url, field] of [['/seller/profile/profile-image', 'file'], ['/seller/profile/cover-images', 'files'], ['/seller/profile/menu-images', 'files']]) {
        const up = await callForm('POST', url, { as: s.as, form: photo(field) });
        assert.ok(up.status < 300, `${url} ${JSON.stringify(up.body)}`);
        assertLive(await s.row());
    }
    const row = await s.row();
    assert.equal(row.sellerName, 'Renamed Store');
    assert.equal(row.coverImages.length, 1);
    assert.equal(row.menuImages.length, 1);
    const logs = await db.collection('audit_logs').find({ 'target.id': String(s.id), action: 'seller.profile_updated' }).toArray();
    assert.equal(logs.length, 4);
    assert.equal(logs[0].before.sellerName, before);
    assert.equal(logs[0].after.sellerName, 'Renamed Store');
    assert.equal(logs[0].actor.roleName, 'Seller');
});

test('saving the same values reports nothing', async () => {
    const s = await store();
    await call('PATCH', '/seller/profile', { as: s.as, body: { accountNumber: '111122223333', ownerName: 'Owner' } });
    assertLive(await s.row());
    assert.equal((await s.row()).kyc.bank.status, 'verified');
    assert.equal(await db.collection('audit_logs').countDocuments({ 'target.id': String(s.id) }), 0);
});

test('a rejected document tells the live store why; the store stays live', async () => {
    const s = await store();
    await call('PATCH', '/seller/profile', { as: s.as, body: { accountNumber: '999988887777' } });
    const res = await call('PATCH', `/admin/kyc/sellers/${s.id}/documents/bank`, { as: admin, body: { decision: 'rejected', reason: 'Name does not match' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assertLive(await s.row());
    const note = await db.collection('notifications').findOne({ ownerId: s.id, category: 'document_rejected' });
    assert.match(note.message, /Name does not match/);
});

test('the admin sees on a withdrawal that the bank details are unchecked', async () => {
    const s = await store();
    await call('PATCH', '/seller/profile', { as: s.as, body: { accountNumber: '999988887777' } });
    await db.collection(mongoose.model('SellerWithdrawal').collection.name).insertOne({ sellerId: s.id, amount: 20, status: 'pending', createdAt: new Date() });
    const res = await call('GET', `/admin/withdrawals?sellerId=${s.id}`, { as: admin });
    assert.equal(res.body.data.requests[0].sellerBankDetails.checkStatus, 'pending');
});

test('stores that are not live are still submitted for approval', async () => {
    const rejected = await store({ status: 'rejected', accountStatus: 'rejected', rejectionReason: 'Blurred PAN', approvedAt: null });
    await call('PATCH', '/seller/profile', { as: rejected.as, body: { panImage: '/new-pan.jpg' } });
    const row = await rejected.row();
    assert.equal(row.status, 'pending');
    assert.equal(row.rejectionReason, undefined);
    const fresh = await store({ status: 'pending', accountStatus: 'pending', approvedAt: null });
    await callForm('POST', '/seller/profile/cover-images', { as: fresh.as, form: photo('files') });
    assert.equal((await fresh.row()).status, 'pending');
});
