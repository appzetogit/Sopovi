import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call } from './helpers/app.js';
import { migrateAdminsToRoles } from '../src/core/admin/staff.service.js';
import { clearRoleCache } from '../src/core/admin/adminAccess.js';
import { isValidAadhaar, maskAadhaar } from '../src/core/kyc/aadhaar.js';

// Seller onboarding: Aadhaar is a required KYC document. The number is
// checksum-checked on entry; an admin verifies it against the front and back
// photos; a store can't be activated until it is verified.

const VALID = '234567890124';
let db;
const tokens = {};
let seq = 0;
const phone = () => `93${String(Date.now()).slice(-6)}${String(seq++).padStart(2, '0')}`;

const register = (fields) => call('POST', '/seller/register', {
    body: { sellerName: `Aadhaar Store ${seq}`, ownerName: 'Owner', ownerPhone: phone(), channels: 'shop', pincode: '560001', ...fields },
});
const kyc = (id) => call('GET', `/admin/kyc/sellers/${id}`, { as: tokens.kyc });
const review = (id, doc, decision, reason) => call('PATCH', `/admin/kyc/sellers/${id}/documents/${doc}`, { as: tokens.kyc, body: { decision, reason } });
const move = (who, id, action, reason) => call('POST', `/admin/kyc/sellers/${id}/status`, { as: tokens[who], body: { action, reason } });

before(async () => {
    db = await startApp();
    const ownerId = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({ _id: ownerId, name: 'Owner', email: 'aad_owner@example.com', password: 'x', role: 'ADMIN', adminType: 'super_admin', isActive: true, isDeleted: false });
    await migrateAdminsToRoles();
    clearRoleCache();
    tokens.owner = tokenFor('ADMIN', ownerId, { adminType: 'super_admin', sessionEpoch: 0 });
    const roles = await call('GET', '/admin/roles', { as: tokens.owner });
    const roleIds = Object.fromEntries(roles.body.data.items.map((r) => [r.slug, r._id]));
    for (const [who, slug] of [['ops', 'ops_lead'], ['kyc', 'onboarding_kyc_executive']]) {
        const res = await call('POST', '/admin/sub-admins', { as: tokens.owner, body: { name: who, email: `aad_${who}@example.com`, password: 'Str0ng!Pass-1x', roleId: roleIds[slug] } });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        tokens[who] = tokenFor('ADMIN', res.body.data.subAdmin._id, { adminType: 'sub_admin', sessionEpoch: 0 });
    }
});

after(stopApp);

test('the Aadhaar check catches typos', () => {
    assert.equal(isValidAadhaar(VALID), true);
    assert.equal(isValidAadhaar('2345 6789 0124'), true, 'spaces allowed');
    assert.equal(isValidAadhaar('234567890125'), false, 'wrong check digit');
    assert.equal(isValidAadhaar('123456789012'), false, 'cannot start with 1');
    assert.equal(isValidAadhaar('23456789012'), false, '11 digits');
    assert.equal(maskAadhaar(VALID), 'XXXX XXXX 0124');
});

test('registration takes the Aadhaar number and refuses a wrong one', async () => {
    const bad = await register({ aadhaarNumber: '234567890125' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /Aadhaar/);

    const res = await register({ aadhaarNumber: '2345 6789 0124', nameOnAadhaar: 'Owner', aadhaarFrontImage: 'https://files.example/af.jpg', aadhaarBackImage: 'https://files.example/ab.jpg' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const raw = await db.collection('sellers').findOne({ _id: new mongoose.Types.ObjectId(res.body.data._id || res.body.data.seller?._id) });
    assert.equal(raw.aadhaarNumber, VALID, 'stored as 12 digits');
    assert.equal(raw.aadhaarFrontImage, 'https://files.example/af.jpg');
});

test('Aadhaar is a required document: the store cannot be activated until an admin verifies it', async () => {
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const s = await Seller.create({
        sellerName: 'No Aadhaar Yet', ownerName: 'O', ownerPhone: phone(), status: 'pending',
        panNumber: 'ABCDE1234F', panImage: 'https://files.example/pan.jpg',
        accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountHolderName: 'O',
    });
    const id = String(s._id);
    const view = await kyc(id);
    assert.equal(view.status, 200, JSON.stringify(view.body));
    const doc = view.body.data.documents.find((d) => d.key === 'aadhaar');
    assert.ok(doc, 'listed');
    assert.equal(doc.label, 'Aadhaar card');
    assert.equal(doc.required, true);
    assert.equal(doc.present, false);

    assert.equal((await review(id, 'pan', 'verified')).status, 200);
    assert.equal((await review(id, 'bank', 'verified')).status, 200);
    let res = await move('ops', id, 'activate');
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Aadhaar card/);

    // The seller adds it from their profile; the admin rejects a blurry back photo.
    const seller = tokenFor('SELLER', id);
    const badNum = await call('PATCH', '/seller/profile', { as: seller, body: { aadhaarNumber: '111111111111' } });
    assert.equal(badNum.status, 400);
    res = await call('PATCH', '/seller/profile', { as: seller, body: { aadhaarNumber: VALID, aadhaarFrontImage: 'https://files.example/f.jpg', aadhaarBackImage: 'https://files.example/b.jpg' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await kyc(id)).body.data.documents.find((d) => d.key === 'aadhaar').status, 'pending');

    assert.equal((await review(id, 'aadhaar', 'rejected', 'Back photo is blurry')).status, 200);
    assert.equal((await move('kyc', id, 'request_reupload', 'Please upload a clear Aadhaar back photo')).status, 200);
    const own = await call('GET', '/seller/kyc', { as: seller });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual(own.body.data.toFix.map((d) => d.key), ['aadhaar']);
    assert.equal(own.body.data.toFix[0].reason, 'Back photo is blurry');

    // New photo → pending again → verified → can be activated.
    await call('PATCH', '/seller/profile', { as: seller, body: { aadhaarBackImage: 'https://files.example/b2.jpg' } });
    assert.equal((await kyc(id)).body.data.documents.find((d) => d.key === 'aadhaar').status, 'pending');
    assert.equal((await review(id, 'aadhaar', 'verified')).status, 200);
    res = await move('ops', id, 'activate');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await db.collection('sellers').findOne({ _id: s._id })).accountStatus, 'active');
});

test('an admin can enter the Aadhaar when creating or editing a store; a wrong number is refused', async () => {
    const created = await call('POST', '/admin/sellers', {
        as: tokens.owner,
        body: { sellerName: 'Admin Made', ownerName: 'O', ownerPhone: phone(), primaryContactNumber: phone(), sellIn: ['shop'], location: { addressLine1: '1 Road', pincode: '560001' }, aadhaarNumber: '234567890125' },
    });
    assert.equal(created.status, 400);
    assert.match(created.body.message, /Aadhaar/);
});
