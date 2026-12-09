import mongoose from 'mongoose';
import { AuditLog } from './auditLog.model.js';
import { getAuditContext } from './auditContext.js';
import { logger } from '../../utils/logger.js';

// Never stored in a log, at any depth.
const SECRET_KEYS = /^(password|newPassword|currentPassword|otp|token|accessToken|refreshToken|fcmTokens?|fcmTokenMobile|sessionVersions|sessionEpoch|tokenVersion|razorpaySignature|signature|secret|apiKey|keySecret)$/i;
// Kept but masked to the last 4 characters.
const MASK_KEYS = /^(accountNumber|bankAccountNumber|aadhaar(Number)?|panNumber|upiId)$/i;
const MAX_DEPTH = 5;
const MAX_ARRAY = 50;
const MAX_STRING = 2000;

const mask = (v) => {
    const s = String(v ?? '');
    return s.length <= 4 ? '****' : `${'*'.repeat(Math.min(8, s.length - 4))}${s.slice(-4)}`;
};

/** Plain, bounded, secret-free copy of a value for storing in a log. */
export const sanitizeForAudit = (value, depth = 0) => {
    if (value === null || value === undefined) return value ?? null;
    if (value instanceof mongoose.Types.ObjectId) return String(value);
    if (value instanceof Date) return value.toISOString();
    if (typeof value?.toObject === 'function') return sanitizeForAudit(value.toObject(), depth);
    if (Buffer.isBuffer(value)) return '[binary]';
    if (Array.isArray(value)) {
        if (depth >= MAX_DEPTH) return `[${value.length} items]`;
        return value.slice(0, MAX_ARRAY).map((v) => sanitizeForAudit(v, depth + 1));
    }
    if (typeof value === 'object') {
        if (depth >= MAX_DEPTH) return '[…]';
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (k === '__v') continue;
            if (SECRET_KEYS.test(k)) continue;
            out[k] = MASK_KEYS.test(k) && v ? mask(v) : sanitizeForAudit(v, depth + 1);
        }
        return out;
    }
    if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
    return value;
};

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Top-level keys whose values differ, ignoring bookkeeping fields. */
export const diffKeys = (before, after) => {
    if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return [];
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].filter((k) => !['updatedAt', 'createdAt', 'updatedBy'].includes(k) && !same(before[k], after[k]));
};

/** Keeps only the keys that changed (plus identifiers) so logs stay readable. */
const trimToChanges = (obj, changes) => {
    if (!obj || typeof obj !== 'object' || !changes.length) return obj;
    const out = {};
    for (const k of changes) if (k in obj) out[k] = obj[k];
    return out;
};

/**
 * Writes one activity log entry. Never throws: a logging failure must not undo
 * or block the business action (it is reported to the app log instead).
 */
export async function recordAudit(entry = {}) {
    // res 'finish' handlers may run outside the request's async context, so the
    // API backstop passes the context it captured.
    const ctx = entry.context || getAuditContext();
    try {
        const before = sanitizeForAudit(entry.before ?? null);
        const after = sanitizeForAudit(entry.after ?? null);
        const changes = entry.changes || diffKeys(before, after);
        const keepAll = entry.keepFullSnapshot || !before || !after;
        const actor = entry.actor || ctx?.actor || { type: ctx ? 'anonymous' : 'system' };
        const doc = await AuditLog.create({
            actor,
            action: entry.action,
            section: entry.section || '',
            target: {
                type: entry.targetType || '',
                id: entry.targetId ? String(entry.targetId) : '',
                label: String(entry.targetLabel || '').slice(0, 200),
            },
            zoneId: entry.zoneId && mongoose.Types.ObjectId.isValid(String(entry.zoneId)) ? entry.zoneId : null,
            before: keepAll ? before : trimToChanges(before, changes),
            after: keepAll ? after : trimToChanges(after, changes),
            changes,
            reason: String(entry.reason || '').slice(0, 1000),
            outcome: entry.outcome || 'success',
            message: String(entry.message || '').slice(0, 500),
            ip: ctx?.ip || '',
            userAgent: ctx?.userAgent || '',
            requestId: ctx?.requestId || '',
            method: entry.method || ctx?.method || '',
            path: entry.path || ctx?.path || '',
            statusCode: entry.statusCode ?? null,
            source: entry.source || 'service',
        });
        if (ctx && entry.source !== 'api') ctx.recorded += 1;
        return doc;
    } catch (err) {
        logger.error(`[AUDIT] could not record ${entry.action}: ${err?.message}`);
        return null;
    }
}

/**
 * Wraps a service function so each successful call is logged with the target's
 * state before and after.
 *
 *   export const approveSeller = audited(approveSellerImpl, {
 *     action: 'seller.approve', section: 'seller_activation', targetType: 'seller',
 *     load: (id) => Seller.findById(id).lean(),
 *     label: (doc) => doc?.sellerName,
 *   });
 */
export function audited(fn, spec) {
    const {
        action, section, targetType,
        idArg = 0,
        load,
        label = (doc) => doc?.name || doc?.title || '',
        reason = () => '',
        zone = (doc) => doc?.zoneId || null,
        actionFor,
        keepFullSnapshot = false,
    } = spec;
    return async function auditedCall(...args) {
        const id = typeof idArg === 'function' ? idArg(...args) : args[idArg];
        const before = load && id ? await load(id).catch(() => null) : null;
        const result = await fn(...args);
        const afterId = id || result?._id;
        const after = load && afterId ? await load(afterId).catch(() => null) : sanitizeForAudit(result);
        const doc = after || before;
        await recordAudit({
            action: actionFor ? actionFor(args, before, after) || action : action,
            section,
            targetType,
            targetId: afterId,
            targetLabel: label(doc) || '',
            zoneId: zone(doc),
            before,
            after,
            reason: reason(...args),
            keepFullSnapshot,
        });
        return result;
    };
}

const ID_IN_PATH = /\/([0-9a-fA-F]{24})(?=\/|$)/;
const BODY_LIMIT = 4000;

// Screens fire background reads (badges, counters) that a role may not be
// allowed; log a refused read once per person and path every 10 minutes
// instead of on every page load. Refused changes are always logged.
const DENIED_READ_WINDOW_MS = 10 * 60 * 1000;
const recentDeniedReads = new Map();
const seenDeniedReadRecently = (key) => {
    const now = Date.now();
    const last = recentDeniedReads.get(key);
    if (last && now - last < DENIED_READ_WINDOW_MS) return true;
    if (recentDeniedReads.size > 5000) {
        for (const [k, t] of recentDeniedReads) if (now - t >= DENIED_READ_WINDOW_MS) recentDeniedReads.delete(k);
        if (recentDeniedReads.size > 5000) recentDeniedReads.clear();
    }
    recentDeniedReads.set(key, now);
    return false;
};

/**
 * Backstop for admin APIs: logs every change request (POST/PUT/PATCH/DELETE)
 * and every refused attempt that no service-level entry already covered, so an
 * action can't go unrecorded just because its service has no explicit log.
 */
export const auditAdminRequests = (resolveAccess) => (req, res, next) => {
    const method = String(req.method).toUpperCase();
    const ctx = getAuditContext();
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    res.on('finish', () => {
        const denied = res.statusCode === 403;
        if (!mutating && !denied) return;
        if (!denied && ctx?.recorded) return;
        if (!denied && res.statusCode >= 400) return;
        const routePath = String(req.originalUrl || '').split('?')[0];
        if (denied && !mutating && seenDeniedReadRecently(`${ctx?.actor?.id || req.user?.userId || req.ip}|${routePath}`)) return;
        const access = resolveAccess ? resolveAccess(req.path, method) : {};
        let body = sanitizeForAudit(req.body && typeof req.body === 'object' ? req.body : null);
        if (body && JSON.stringify(body).length > BODY_LIMIT) body = { note: 'request body too large to store', keys: Object.keys(body) };
        const write = () => recordAudit({
            action: denied ? 'permission.denied' : `api.${method.toLowerCase()}`,
            section: access?.section || '',
            targetType: routePath.replace(/^\/api\/v1\//, '').split('/').slice(0, 2).join('/'),
            targetId: (routePath.match(ID_IN_PATH) || [])[1] || '',
            after: denied ? null : body,
            outcome: denied ? 'denied' : 'success',
            message: denied ? 'Refused: insufficient permissions' : '',
            statusCode: res.statusCode,
            method,
            path: routePath,
            source: 'api',
            actor: ctx?.actor || undefined,
            context: ctx,
        });
        void write();
    });
    next();
};
