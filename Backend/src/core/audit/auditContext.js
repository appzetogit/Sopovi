import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context so service-layer code can record who did something
 * without every function taking `req`.
 */
const storage = new AsyncLocalStorage();

export const auditContextMiddleware = (req, _res, next) => {
    req.auditContext = {
        requestId: req.requestId || '',
        ip: String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/i, ''),
        userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
        method: req.method,
        path: String(req.originalUrl || '').split('?')[0].slice(0, 300),
        actor: null,
        recorded: 0,
    };
    storage.run(req.auditContext, next);
};

/**
 * Puts this request's context back. Callback-based clients (the Redis rate
 * limiter, for one) resume on their own async path and drop it; call this after them.
 */
export const restoreAuditContext = (req, _res, next) => {
    const ctx = req.auditContext;
    if (!ctx || storage.getStore() === ctx) return next();
    return storage.run(ctx, next);
};

export const getAuditContext = () => storage.getStore() || null;

/** Called once the signed-in admin is known (auth middleware). */
export const setAuditActor = (access) => {
    const ctx = storage.getStore();
    if (!ctx || !access) return;
    ctx.actor = {
        id: access._id,
        type: 'admin',
        name: access.name || '',
        email: access.email || '',
        roleName: access.isOwner ? 'Owner' : access.role?.name || 'Legacy sub-admin',
        roleSlug: access.isOwner ? 'owner' : access.role?.slug || '',
        level: access.level ?? null,
        isOwner: Boolean(access.isOwner),
    };
};

/** Runs `fn` with an explicit context (jobs, scripts, tests). */
export const runWithAuditContext = (ctx, fn) => storage.run({ recorded: 0, ...ctx }, fn);
