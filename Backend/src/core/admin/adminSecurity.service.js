import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import ms from 'ms';
import mongoose from 'mongoose';
import { config } from '../../config/env.js';
import { Admin } from './admin.model.js';
import { AdminSession } from './adminSession.model.js';
import { RefreshToken } from '../refreshTokens/refreshToken.model.js';
import { loadAdminAccess, hasPermission } from './adminAccess.js';
import { revokeAdminSessions, isAdminSessionLive, ADMIN_SESSION_REVOKED_MESSAGE } from './adminSession.js';
import { adminPasswordProblems, assertStrongAdminPassword } from './adminPassword.js';
import { recordAudit, audited } from '../audit/audit.service.js';
import { getAuditContext, setAuditActor } from '../audit/auditContext.js';
import { signAccessToken, signRefreshToken } from '../auth/token.util.js';
import { AuthError, ForbiddenError, LockedError, NotFoundError, ValidationError } from '../auth/errors.js';
import {
    generateTotpSecret, verifyTotp, otpauthUrl, sealSecret, openSecret, sha256,
    generateBackupCodes, normalizeBackupCode,
} from './totp.js';

// Phase 6: admin login security.
//  - 2FA (authenticator app) compulsory for the owner and anyone who can approve;
//    the owner can make it compulsory for everyone.
//  - 5 wrong passwords (or codes) lock the account for 15 minutes; owner alerted.
//  - One session row per device; refresh tokens hashed and rotated.
//  - A weak password gets a forced change on next login.

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;
const CHALLENGE_TTL = '10m';
const PENDING_SETUP_MS = 60 * 60 * 1000;
const REFRESH_GRACE_MS = 60 * 1000;
const LAST_SEEN_EVERY_MS = 5 * 60 * 1000;
const SECRET_FIELDS = '+security.twoFactorSecret +security.twoFactorPendingSecret +security.twoFactorLastStep +security.backupCodes';

/* ---------------- Settings ---------------- */

const settingsSchema = new mongoose.Schema(
    {
        key: { type: String, default: 'default', unique: true },
        // Master switch: when off, 2FA is optional for everyone (each admin may still turn it on).
        require2fa: { type: Boolean, default: true },
        require2faForAll: { type: Boolean, default: false },
        updatedById: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    },
    { collection: 'admin_security_settings', timestamps: true }
);
const AdminSecuritySettings = mongoose.models.AdminSecuritySettings || mongoose.model('AdminSecuritySettings', settingsSchema);

let settingsCache = null;
export const clearSecuritySettingsCache = () => { settingsCache = null; };
export async function getSecuritySettings() {
    if (settingsCache && settingsCache.at > Date.now() - 30_000) return settingsCache.value;
    const doc = await AdminSecuritySettings.findOne({ key: 'default' }).lean();
    const value = { require2fa: doc?.require2fa !== false, require2faForAll: Boolean(doc?.require2faForAll) };
    settingsCache = { at: Date.now(), value };
    return value;
}

async function updateSecuritySettings__impl(actor, body = {}) {
    if (!actor?.isOwner) throw new ForbiddenError('Only the owner can change login security rules');
    const set = { updatedById: actor._id };
    if (body.require2fa !== undefined) set.require2fa = Boolean(body.require2fa);
    if (body.require2faForAll !== undefined) set.require2faForAll = Boolean(body.require2faForAll);
    await AdminSecuritySettings.updateOne({ key: 'default' }, { $set: set }, { upsert: true });
    clearSecuritySettingsCache();
    return getSecuritySettings();
}
export const updateSecuritySettings = audited(updateSecuritySettings__impl, {
    action: 'security.settings_change', section: 'system_settings', targetType: 'settings',
    idArg: () => 'admin_security', load: () => AdminSecuritySettings.findOne({ key: 'default' }).lean(), label: () => 'Login security',
});

/**
 * Who must use 2FA. With the owner's master switch on (the default): the owner,
 * anyone who can approve something, and everyone when "all staff" is on.
 * With it off: nobody is forced; each admin chooses for themselves.
 */
export const canApproveAnything = (access) =>
    Object.values(access?.effectivePermissions || {}).some((acts) => Array.isArray(acts) && acts.includes('approve'));

export async function twoFactorRequiredFor(access) {
    if (!access) return false;
    const settings = await getSecuritySettings();
    if (!settings.require2fa) return false;
    if (access.isOwner || canApproveAnything(access)) return true;
    return settings.require2faForAll;
}

/* ---------------- Sessions ---------------- */

const requestMeta = () => {
    const ctx = getAuditContext();
    return { ip: ctx?.ip || '', device: String(ctx?.userAgent || '').slice(0, 300) };
};

const userView = (admin, access) => {
    const obj = typeof admin.toObject === 'function' ? admin.toObject() : { ...admin };
    delete obj.password;
    if (obj.security) {
        delete obj.security.twoFactorSecret;
        delete obj.security.twoFactorPendingSecret;
        delete obj.security.twoFactorLastStep;
        delete obj.security.backupCodes;
    }
    return {
        ...obj,
        // Same shape the admin panel has always received (auth.service adminAccessSummary).
        effectivePermissions: access?.effectivePermissions || {},
        isOwner: Boolean(access?.isOwner),
        adminRole: access?.role || null,
        adminLevel: access?.level ?? null,
        logScope: access?.logScope || 'own',
        canCreateStaff: Boolean(access?.canCreateStaff),
        mustChangePassword: Boolean(obj.security?.mustChangePassword),
        twoFactorEnabled: Boolean(obj.security?.twoFactorEnabled),
    };
};

/** Creates a device session and its tokens. */
export async function startAdminSession(adminId, { auditAction = 'admin.login' } = {}) {
    const admin = await Admin.findById(adminId);
    const access = await loadAdminAccess(adminId);
    if (!admin || !access || !isAdminSessionLive(admin, undefined)) throw new AuthError('Admin account is inactive');
    setAuditActor(access);
    const sid = crypto.randomUUID();
    const payload = {
        userId: String(admin._id),
        role: admin.role,
        adminType: admin.adminType || 'super_admin',
        sessionEpoch: Number(admin.sessionEpoch) || 0,
        sid,
    };
    const accessToken = signAccessToken(payload);
    const refreshToken = signRefreshToken(payload);
    const { ip, device } = requestMeta();
    await AdminSession.create({
        adminId: admin._id, sid, refreshHash: sha256(refreshToken), ip, device,
        lastSeenAt: new Date(), expiresAt: new Date(Date.now() + ms(config.jwtRefreshExpiresIn || '7d')),
    });
    if (auditAction) {
        await recordAudit({
            action: auditAction, section: 'staff_management', targetType: 'staff',
            targetId: admin._id, targetLabel: admin.name || admin.email,
            ...(ip ? { message: `Signed in from ${ip}` } : {}),
        });
    }
    return { accessToken, refreshToken, user: userView(admin, access) };
}

/** Auth middleware: is this device session still live? Also stamps last seen. */
export async function isAdminDeviceSessionLive(sid) {
    if (!sid) return true; // tokens from before sessions existed
    const s = await AdminSession.findOne({ sid }).select('revokedAt lastSeenAt expiresAt').lean();
    if (!s || s.revokedAt || (s.expiresAt && s.expiresAt < new Date())) return false;
    if (!s.lastSeenAt || Date.now() - new Date(s.lastSeenAt).getTime() > LAST_SEEN_EVERY_MS) {
        AdminSession.updateOne({ sid }, { $set: { lastSeenAt: new Date() } }).catch(() => {});
    }
    return true;
}

/** Refresh for admins: the token must match the stored hash, and is replaced. */
export async function refreshAdminSession(token, payload) {
    const admin = await Admin.findById(payload.userId).select('adminType isActive isDeleted sessionEpoch role').lean();
    if (!isAdminSessionLive(admin, payload.sessionEpoch)) {
        if (payload.sid) await AdminSession.updateOne({ sid: payload.sid }, { $set: { revokedAt: new Date(), revokedReason: 'account' } });
        await RefreshToken.deleteOne({ token });
        throw new AuthError(ADMIN_SESSION_REVOKED_MESSAGE);
    }

    // A token from before device sessions: move it into one (and drop the plain-text copy).
    if (!payload.sid) {
        const stored = await RefreshToken.findOneAndDelete({ token });
        if (!stored) throw new AuthError('Invalid refresh token');
        const { accessToken, refreshToken } = await startAdminSession(admin._id, { auditAction: null });
        return { accessToken, refreshToken };
    }

    const hash = sha256(token);
    const session = await AdminSession.findOne({ sid: payload.sid }).lean();
    if (!session || session.revokedAt) throw new AuthError(ADMIN_SESSION_REVOKED_MESSAGE);
    const current = session.refreshHash === hash;
    const inGrace = session.prevRefreshHash === hash && session.rotatedAt && Date.now() - new Date(session.rotatedAt).getTime() < REFRESH_GRACE_MS;
    if (!current && !inGrace) {
        // An old refresh token came back: someone may have copied it. End the session.
        await AdminSession.updateOne({ sid: payload.sid }, { $set: { revokedAt: new Date(), revokedReason: 'refresh_reuse' } });
        await recordAudit({
            action: 'admin.session_reuse', section: 'staff_management', targetType: 'staff',
            targetId: admin._id, outcome: 'failure', message: 'An old refresh token was used again; the session was ended',
            actor: { id: admin._id, type: 'admin' },
        });
        throw new AuthError(ADMIN_SESSION_REVOKED_MESSAGE);
    }
    const claims = {
        userId: String(admin._id), role: admin.role, adminType: admin.adminType || 'super_admin',
        sessionEpoch: Number(admin.sessionEpoch) || 0, sid: payload.sid,
    };
    const accessToken = signAccessToken(claims);
    if (inGrace) {
        // The other tab already rotated; hand this one an access token only.
        return { accessToken, refreshToken: token };
    }
    const refreshToken = signRefreshToken(claims);
    await AdminSession.updateOne(
        { sid: payload.sid, refreshHash: hash },
        { $set: { refreshHash: sha256(refreshToken), prevRefreshHash: hash, rotatedAt: new Date(), lastSeenAt: new Date() } }
    );
    return { accessToken, refreshToken };
}

export async function endAdminSessionByToken(token) {
    try {
        const payload = jwt.verify(token, config.jwtRefreshSecret);
        if (payload?.role !== 'ADMIN' || !payload.sid) return false;
        await AdminSession.updateOne({ sid: payload.sid }, { $set: { revokedAt: new Date(), revokedReason: 'logout' } });
        return true;
    } catch {
        return false;
    }
}

export async function listMySessions(adminId, currentSid) {
    const rows = await AdminSession.find({ adminId, revokedAt: null, expiresAt: { $gt: new Date() } })
        .sort({ lastSeenAt: -1 })
        .select('sid device ip createdAt lastSeenAt')
        .lean();
    return rows.map((r) => ({
        id: r.sid, device: r.device, ip: r.ip, signedInAt: r.createdAt, lastSeenAt: r.lastSeenAt,
        current: Boolean(currentSid) && r.sid === currentSid,
    }));
}

async function endMySession__impl(actor, sid) {
    const res = await AdminSession.updateOne({ sid, adminId: actor._id, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: 'signed_out_by_self' } });
    if (!res.matchedCount) throw new NotFoundError('Session not found');
    return { ended: 1 };
}
export const endMySession = audited(endMySession__impl, {
    action: 'admin.session_end', section: 'staff_management', targetType: 'staff', idArg: (actor) => actor?._id, load: (id) => Admin.findById(id).select('name email').lean(), label: (d) => d?.name || d?.email,
});

async function endOtherSessions__impl(actor, currentSid) {
    const res = await AdminSession.updateMany(
        { adminId: actor._id, revokedAt: null, sid: { $ne: currentSid || '' } },
        { $set: { revokedAt: new Date(), revokedReason: 'signed_out_by_self' } }
    );
    await RefreshToken.deleteMany({ userId: actor._id });
    return { ended: res.modifiedCount || 0 };
}
export const endOtherSessions = audited(endOtherSessions__impl, {
    action: 'admin.sessions_end_others', section: 'staff_management', targetType: 'staff', idArg: (actor) => actor?._id, load: (id) => Admin.findById(id).select('name email').lean(), label: (d) => d?.name || d?.email,
});

/* ---------------- Lockout ---------------- */

const minutesLeft = (until) => Math.max(1, Math.ceil((new Date(until).getTime() - Date.now()) / 60000));

const assertNotLocked = (admin) => {
    const until = admin?.security?.lockedUntil;
    if (until && new Date(until) > new Date()) {
        throw new LockedError(`Too many wrong attempts. Try again in ${minutesLeft(until)} minute(s).`, { lockedUntil: until });
    }
};

/** Counts a wrong password or code; the 5th locks the account and alerts the owner. */
async function countFailure(admin, why) {
    const updated = await Admin.findOneAndUpdate(
        { _id: admin._id },
        { $inc: { 'security.failedLogins': 1 } },
        { new: true, projection: { 'security.failedLogins': 1, name: 1, email: 1 } }
    ).lean();
    const n = updated?.security?.failedLogins || 0;
    await recordAudit({
        action: 'admin.login_failed', section: 'staff_management', targetType: 'staff',
        targetId: admin._id, targetLabel: admin.name || admin.email, outcome: 'failure', message: why,
        actor: { id: admin._id, type: 'admin', name: admin.name || '', email: admin.email },
    });
    if (n >= MAX_FAILED_LOGINS) {
        const lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60000);
        await Admin.updateOne({ _id: admin._id }, { $set: { 'security.lockedUntil': lockedUntil, 'security.failedLogins': 0 } });
        // The owner sees these under Security alerts (and in the Activity Log).
        await recordAudit({
            action: 'admin.locked', section: 'staff_management', targetType: 'staff',
            targetId: admin._id, targetLabel: admin.name || admin.email, outcome: 'failure',
            message: `Locked for ${LOCK_MINUTES} minutes after ${MAX_FAILED_LOGINS} wrong attempts (${requestMeta().ip || 'unknown IP'})`,
            actor: { id: admin._id, type: 'admin', name: admin.name || '', email: admin.email },
        });
        throw new LockedError(`Too many wrong attempts. The account is locked for ${LOCK_MINUTES} minutes.`, { lockedUntil });
    }
    return MAX_FAILED_LOGINS - n;
}

const clearFailures = (adminId) =>
    Admin.updateOne({ _id: adminId }, { $set: { 'security.failedLogins': 0, 'security.lockedUntil': null } });

/* ---------------- Login ---------------- */

const signChallenge = (admin, purpose) =>
    jwt.sign({ purpose, userId: String(admin._id), sessionEpoch: Number(admin.sessionEpoch) || 0 }, config.jwtAccessSecret, { expiresIn: CHALLENGE_TTL });

const readChallenge = async (token, purpose) => {
    let p;
    try {
        p = jwt.verify(String(token || ''), config.jwtAccessSecret);
    } catch {
        throw new AuthError('This sign-in step has expired. Start again with your email and password.');
    }
    if (p?.purpose !== purpose) throw new AuthError('Invalid sign-in step');
    const admin = await Admin.findById(p.userId).select(SECRET_FIELDS);
    if (!admin || !isAdminSessionLive(admin, p.sessionEpoch)) throw new AuthError('Admin account is inactive');
    assertNotLocked(admin);
    return admin;
};

/**
 * The key for an unfinished 2FA setup. The same one is shown for an hour, so
 * signing in again doesn't make the entry already scanned on the phone useless.
 */
async function setupSecretFor(admin) {
    const s = admin.security || {};
    const epoch = Number(admin.sessionEpoch) || 0;
    const fresh = s.twoFactorPendingAt && Date.now() - new Date(s.twoFactorPendingAt).getTime() < PENDING_SETUP_MS;
    const current = fresh && s.twoFactorPendingEpoch === epoch ? openSecret(s.twoFactorPendingSecret) : null;
    if (current) return current;
    const secret = generateTotpSecret();
    await Admin.updateOne({ _id: admin._id }, {
        $set: {
            'security.twoFactorPendingSecret': sealSecret(secret),
            'security.twoFactorPendingAt': new Date(),
            'security.twoFactorPendingEpoch': epoch,
        },
    });
    return secret;
}

/**
 * Step 1: email and password. Returns tokens, or the 2FA step to do next.
 */
export async function adminPasswordLogin(email, password) {
    if (!email || !password) throw new ValidationError('Email and password are required');
    const admin = await Admin.findOne({ email }).select(SECRET_FIELDS);
    const fail = async (why) => {
        await recordAudit({
            action: 'admin.login_failed', section: 'staff_management', targetType: 'staff',
            targetId: admin?._id || '', targetLabel: String(email || '').slice(0, 120), outcome: 'failure', message: why,
            actor: admin ? { id: admin._id, type: 'admin', name: admin.name || '', email: admin.email } : { type: 'anonymous', email: String(email || '').slice(0, 120) },
        });
    };
    if (!admin) {
        await fail('Unknown email');
        throw new AuthError('Invalid credentials');
    }
    if (admin.isDeleted || admin.isActive === false) {
        await fail('Account inactive or deleted');
        throw new AuthError('Admin account is inactive');
    }
    assertNotLocked(admin);
    if (!(await admin.comparePassword(password))) {
        const left = await countFailure(admin, 'Wrong password');
        throw new AuthError(left <= 2 ? `Invalid credentials. ${left} attempt(s) left before the account is locked.` : 'Invalid credentials');
    }
    await clearFailures(admin._id);

    // A password that breaks today's rule must be changed right after signing in.
    if (adminPasswordProblems(password).length && !admin.security?.mustChangePassword) {
        await Admin.updateOne({ _id: admin._id }, { $set: { 'security.mustChangePassword': true } });
    }

    const access = await loadAdminAccess(admin._id);
    if (admin.security?.twoFactorEnabled) {
        return { twoFactorRequired: true, challengeToken: signChallenge(admin, 'admin_2fa') };
    }
    if (await twoFactorRequiredFor(access)) {
        const secret = await setupSecretFor(admin);
        return {
            twoFactorSetupRequired: true,
            challengeToken: signChallenge(admin, 'admin_2fa_setup'),
            secret,
            otpauthUrl: otpauthUrl({ secret, account: admin.email }),
        };
    }
    return startAdminSession(admin._id);
}

/** Checks a TOTP or one backup code; marks it used. */
async function checkSecondFactor(admin, code) {
    const secret = openSecret(admin.security?.twoFactorSecret);
    const step = verifyTotp(secret, code, { lastStep: admin.security?.twoFactorLastStep ?? null });
    if (step !== null) {
        await Admin.updateOne({ _id: admin._id }, { $set: { 'security.twoFactorLastStep': step } });
        return 'totp';
    }
    const backup = normalizeBackupCode(code);
    if (backup.length === 8) {
        const hash = sha256(backup);
        const res = await Admin.updateOne({ _id: admin._id, 'security.backupCodes': hash }, { $pull: { 'security.backupCodes': hash } });
        if (res.modifiedCount) return 'backup';
    }
    return null;
}

/** Step 2 for an admin who has 2FA on. */
export async function adminTwoFactorLogin(challengeToken, code) {
    const admin = await readChallenge(challengeToken, 'admin_2fa');
    const used = await checkSecondFactor(admin, code);
    if (!used) {
        await countFailure(admin, 'Wrong 2FA code');
        throw new AuthError('Wrong code. Check the time on your phone and try again.');
    }
    await clearFailures(admin._id);
    const result = await startAdminSession(admin._id);
    if (used === 'backup') result.usedBackupCode = true;
    return result;
}

/** Step 2 for an admin who must turn 2FA on before they can sign in. */
export async function adminTwoFactorSetupLogin(challengeToken, code) {
    const admin = await readChallenge(challengeToken, 'admin_2fa_setup');
    const pending = openSecret(admin.security?.twoFactorPendingSecret);
    if (!pending) throw new AuthError('This sign-in step has expired. Start again with your email and password.');
    const step = verifyTotp(pending, code);
    if (step === null) {
        await countFailure(admin, 'Wrong 2FA setup code');
        throw new AuthError('Wrong code. Scan the QR code again and enter the 6-digit code.');
    }
    const backupCodes = await enableTwoFactor(admin, pending, step);
    await clearFailures(admin._id);
    const result = await startAdminSession(admin._id);
    return { ...result, backupCodes };
}

async function enableTwoFactor(admin, secret, step) {
    const backupCodes = generateBackupCodes();
    await Admin.updateOne(
        { _id: admin._id },
        {
            $set: {
                'security.twoFactorEnabled': true,
                'security.twoFactorSecret': sealSecret(secret),
                'security.twoFactorPendingSecret': null,
                'security.twoFactorLastStep': step,
                'security.twoFactorEnabledAt': new Date(),
                'security.backupCodes': backupCodes.map((c) => sha256(normalizeBackupCode(c))),
            },
        }
    );
    await recordAudit({
        action: 'admin.2fa_enable', section: 'staff_management', targetType: 'staff',
        targetId: admin._id, targetLabel: admin.name || admin.email,
    });
    return backupCodes;
}

/* ---------------- My security page ---------------- */

export async function getMySecurity(actor, currentSid) {
    const admin = await Admin.findById(actor._id).select('+security.backupCodes').lean();
    return {
        twoFactorEnabled: Boolean(admin?.security?.twoFactorEnabled),
        twoFactorRequired: await twoFactorRequiredFor(actor),
        twoFactorEnabledAt: admin?.security?.twoFactorEnabledAt || null,
        backupCodesLeft: (admin?.security?.backupCodes || []).length,
        mustChangePassword: Boolean(admin?.security?.mustChangePassword),
        sessions: await listMySessions(actor._id, currentSid),
        settings: actor.isOwner ? await getSecuritySettings() : undefined,
    };
}

export async function beginTwoFactorSetup(actor) {
    const secret = await setupSecretFor(await Admin.findById(actor._id).select(SECRET_FIELDS));
    return { secret, otpauthUrl: otpauthUrl({ secret, account: actor.email }) };
}

export async function confirmTwoFactorSetup(actor, code) {
    const admin = await Admin.findById(actor._id).select(SECRET_FIELDS);
    const pending = openSecret(admin?.security?.twoFactorPendingSecret);
    if (!pending) throw new ValidationError('Start the setup first');
    const step = verifyTotp(pending, code);
    if (step === null) throw new ValidationError('Wrong code. Scan the QR code again and enter the 6-digit code.');
    return { backupCodes: await enableTwoFactor(admin, pending, step) };
}

export async function disableMyTwoFactor(actor, { password, code } = {}) {
    if (await twoFactorRequiredFor(actor)) throw new ForbiddenError('2FA is compulsory for your role and cannot be turned off');
    const admin = await Admin.findById(actor._id).select(`${SECRET_FIELDS} +password`);
    if (!admin?.security?.twoFactorEnabled) return { twoFactorEnabled: false };
    if (!(await admin.comparePassword(String(password || '')))) throw new AuthError('Password is incorrect');
    if (!(await checkSecondFactor(admin, code))) throw new AuthError('Wrong 2FA code');
    await Admin.updateOne({ _id: admin._id }, {
        $set: { 'security.twoFactorEnabled': false, 'security.twoFactorSecret': null, 'security.backupCodes': [], 'security.twoFactorLastStep': null },
    });
    await recordAudit({ action: 'admin.2fa_disable', section: 'staff_management', targetType: 'staff', targetId: admin._id, targetLabel: admin.name || admin.email });
    return { twoFactorEnabled: false };
}

export async function regenerateBackupCodes(actor, code) {
    const admin = await Admin.findById(actor._id).select(SECRET_FIELDS);
    if (!admin?.security?.twoFactorEnabled) throw new ValidationError('Turn on 2FA first');
    const step = verifyTotp(openSecret(admin.security.twoFactorSecret), code, { lastStep: admin.security.twoFactorLastStep ?? null });
    if (step === null) throw new AuthError('Wrong 2FA code');
    const backupCodes = generateBackupCodes();
    await Admin.updateOne({ _id: admin._id }, {
        $set: { 'security.twoFactorLastStep': step, 'security.backupCodes': backupCodes.map((c) => sha256(normalizeBackupCode(c))) },
    });
    await recordAudit({ action: 'admin.2fa_backup_codes', section: 'staff_management', targetType: 'staff', targetId: admin._id, targetLabel: admin.name || admin.email });
    return { backupCodes };
}

/* ---------------- Owner / manager actions on staff ---------------- */

const loadManagedStaff = async (actor, id, { ownerOnly = false } = {}) => {
    if (!mongoose.Types.ObjectId.isValid(String(id))) throw new ValidationError('Invalid staff id');
    const target = await loadAdminAccess(id);
    if (!target) throw new NotFoundError('Staff member not found');
    if (String(target._id) === String(actor._id)) throw new ValidationError('Use your own Security page for your account');
    if (ownerOnly && !actor.isOwner) throw new ForbiddenError('Only the owner can do this');
    if (!actor.isOwner && !(hasPermission(actor, 'staff_management', 'edit') && target.level < actor.level)) {
        throw new ForbiddenError('You can only do this for staff below your own level');
    }
    return target;
};

async function forceLogoutStaff__impl(actor, id) {
    const target = await loadManagedStaff(actor, id);
    await revokeAdminSessions(target._id);
    return { signedOut: true };
}
export const forceLogoutStaff = audited(forceLogoutStaff__impl, {
    action: 'staff.force_logout', section: 'staff_management', targetType: 'staff', idArg: 1,
    load: (id) => Admin.findById(id).select('name email').lean(), label: (d) => d?.name || d?.email,
});

async function resetStaffTwoFactor__impl(actor, id) {
    const target = await loadManagedStaff(actor, id, { ownerOnly: true });
    await Admin.updateOne({ _id: target._id }, {
        $set: {
            'security.twoFactorEnabled': false, 'security.twoFactorSecret': null, 'security.twoFactorPendingSecret': null,
            'security.backupCodes': [], 'security.twoFactorLastStep': null,
        },
    });
    await revokeAdminSessions(target._id);
    return { reset: true };
}
export const resetStaffTwoFactor = audited(resetStaffTwoFactor__impl, {
    action: 'staff.2fa_reset', section: 'staff_management', targetType: 'staff', idArg: 1,
    load: (id) => Admin.findById(id).select('name email security.twoFactorEnabled').lean(), label: (d) => d?.name || d?.email,
});

/**
 * Owner: sets a staff member's password, e.g. when they forgot it. Passwords
 * are stored only as a one-way hash, so an old one can never be shown; this
 * replaces it, lifts any lockout and signs them out everywhere. `mustChange`
 * makes them choose their own at the next sign-in.
 */
async function setStaffPassword__impl(actor, id, { password, mustChange = true } = {}) {
    const target = await loadManagedStaff(actor, id, { ownerOnly: true });
    if (target.isOwner) throw new ForbiddenError('An owner changes their own password on the Security page');
    assertStrongAdminPassword(password);
    const admin = await Admin.findById(target._id);
    admin.password = password;
    admin.set('security.mustChangePassword', mustChange !== false);
    admin.set('security.passwordChangedAt', new Date());
    admin.set('security.failedLogins', 0);
    admin.set('security.lockedUntil', null);
    await admin.save();
    await revokeAdminSessions(target._id);
    return { changed: true, mustChangePassword: mustChange !== false };
}
export const setStaffPassword = audited(setStaffPassword__impl, {
    action: 'staff.password_set', section: 'staff_management', targetType: 'staff', idArg: 1,
    load: (id) => Admin.findById(id).select('name email security.mustChangePassword security.passwordChangedAt').lean(), label: (d) => d?.name || d?.email,
});

export async function listStaffSessions(actor, id) {
    const target = await loadManagedStaff(actor, id);
    return { sessions: await listMySessions(target._id, null), twoFactorEnabled: Boolean(target.security?.twoFactorEnabled) };
}

/** Owner: recent lockouts and suspicious sign-in events. */
export async function getSecurityAlerts(actor, { days = 7 } = {}) {
    if (!actor?.isOwner) throw new ForbiddenError('Only the owner sees security alerts');
    const since = new Date(Date.now() - Math.min(Number(days) || 7, 90) * 864e5);
    const items = await mongoose.connection.collection('audit_logs')
        .find({ action: { $in: ['admin.locked', 'admin.session_reuse'] }, createdAt: { $gte: since } })
        .sort({ createdAt: -1 })
        .limit(100)
        .project({ action: 1, target: 1, message: 1, createdAt: 1, ip: 1, actor: 1 })
        .toArray();
    return { items };
}
