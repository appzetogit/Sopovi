import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

// Phase 6: admin login security. An approver can't sign in without 2FA, five
// wrong passwords lock the account, devices are listed and can be signed out,
// refresh tokens are hashed and rotated, and a suspended officer is out on
// their next request.

process.env.RATE_LIMIT_ENABLED = 'false';
let app; // test helpers, loaded after the env is set
let totp;
let db;
const STRONG = 'Str0ng!Pass-' + Date.now();
const ids = {};
const sessions = {}; // who -> { accessToken, refreshToken, secret }
let roleIds = {};

const call = (...a) => app.call(...a);
const login = (email, password = STRONG) => call('POST', '/auth/admin/login', { body: { email, password } });
const codeFor = (secret, offsetSteps = 0) => totp.totpAt(secret, Date.now() + offsetSteps * 30000);

/** Full sign-in including 2FA (setting it up the first time). */
async function signIn(who, email, password = STRONG) {
    const first = await login(email, password);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const d = first.body.data;
    if (d.twoFactorSetupRequired) {
        const res = await call('POST', '/auth/admin/login/2fa-setup', { body: { challengeToken: d.challengeToken, code: codeFor(d.secret) } });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        sessions[who] = { ...res.body.data, secret: d.secret };
    } else if (d.twoFactorRequired) {
        // Each sign-in needs a fresh time step; use the next one (allowed drift).
        const s = sessions[who]?.secret;
        const res = await call('POST', '/auth/admin/login/2fa', { body: { challengeToken: d.challengeToken, code: codeFor(s, 1) } });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        sessions[who] = { ...res.body.data, secret: s };
    } else {
        sessions[who] = { ...d };
    }
    return sessions[who];
}

const as = (token) => ({ as: token });

before(async () => {
    app = await import('./helpers/app.js');
    totp = await import('../src/core/admin/totp.js');
    db = await app.startApp();
    const { Admin } = await import('../src/core/admin/admin.model.js');
    const { migrateAdminsToRoles } = await import('../src/core/admin/staff.service.js');
    const { clearRoleCache } = await import('../src/core/admin/adminAccess.js');
    const owner = await Admin.create({ name: 'Owner', email: 'owner@sec.example', password: STRONG, role: 'ADMIN', adminType: 'super_admin' });
    ids.owner = owner._id;
    await migrateAdminsToRoles();
    clearRoleCache();
    const ownerToken = app.tokenFor('ADMIN', owner._id, { adminType: 'super_admin', sessionEpoch: 0 });
    const roles = await call('GET', '/admin/roles', as(ownerToken));
    for (const r of roles.body.data.items) roleIds[r.slug] = r._id;
    for (const [who, slug] of [['ops', 'ops_lead'], ['kyc', 'onboarding_kyc_executive'], ['kyc2', 'onboarding_kyc_executive']]) {
        const res = await call('POST', '/admin/sub-admins', {
            ...as(ownerToken), body: { name: who, email: `${who}@sec.example`, password: STRONG, roleId: roleIds[slug] },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        ids[who] = res.body.data.subAdmin._id;
    }
});

after(() => app.stopApp());

test('the owner must set up 2FA before the first sign-in completes', async () => {
    let first = await login('owner@sec.example');
    assert.equal(first.status, 200);
    assert.equal(first.body.data.twoFactorSetupRequired, true);
    assert.ok(!first.body.data.accessToken, 'no tokens before 2FA');
    assert.match(first.body.data.otpauthUrl, /^otpauth:\/\/totp\//);

    // Signing in again before finishing shows the same key, so the entry on the phone still works.
    const again = await login('owner@sec.example');
    assert.equal(again.body.data.secret, first.body.data.secret);
    // After an hour, or once sessions are ended (password change), the key is new.
    const setOwner = (set) => db.collection('admins').updateOne({ _id: ids.owner }, { $set: set });
    await setOwner({ 'security.twoFactorPendingAt': new Date(Date.now() - 61 * 60 * 1000) });
    const later = await login('owner@sec.example');
    assert.notEqual(later.body.data.secret, first.body.data.secret);
    const { sessionEpoch = 0 } = await db.collection('admins').findOne({ _id: ids.owner });
    await setOwner({ sessionEpoch: sessionEpoch + 1 });
    first = await login('owner@sec.example');
    assert.notEqual(first.body.data.secret, later.body.data.secret);

    const wrong = await call('POST', '/auth/admin/login/2fa-setup', { body: { challengeToken: first.body.data.challengeToken, code: '000000' } });
    assert.equal(wrong.status, 401);
    const ok = await call('POST', '/auth/admin/login/2fa-setup', {
        body: { challengeToken: first.body.data.challengeToken, code: codeFor(first.body.data.secret) },
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.data.accessToken && ok.body.data.refreshToken);
    assert.equal(ok.body.data.backupCodes.length, 10);
    sessions.owner = { ...ok.body.data, secret: first.body.data.secret };

    const raw = await db.collection('admins').findOne({ _id: ids.owner });
    assert.equal(raw.security.twoFactorEnabled, true);
    assert.ok(!raw.security.twoFactorSecret.includes(first.body.data.secret), 'secret is stored sealed');
    assert.ok(!raw.security.backupCodes.includes(ok.body.data.backupCodes[0]), 'backup codes are stored hashed');
});

test('afterwards every sign-in asks for a code; a backup code works once', async () => {
    const first = await login('owner@sec.example');
    assert.equal(first.body.data.twoFactorRequired, true);
    const bad = await call('POST', '/auth/admin/login/2fa', { body: { challengeToken: first.body.data.challengeToken, code: '123456' } });
    assert.equal(bad.status, 401);
    const backup = sessions.owner.backupCodes[0];
    const ok = await call('POST', '/auth/admin/login/2fa', { body: { challengeToken: first.body.data.challengeToken, code: backup } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.usedBackupCode, true);
    const again = await login('owner@sec.example');
    const reused = await call('POST', '/auth/admin/login/2fa', { body: { challengeToken: again.body.data.challengeToken, code: backup } });
    assert.equal(reused.status, 401, 'a backup code works only once');
    await db.collection('admins').updateOne({ _id: ids.owner }, { $set: { 'security.failedLogins': 0 } });
});

test('an approver (ops lead) cannot sign in without 2FA; an executive without approve rights can', async () => {
    const ops = await login('ops@sec.example');
    assert.equal(ops.body.data.twoFactorSetupRequired, true);
    assert.ok(!ops.body.data.accessToken);
    const kyc = await login('kyc@sec.example');
    assert.equal(kyc.status, 200);
    assert.ok(kyc.body.data.accessToken, 'no 2FA needed for a role without approve');
});

test('the owner can make 2FA compulsory for everyone', async () => {
    const res = await call('PUT', '/admin/security/settings', { ...as(sessions.owner.accessToken), body: { require2faForAll: true } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { clearSecuritySettingsCache } = await import('../src/core/admin/adminSecurity.service.js');
    clearSecuritySettingsCache();
    assert.equal((await login('kyc@sec.example')).body.data.twoFactorSetupRequired, true);
    await call('PUT', '/admin/security/settings', { ...as(sessions.owner.accessToken), body: { require2faForAll: false } });
    clearSecuritySettingsCache();
    // Only the owner may change it.
    const kyc = await login('kyc2@sec.example');
    const denied = await call('PUT', '/admin/security/settings', { ...as(kyc.body.data.accessToken), body: { require2faForAll: false } });
    assert.equal(denied.status, 403);
});

test('the owner can switch compulsory 2FA off and on again', async () => {
    const { clearSecuritySettingsCache } = await import('../src/core/admin/adminSecurity.service.js');
    const set = async (body) => {
        const res = await call('PUT', '/admin/security/settings', { ...as(sessions.owner.accessToken), body });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        clearSecuritySettingsCache();
        return res.body.data;
    };
    assert.equal((await set({ require2fa: false })).require2fa, false);
    // Off: an approver signs in with only a password, and 2FA is optional for the owner too.
    const ops = await login('ops@sec.example');
    assert.equal(ops.status, 200);
    assert.ok(ops.body.data.accessToken, 'no 2FA forced when the switch is off');
    const mine = await call('GET', '/admin/security', as(sessions.owner.accessToken));
    assert.equal(mine.body.data.twoFactorRequired, false);
    assert.equal(mine.body.data.settings.require2fa, false);
    // "All staff" means nothing while the switch is off.
    await set({ require2faForAll: true });
    assert.ok((await login('kyc@sec.example')).body.data.accessToken);
    await set({ require2faForAll: false });
    // On again: approvers must set it up.
    assert.equal((await set({ require2fa: true })).require2fa, true);
    assert.equal((await login('ops@sec.example')).body.data.twoFactorSetupRequired, true);
    // Only the owner may flip it.
    const kyc = await login('kyc2@sec.example');
    assert.equal((await call('PUT', '/admin/security/settings', { ...as(kyc.body.data.accessToken), body: { require2fa: false } })).status, 403);
});

test('five wrong passwords lock the account for 15 minutes and alert the owner', async () => {
    for (let i = 0; i < 4; i += 1) assert.equal((await login('kyc2@sec.example', 'Wrong!Pass1')).status, 401);
    const fifth = await login('kyc2@sec.example', 'Wrong!Pass1');
    assert.equal(fifth.status, 423, JSON.stringify(fifth.body));
    const right = await login('kyc2@sec.example');
    assert.equal(right.status, 423, 'even the right password is refused while locked');
    assert.match(right.body.message, /Try again in 1[45] minute/);

    const alerts = await call('GET', '/admin/security/alerts', as(sessions.owner.accessToken));
    assert.equal(alerts.status, 200);
    assert.ok(alerts.body.data.items.some((a) => a.action === 'admin.locked' && String(a.target?.id) === String(ids.kyc2)));
    const exec = (await login('kyc@sec.example')).body.data;
    assert.equal((await call('GET', '/admin/security/alerts', as(exec.accessToken))).status, 403, 'alerts are for the owner only');

    // When the lock runs out, the right password works and the counter starts again.
    await db.collection('admins').updateOne({ _id: new mongoose.Types.ObjectId(ids.kyc2) }, { $set: { 'security.lockedUntil': new Date(Date.now() - 1000) } });
    assert.equal((await login('kyc2@sec.example')).status, 200);
});

test('devices are listed; signing out the others ends them on their next request', async () => {
    const a = (await login('kyc@sec.example')).body.data;
    const b = (await login('kyc@sec.example')).body.data;
    const mine = await call('GET', '/admin/security', as(a.accessToken));
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    assert.ok(mine.body.data.sessions.length >= 2);
    assert.equal(mine.body.data.sessions.filter((s) => s.current).length, 1);

    assert.equal((await call('POST', '/admin/security/sessions/end-others', as(a.accessToken))).status, 200);
    assert.equal((await call('GET', '/admin/security', as(b.accessToken))).status, 401, 'other device is out at once');
    assert.equal((await call('POST', '/auth/refresh-token', { body: { refreshToken: b.refreshToken } })).status, 401);
    assert.equal((await call('GET', '/admin/security', as(a.accessToken))).status, 200, 'this device stays in');
    sessions.kyc = a;
});

test('refresh tokens are stored hashed and rotated; an old one coming back ends the session', async () => {
    const s = (await login('kyc@sec.example')).body.data;
    const row = await db.collection('admin_sessions').findOne({ refreshHash: totp.sha256(s.refreshToken) });
    assert.ok(row, 'stored as a hash');
    assert.equal(await db.collection('admin_sessions').countDocuments({ refreshHash: s.refreshToken }), 0);

    const r1 = await call('POST', '/auth/refresh-token', { body: { refreshToken: s.refreshToken } });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.notEqual(r1.body.data.refreshToken, s.refreshToken, 'rotated');

    // After the short grace period, the old token is treated as stolen.
    await db.collection('admin_sessions').updateOne({ sid: row.sid }, { $set: { rotatedAt: new Date(Date.now() - 5 * 60000) } });
    const reuse = await call('POST', '/auth/refresh-token', { body: { refreshToken: s.refreshToken } });
    assert.equal(reuse.status, 401);
    const after = await db.collection('admin_sessions').findOne({ sid: row.sid });
    assert.equal(after.revokedReason, 'refresh_reuse');
    assert.equal((await call('POST', '/auth/refresh-token', { body: { refreshToken: r1.body.data.refreshToken } })).status, 401);
});

test('a suspended officer is signed out on their very next request', async () => {
    const s = (await login('kyc@sec.example')).body.data;
    assert.equal((await call('GET', '/admin/security', as(s.accessToken))).status, 200);
    const off = await call('PATCH', `/admin/sub-admins/${ids.kyc}/status`, { ...as(sessions.owner.accessToken), body: { isActive: false } });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal((await call('GET', '/admin/security', as(s.accessToken))).status, 401);
    assert.equal((await call('POST', '/auth/refresh-token', { body: { refreshToken: s.refreshToken } })).status, 401);
    await call('PATCH', `/admin/sub-admins/${ids.kyc}/status`, { ...as(sessions.owner.accessToken), body: { isActive: true } });
});

test('the owner can sign a staff member out everywhere and reset their 2FA', async () => {
    const s = (await login('kyc@sec.example')).body.data;
    const list = await call('GET', `/admin/sub-admins/${ids.kyc}/sessions`, as(sessions.owner.accessToken));
    assert.equal(list.status, 200);
    assert.ok(list.body.data.sessions.length >= 1);
    assert.equal((await call('POST', `/admin/sub-admins/${ids.kyc}/force-logout`, as(sessions.owner.accessToken))).status, 200);
    assert.equal((await call('GET', '/admin/security', as(s.accessToken))).status, 401);
    // The ops lead's 2FA, reset by the owner: they must set it up again.
    await db.collection('admins').updateOne({ _id: new mongoose.Types.ObjectId(ids.ops) }, { $set: { 'security.twoFactorEnabled': true } });
    assert.equal((await call('POST', `/admin/sub-admins/${ids.ops}/reset-2fa`, as(sessions.owner.accessToken))).status, 200);
    assert.equal((await login('ops@sec.example')).body.data.twoFactorSetupRequired, true);
});

test('a weak password signs in but must be changed before anything else', async () => {
    const { Admin } = await import('../src/core/admin/admin.model.js');
    await Admin.create({ name: 'Old', email: 'weak@sec.example', password: 'password', role: 'ADMIN', adminType: 'sub_admin', roleId: roleIds.onboarding_kyc_executive });
    const s = await login('weak@sec.example', 'password');
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.data.user.mustChangePassword, true);
    const blocked = await call('GET', '/admin/sellers', as(s.body.data.accessToken));
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.data.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal((await call('GET', '/admin/security', as(s.body.data.accessToken))).status, 200, 'security page still opens');

    const changed = await call('POST', '/auth/admin/change-password', {
        ...as(s.body.data.accessToken), body: { currentPassword: 'password', newPassword: STRONG },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const again = (await login('weak@sec.example')).body.data;
    assert.equal(again.user.mustChangePassword, false);
    assert.equal((await call('GET', '/admin/sellers', as(again.accessToken))).status, 200);
});

test('an admin saved with old service names (quick, shop) can still change the password', async () => {
    const { Admin } = await import('../src/core/admin/admin.model.js');
    const a = await Admin.create({ name: 'Legacy', email: 'legacy@sec.example', password: 'password', role: 'ADMIN', adminType: 'sub_admin', roleId: roleIds.onboarding_kyc_executive });
    await Admin.collection.updateOne({ _id: a._id }, { $set: { servicesAccess: ['quick', 'shop'] } });
    const s = await login('legacy@sec.example', 'password');
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const changed = await call('POST', '/auth/admin/change-password', {
        ...as(s.body.data.accessToken), body: { currentPassword: 'password', newPassword: STRONG },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const saved = await Admin.collection.findOne({ _id: a._id });
    assert.deepEqual(saved.servicesAccess, ['quickCommerce', 'commerce']);
    const again = (await login('legacy@sec.example')).body.data;
    assert.equal(again.user.mustChangePassword, false);
    assert.equal((await call('GET', '/admin/sellers', as(again.accessToken))).status, 200);
});

test('the owner sets a staff password: it works at once, the old one and old sessions stop', async () => {
    const owner = sessions.owner.accessToken;
    const id = ids.kyc2;
    const path = `/admin/sub-admins/${id}/password`;
    const NEW = 'N3w!Pass-' + Date.now();
    await db.collection('admins').updateOne({ _id: new mongoose.Types.ObjectId(id) }, {
        $set: { isActive: true, 'security.twoFactorEnabled': false, 'security.failedLogins': 4, 'security.lockedUntil': new Date(Date.now() + 600000) },
    });

    // Only the owner, only a strong password, never their own or another owner's.
    const opsToken = app.tokenFor('ADMIN', ids.ops, { adminType: 'sub_admin', sessionEpoch: (await db.collection('admins').findOne({ _id: new mongoose.Types.ObjectId(ids.ops) })).sessionEpoch || 0 });
    assert.equal((await call('POST', path, { ...as(opsToken), body: { password: NEW } })).status, 403);
    assert.equal((await call('POST', path, { ...as(owner), body: { password: 'weak' } })).status, 400);
    assert.equal((await call('POST', `/admin/sub-admins/${ids.owner}/password`, { ...as(owner), body: { password: NEW } })).status, 400);

    const before = await db.collection('admins').findOne({ _id: new mongoose.Types.ObjectId(id) });
    const oldToken = app.tokenFor('ADMIN', id, { adminType: 'sub_admin', sessionEpoch: before.sessionEpoch || 0 });
    const res = await call('POST', path, { ...as(owner), body: { password: NEW, mustChange: false } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(!JSON.stringify(res.body).includes(NEW), 'the password is not sent back');
    assert.equal((await call('GET', '/admin/security', as(oldToken))).status, 401, 'signed out');

    const saved = await db.collection('admins').findOne({ _id: new mongoose.Types.ObjectId(id) });
    assert.match(saved.password, /^\$2[aby]\$/, 'stored as a hash only');
    assert.equal(saved.security.lockedUntil, null);
    assert.notEqual((await login('kyc2@sec.example', STRONG)).status, 200, 'the old password stopped working');
    const s = await login('kyc2@sec.example', NEW);
    assert.equal(s.status, 200, JSON.stringify(s.body));

    const entry = await db.collection('audit_logs').findOne({ action: 'staff.password_set', 'target.id': String(id) });
    assert.ok(entry, 'in the activity log');
    assert.ok(!JSON.stringify(entry).includes(NEW) && !JSON.stringify(entry).includes('$2'), 'without the password or its hash');

    // By default they must choose their own next time.
    await call('POST', path, { ...as(owner), body: { password: NEW } });
    assert.equal((await db.collection('admins').findOne({ _id: new mongoose.Types.ObjectId(id) })).security.mustChangePassword, true);
});
