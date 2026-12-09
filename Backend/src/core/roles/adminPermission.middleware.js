import { sendError } from '../../utils/response.js';
import { loadAdminAccess, hasPermission } from '../admin/adminAccess.js';

/** req.adminAccess is normally set by authMiddleware; load it here otherwise. */
export const hydrateAdmin = async (req) => {
    if (req.adminAccess?.effectivePermissions) return req.adminAccess;
    const access = await loadAdminAccess(req.user?.userId);
    req.adminAccess = access;
    return access;
};

const guard = (isAllowed) => async (req, res, next) => {
    try {
        if (!req.user?.userId || req.user?.role !== 'ADMIN') {
            return sendError(res, 401, 'Not authenticated');
        }
        const access = await hydrateAdmin(req);
        if (!access || access.isDeleted || access.isActive === false) {
            return sendError(res, 403, 'Admin account is inactive');
        }
        if (access.isOwner || isAllowed(access)) return next();
        return sendError(res, 403, 'Forbidden: insufficient permissions');
    } catch (_error) {
        return sendError(res, 500, 'Permission check failed');
    }
};

export const requireAdminPermission = (section, action = 'view') =>
    guard((access) => hasPermission(access, section, action));

export const requireAnyAdminPermission = (rules = [], { allowAnyActive = false } = {}) =>
    guard((access) =>
        allowAnyActive ||
        (Array.isArray(rules) &&
            rules.some((rule) => rule?.section && hasPermission(access, rule.section, rule.action || 'view')))
    );

/** Owner only (the master ID). */
export const requireOwner = guard(() => false);
