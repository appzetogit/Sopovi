import { Admin } from './admin.model.js';
import { AdminRole } from './adminRole.model.js';
import {
    ADMIN_ACTIONS,
    ADMIN_FULL_PERMISSIONS,
    ADMIN_PERMISSION_SECTIONS,
    OWNER_LEVEL,
    sanitizeAdminPermissions,
} from '../../constants/permissions.js';

// Admin without a role (pre-migration sub-admin): treated as the lowest level.
const LEGACY_SUB_ADMIN_LEVEL = 10;
const ROLE_CACHE_MS = 10_000;
const roleCache = new Map();

export const clearRoleCache = () => roleCache.clear();

const getRole = async (roleId) => {
    if (!roleId) return null;
    const key = String(roleId);
    const hit = roleCache.get(key);
    if (hit && Date.now() - hit.at < ROLE_CACHE_MS) return hit.role;
    const role = await AdminRole.findOne({ _id: roleId, isDeleted: { $ne: true } }).lean();
    roleCache.set(key, { role, at: Date.now() });
    return role;
};

/** Super admins created before roles existed (no adminType, or super_admin) are the owner. */
export const isOwnerAdmin = (admin, role) =>
    Boolean(role?.isOwner) || !admin?.adminType || admin?.adminType === 'super_admin';

/** role ∪ extra − revoked, limited to grantable sections. */
export const mergePermissions = (base = {}, extra = {}, revoked = {}) => {
    const b = sanitizeAdminPermissions(base);
    const e = sanitizeAdminPermissions(extra);
    const r = sanitizeAdminPermissions(revoked);
    const out = {};
    for (const section of ADMIN_PERMISSION_SECTIONS) {
        const set = new Set([...(b[section] || []), ...(e[section] || [])]);
        for (const action of r[section] || []) set.delete(action);
        out[section] = ADMIN_ACTIONS.filter((a) => set.has(a));
    }
    return out;
};

/** Builds the access picture for an admin document (lean) and its role. */
export const buildAccess = (admin, role) => {
    const owner = isOwnerAdmin(admin, role);
    const effectivePermissions = owner
        ? ADMIN_FULL_PERMISSIONS
        : role
            ? mergePermissions(role.permissions, admin.extraPermissions, admin.revokedPermissions)
            : sanitizeAdminPermissions(admin.permissions || {});
    return {
        ...admin,
        isOwner: owner,
        role: role
            ? { _id: role._id, name: role.name, slug: role.slug, level: role.level, logScope: role.logScope }
            : null,
        level: owner ? OWNER_LEVEL : Number(role?.level) || LEGACY_SUB_ADMIN_LEVEL,
        logScope: owner ? 'all' : role?.logScope || 'own',
        canCreateStaff: owner || Boolean(role?.canCreateStaff),
        creatableRoleIds: (role?.creatableRoleIds || []).map(String),
        effectivePermissions,
    };
};

const ACCESS_FIELDS =
    'name email adminType permissions extraPermissions revokedPermissions roleId reportsTo isActive isDeleted sessionEpoch scope security.mustChangePassword security.twoFactorEnabled';

/** Loads an admin with its role and effective permissions; null if not found. */
export const loadAdminAccess = async (adminId) => {
    if (!adminId) return null;
    const admin = await Admin.findById(adminId).select(ACCESS_FIELDS).lean();
    if (!admin) return null;
    const role = await getRole(admin.roleId);
    return buildAccess(admin, role);
};

export const hasPermission = (access, section, action = 'view') => {
    if (!access) return false;
    if (access.isOwner) return true;
    const actions = access.effectivePermissions?.[section];
    return Array.isArray(actions) && actions.includes(action);
};

/** True when every action in `wanted` is held by `access` (used for delegation). */
export const holdsAll = (access, wanted = {}) => {
    if (access?.isOwner) return true;
    const clean = sanitizeAdminPermissions(wanted);
    return Object.entries(clean).every(([section, actions]) =>
        actions.every((action) => hasPermission(access, section, action))
    );
};
