import { getMakerCheckerSettings, assertNotOwnWork } from '../approvals/makerChecker.service.js';
import mongoose from 'mongoose';
import { Admin } from './admin.model.js';
import { AdminRole } from './adminRole.model.js';
import { assertStrongAdminPassword } from './adminPassword.js';
import { revokeAdminSessions } from './adminSession.js';
import { audited } from '../audit/audit.service.js';
import { normalizeScope, effectiveScope } from '../scope/adminScope.js';
import { buildAccess, clearRoleCache, hasPermission, holdsAll } from './adminAccess.js';
import { ValidationError, ForbiddenError, NotFoundError } from '../auth/errors.js';
import {
    ADMIN_ACTIONS,
    ADMIN_PERMISSION_SECTIONS,
    ADMIN_SECTION_CATALOG,
    BUILT_IN_ROLES,
    LOG_SCOPES,
    OWNER_LEVEL,
    OWNER_ROLE_SLUG,
    isValidPermissionPayload,
    sanitizeAdminPermissions,
} from '../../constants/permissions.js';

/*
 * Staff IDs and roles.
 *
 * Delegation rules (enforced here, not only in the screens):
 *  - Only the owner creates, edits or deletes roles.
 *  - Someone may create or manage staff only below their own level, only with
 *    roles whose permissions they hold themselves, and only if their role allows
 *    creating staff. Nobody can create someone more powerful than themselves.
 *  - Per-person extra permissions must also be ones the actor holds.
 */

const toEmail = (v) => String(v || '').trim().toLowerCase();
const isId = (v) => v && mongoose.Types.ObjectId.isValid(String(v));
const STAFF_FIELDS = '-password -fcmTokens -fcmTokenMobile';

const slugify = (name) =>
    String(name || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 60) || 'role';

const uniqueSlug = async (name) => {
    const base = slugify(name);
    let slug = base;
    for (let i = 2; await AdminRole.exists({ slug }); i += 1) slug = `${base}_${i}`;
    return slug;
};

const publicRole = (role, extra = {}) => role && ({
    _id: role._id,
    name: role.name,
    slug: role.slug,
    description: role.description || '',
    level: role.level,
    logScope: role.logScope,
    canCreateStaff: Boolean(role.canCreateStaff),
    creatableRoleIds: (role.creatableRoleIds || []).map(String),
    permissions: role.isOwner ? Object.fromEntries(ADMIN_SECTION_CATALOG.map((s) => [s.key, [...ADMIN_ACTIONS]])) : sanitizeAdminPermissions(role.permissions || {}),
    isSystem: Boolean(role.isSystem),
    isOwner: Boolean(role.isOwner),
    updatedAt: role.updatedAt,
    ...extra,
});

/* ---------------- Seed and migration ---------------- */

// Permission sections that appeared after the built-in roles were first saved.
const SECTIONS_ADDED_LATER = ['reseller_management'];

/** Inserts any built-in role that is missing (by slug). Never overwrites edits. */
export async function ensureBuiltInRoles() {
    for (const def of BUILT_IN_ROLES) {
        await AdminRole.updateOne(
            { slug: def.slug },
            {
                $setOnInsert: {
                    ...def,
                    isSystem: true,
                    isOwner: def.slug === OWNER_ROLE_SLUG,
                    permissions: def.permissions,
                },
            },
            { upsert: true }
        );
        // Sections added after the role was created: add once, only if the role has never had them.
        for (const [section, actions] of Object.entries(def.permissions || {}).filter(([k]) => SECTIONS_ADDED_LATER.includes(k))) {
            await AdminRole.updateOne(
                { slug: def.slug, [`permissions.${section}`]: { $exists: false } },
                { $set: { [`permissions.${section}`]: actions } }
            );
        }
    }
    clearRoleCache();
}

/** Legacy sections covered what are now separate sections; carry access over so nobody loses any. */
export const mapLegacyPermissions = (legacy = {}) => {
    const p = sanitizeAdminPermissions(legacy);
    const add = (section, ...actions) => {
        p[section] = [...new Set([...(p[section] || []), ...actions])];
    };
    const has = (section, action) => (p[section] || []).includes(action);
    if (has('seller_management', 'view')) add('seller_onboarding', 'view');
    if (has('seller_management', 'create')) add('seller_onboarding', 'create');
    if (has('seller_management', 'edit')) {
        add('seller_onboarding', 'edit');
        add('kyc_verification', 'view', 'verify');
        add('seller_activation', 'view', 'approve');
    }
    if (has('product_management', 'edit')) add('product_management', 'approve');
    if (has('delivery_management', 'edit')) add('delivery_management', 'approve');
    if (has('order_management', 'view')) add('refunds', 'view');
    if (has('order_management', 'edit')) add('refunds', 'approve');
    if (has('transaction_management', 'view')) add('payouts', 'view');
    if (has('transaction_management', 'edit')) add('payouts', 'approve');
    return sanitizeAdminPermissions(p);
};

/**
 * Gives every admin without a role one: super admins become Owner; each legacy
 * sub-admin gets a custom role built from their current permissions.
 * Idempotent: admins that already have a role are skipped.
 */
export async function migrateAdminsToRoles() {
    await ensureBuiltInRoles();
    const owner = await AdminRole.findOne({ slug: OWNER_ROLE_SLUG }).lean();
    const pending = await Admin.find({ roleId: null, isDeleted: { $ne: true } }).select('name email adminType permissions').lean();
    let migrated = 0;
    for (const admin of pending) {
        if (!admin.adminType || admin.adminType === 'super_admin') {
            await Admin.updateOne({ _id: admin._id }, { $set: { roleId: owner._id, adminType: 'super_admin' } });
        } else {
            const name = `Custom: ${admin.name || admin.email}`;
            const role = await AdminRole.create({
                name,
                slug: await uniqueSlug(name),
                description: 'Created from this person\'s permissions when roles were introduced.',
                level: 40,
                permissions: mapLegacyPermissions(admin.permissions),
                logScope: 'own',
                canCreateStaff: false,
            });
            await Admin.updateOne({ _id: admin._id }, { $set: { roleId: role._id } });
        }
        migrated += 1;
    }
    clearRoleCache();
    return { migrated };
}

/* ---------------- Helpers ---------------- */

const loadTarget = async (id) => {
    if (!isId(id)) throw new ValidationError('Invalid staff id');
    const admin = await Admin.findOne({ _id: id, isDeleted: { $ne: true } }).select(STAFF_FIELDS).lean();
    if (!admin) throw new NotFoundError('Staff member not found');
    const role = admin.roleId ? await AdminRole.findById(admin.roleId).lean() : null;
    return buildAccess(admin, role);
};

/** May `actor` manage `target` (edit, deactivate, delete)? */
export const canManage = (actor, target) => {
    if (!actor || !target) return false;
    if (String(actor._id) === String(target._id)) return false;
    if (target.isOwner) return false;
    if (actor.isOwner) return true;
    return target.level < actor.level;
};

const assertCanManage = (actor, target) => {
    if (String(actor._id) === String(target._id)) throw new ForbiddenError('You cannot change your own account here');
    if (!canManage(actor, target)) throw new ForbiddenError('You can only manage staff below your own level');
};

/** May `actor` give `role` to someone? Throws with the reason if not. */
const assertCanAssignRole = (actor, role) => {
    if (!role || role.isDeleted) throw new ValidationError('Role not found');
    if (role.isOwner && !actor.isOwner) throw new ForbiddenError('Only the owner can assign the Owner role');
    if (actor.isOwner) return;
    if (!actor.canCreateStaff) throw new ForbiddenError('Your role cannot create or assign staff IDs');
    if (!(role.level < actor.level)) throw new ForbiddenError('You can only assign roles below your own level');
    if (actor.creatableRoleIds.length && !actor.creatableRoleIds.includes(String(role._id))) {
        throw new ForbiddenError('Your role is not allowed to assign this role');
    }
    if (!holdsAll(actor, role.permissions)) {
        throw new ForbiddenError('This role has permissions you do not hold yourself');
    }
};

const assertCanGrant = (actor, permissions) => {
    if (!permissions) return;
    if (!isValidPermissionPayload(permissions)) throw new ValidationError('Invalid permissions payload');
    if (!holdsAll(actor, permissions)) throw new ForbiddenError('You can only grant permissions you hold yourself');
};

// Zone / pincode / category access. The owner may give anything; anyone else
// may only give what they hold: on every dimension where they are limited the
// new ID must be limited to a part of their own list (never "no limit").
const SCOPE_DIMENSIONS = { zoneIds: 'zones', pincodes: 'pincodes', categoryIds: 'categories' };
export const resolveScope = (actor, raw) => {
    const mine = effectiveScope(actor);
    if (raw === undefined) return undefined;
    const wanted = normalizeScope(raw || {});
    if (!mine) return wanted;
    for (const [key, label] of Object.entries(SCOPE_DIMENSIONS)) {
        if (!mine[key].length) continue;
        if (!wanted[key].length) throw new ForbiddenError(`You can only give ${label} you work in yourself; pick at least one`);
        const own = new Set(mine[key]);
        const extra = wanted[key].filter((v) => !own.has(v));
        if (extra.length) throw new ForbiddenError(`You can only give ${label} you work in yourself`);
    }
    return wanted;
};

const resolveReportsTo = async (actor, reportsTo) => {
    if (reportsTo === undefined) return undefined;
    if (!reportsTo) return null;
    if (!isId(reportsTo)) throw new ValidationError('Invalid reportsTo');
    const manager = await Admin.findOne({ _id: reportsTo, isDeleted: { $ne: true } }).select('_id').lean();
    if (!manager) throw new ValidationError('Manager not found');
    return manager._id;
};

const staffView = (access) => {
    const { password, sessionEpoch, ...rest } = access;
    return rest;
};

/* ---------------- Staff ---------------- */

export async function listStaff(actor, query = {}) {
    const filter = { _id: { $ne: actor._id } };
    if (query.includeDeleted !== 'true') filter.isDeleted = { $ne: true };
    if (query.status === 'active') filter.isActive = true;
    if (query.status === 'inactive') filter.isActive = false;
    if (isId(query.roleId)) filter.roleId = query.roleId;
    const search = String(query.search || '').trim();
    if (search) {
        const rx = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
        filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
    }
    const [admins, roles] = await Promise.all([
        Admin.find(filter).select(STAFF_FIELDS).sort({ createdAt: -1 }).lean(),
        AdminRole.find({}).lean(),
    ]);
    const roleById = new Map(roles.map((r) => [String(r._id), r]));
    const items = admins
        .map((a) => buildAccess(a, roleById.get(String(a.roleId)) || null))
        // Everyone sees the people below them; the owner sees everyone.
        .filter((a) => actor.isOwner || a.level < actor.level)
        .map((a) => ({ ...staffView(a), canManage: canManage(actor, a) }));
    return { items };
}

export async function getStaff(actor, id) {
    const target = await loadTarget(id);
    if (!actor.isOwner && !(target.level < actor.level) && String(target._id) !== String(actor._id)) {
        throw new ForbiddenError('You can only view staff below your own level');
    }
    return { ...staffView(target), canManage: canManage(actor, target) };
}

async function createStaff__impl(actor, payload = {}) {
    if (!hasPermission(actor, 'staff_management', 'create')) throw new ForbiddenError('Forbidden: insufficient permissions');
    const email = toEmail(payload.email);
    const password = String(payload.password || '');
    const name = String(payload.name || '').trim();
    if (!email || !password) throw new ValidationError('Email and password are required');
    assertStrongAdminPassword(password);
    if (!isId(payload.roleId)) throw new ValidationError('Choose a role for this staff ID');

    const role = await AdminRole.findById(payload.roleId).lean();
    assertCanAssignRole(actor, role);
    assertCanGrant(actor, payload.extraPermissions);
    if (await Admin.exists({ email })) throw new ValidationError('Admin with this email already exists');

    const reportsTo = await resolveReportsTo(actor, payload.reportsTo);
    // No scope given: a limited creator passes on their own limits.
    const scope = resolveScope(actor, payload.scope) ?? normalizeScope(effectiveScope(actor) || {});
    // Maker-checker: unless the owner made it, the ID waits inactive for a second person.
    const needsChecker = !actor.isOwner && (await getMakerCheckerSettings()).staff;
    const now = new Date();
    const actorName = actor.name || actor.email || null;
    const created = await Admin.create({
        email,
        password,
        name,
        phone: String(payload.phone || '').trim(),
        role: 'ADMIN',
        adminType: role.isOwner ? 'super_admin' : 'sub_admin',
        roleId: role._id,
        extraPermissions: sanitizeAdminPermissions(payload.extraPermissions || {}),
        revokedPermissions: sanitizeAdminPermissions(payload.revokedPermissions || {}),
        scope,
        // Default manager: whoever created the ID (the owner's staff report to no one).
        reportsTo: reportsTo !== undefined ? reportsTo : actor.isOwner ? null : actor._id,
        isActive: !needsChecker,
        isDeleted: false,
        approval: needsChecker
            ? { status: 'pending', preparedById: actor._id, preparedByName: actorName, preparedAt: now }
            : {
                status: 'approved', preparedById: actor._id, preparedByName: actorName, preparedAt: now,
                decidedById: actor._id, decidedByName: actorName, decidedAt: now,
            },
        createdBy: actor._id,
        updatedBy: actor._id,
    });
    return getStaff(actor, created._id);
}

/** Who may approve a staff ID waiting for a checker. Throws with the reason. */
const assertCanApproveStaff = async (actor, target) => {
    if (!['pending', 'returned'].includes(target.approval?.status)) throw new ValidationError('This staff ID is not waiting for approval');
    if (!actor.isOwner && !hasPermission(actor, 'staff_management', 'edit')) throw new ForbiddenError('You are not allowed to approve staff IDs');
    if (!canManage(actor, target)) throw new ForbiddenError('You can only approve staff IDs below your own level');
    await assertNotOwnWork('staff', target.approval?.preparedById, actor);
};

async function approveStaff__impl(actor, id, reason = '') {
    const target = await loadTarget(id);
    await assertCanApproveStaff(actor, target);
    await Admin.updateOne({ _id: target._id }, {
        $set: {
            isActive: true,
            'approval.status': 'approved',
            'approval.decidedById': actor._id,
            'approval.decidedByName': actor.name || actor.email || null,
            'approval.decidedAt': new Date(),
            'approval.reason': String(reason || '').trim() || null,
            updatedBy: actor._id,
        },
    });
    return getStaff(actor, target._id);
}

async function returnStaff__impl(actor, id, reason = '') {
    const why = String(reason || '').trim();
    if (!why) throw new ValidationError('Say what needs to change before it can be approved');
    const target = await loadTarget(id);
    await assertCanApproveStaff(actor, target);
    await Admin.updateOne({ _id: target._id }, {
        $set: {
            'approval.status': 'returned',
            'approval.decidedById': actor._id,
            'approval.decidedByName': actor.name || actor.email || null,
            'approval.decidedAt': new Date(),
            'approval.reason': why,
            updatedBy: actor._id,
        },
    });
    return getStaff(actor, target._id);
}

/** The preparer sends a returned staff ID back for approval after fixing it. */
async function resubmitStaff__impl(actor, id) {
    const target = await loadTarget(id);
    if (target.approval?.status !== 'returned') throw new ValidationError('Only a returned staff ID can be sent again');
    if (String(target.approval?.preparedById) !== String(actor._id) && !actor.isOwner) {
        throw new ForbiddenError('Only the person who prepared this ID can send it again');
    }
    await Admin.updateOne({ _id: target._id }, {
        $set: { 'approval.status': 'pending', 'approval.preparedAt': new Date(), updatedBy: actor._id },
    });
    return getStaff(actor, target._id);
}

async function updateStaff__impl(actor, id, payload = {}) {
    const target = await loadTarget(id);
    assertCanManage(actor, target);
    const set = { updatedBy: actor._id };

    if (payload.name !== undefined) set.name = String(payload.name || '').trim();
    if (payload.phone !== undefined) set.phone = String(payload.phone || '').trim();
    if (payload.email !== undefined) {
        const email = toEmail(payload.email);
        if (!email) throw new ValidationError('Email is required');
        if (await Admin.exists({ email, _id: { $ne: target._id } })) throw new ValidationError('Admin with this email already exists');
        set.email = email;
    }
    let roleChanged = false;
    if (payload.roleId !== undefined && String(payload.roleId) !== String(target.roleId)) {
        if (!isId(payload.roleId)) throw new ValidationError('Invalid role');
        const role = await AdminRole.findById(payload.roleId).lean();
        assertCanAssignRole(actor, role);
        set.roleId = role._id;
        set.adminType = role.isOwner ? 'super_admin' : 'sub_admin';
        roleChanged = true;
    }
    // Legacy screens send `permissions`; treat them as this person's extras.
    const extras = payload.extraPermissions ?? payload.permissions;
    if (extras !== undefined) {
        assertCanGrant(actor, extras);
        set.extraPermissions = sanitizeAdminPermissions(extras);
    }
    if (payload.revokedPermissions !== undefined) {
        if (!isValidPermissionPayload(payload.revokedPermissions)) throw new ValidationError('Invalid permissions payload');
        set.revokedPermissions = sanitizeAdminPermissions(payload.revokedPermissions);
    }
    if (payload.scope !== undefined) set.scope = resolveScope(actor, payload.scope);
    if (payload.reportsTo !== undefined) {
        if (String(payload.reportsTo) === String(target._id)) throw new ValidationError('Someone cannot report to themselves');
        set.reportsTo = await resolveReportsTo(actor, payload.reportsTo);
    }

    await Admin.updateOne({ _id: target._id }, { $set: set });
    // A new role means a new set of powers: sign them in again.
    if (roleChanged) await revokeAdminSessions(target._id);
    return getStaff(actor, target._id);
}

async function setStaffStatus__impl(actor, id, isActive) {
    const target = await loadTarget(id);
    assertCanManage(actor, target);
    // An ID still waiting for its checker can only be switched on by approving it.
    if (isActive && ['pending', 'returned'].includes(target.approval?.status)) {
        await assertCanApproveStaff(actor, target);
        return approveStaff__impl(actor, id);
    }
    await Admin.updateOne({ _id: target._id }, { $set: { isActive: Boolean(isActive), updatedBy: actor._id } });
    if (!isActive) await revokeAdminSessions(target._id);
    return getStaff(actor, target._id);
}

async function deleteStaff__impl(actor, id) {
    const target = await loadTarget(id);
    assertCanManage(actor, target);
    await Admin.updateOne({ _id: target._id }, { $set: { isDeleted: true, isActive: false, updatedBy: actor._id } });
    await revokeAdminSessions(target._id);
    return { _id: target._id, deleted: true };
}

/* ---------------- Roles ---------------- */

const assertOwner = (actor) => {
    if (!actor?.isOwner) throw new ForbiddenError('Only the owner can create or change roles');
};

const readRoleInput = async (payload, { partial = false } = {}) => {
    const out = {};
    if (!partial || payload.name !== undefined) {
        const name = String(payload.name || '').trim();
        if (!name) throw new ValidationError('Role name is required');
        out.name = name;
    }
    if (payload.description !== undefined) out.description = String(payload.description || '').trim();
    if (!partial || payload.level !== undefined) {
        const level = Number(payload.level);
        if (!Number.isInteger(level) || level < 1 || level >= OWNER_LEVEL) {
            throw new ValidationError(`Level must be a whole number from 1 to ${OWNER_LEVEL - 1}`);
        }
        out.level = level;
    }
    if (!partial || payload.permissions !== undefined) {
        const perms = payload.permissions || {};
        if (!isValidPermissionPayload(perms)) throw new ValidationError('Invalid permissions: unknown or owner-only section');
        out.permissions = sanitizeAdminPermissions(perms);
    }
    if (payload.logScope !== undefined) {
        if (!LOG_SCOPES.includes(payload.logScope)) throw new ValidationError('Invalid log scope');
        out.logScope = payload.logScope;
    }
    if (payload.canCreateStaff !== undefined) out.canCreateStaff = Boolean(payload.canCreateStaff);
    if (payload.creatableRoleIds !== undefined) {
        const ids = (Array.isArray(payload.creatableRoleIds) ? payload.creatableRoleIds : []).filter(isId);
        out.creatableRoleIds = ids;
    }
    return out;
};

export async function listRoles(actor) {
    const roles = await AdminRole.find({ isDeleted: { $ne: true } }).sort({ level: -1, name: 1 }).lean();
    const counts = await Admin.aggregate([
        { $match: { isDeleted: { $ne: true }, roleId: { $ne: null } } },
        { $group: { _id: '$roleId', count: { $sum: 1 } } },
    ]);
    const countById = new Map(counts.map((c) => [String(c._id), c.count]));
    const items = roles
        .filter((r) => actor.isOwner || r.level < actor.level || String(r._id) === String(actor.roleId))
        .map((r) => {
            let assignable = false;
            try { assertCanAssignRole(actor, r); assignable = true; } catch { assignable = false; }
            return publicRole(r, { staffCount: countById.get(String(r._id)) || 0, assignable });
        });
    return {
        items,
        catalog: {
            actions: ADMIN_ACTIONS,
            sections: ADMIN_SECTION_CATALOG,
            grantableSections: ADMIN_PERMISSION_SECTIONS,
            logScopes: LOG_SCOPES,
        },
        me: {
            isOwner: actor.isOwner,
            level: actor.level,
            canCreateStaff: actor.canCreateStaff,
            effectivePermissions: actor.effectivePermissions,
            scope: effectiveScope(actor),
        },
    };
}

export async function getRole(actor, id) {
    if (!isId(id)) throw new ValidationError('Invalid role id');
    const role = await AdminRole.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
    if (!role) throw new NotFoundError('Role not found');
    if (!actor.isOwner && !(role.level < actor.level) && String(role._id) !== String(actor.roleId)) {
        throw new ForbiddenError('You can only view roles below your own level');
    }
    return publicRole(role);
}

async function createRole__impl(actor, payload = {}) {
    assertOwner(actor);
    const input = await readRoleInput(payload);
    const role = await AdminRole.create({ ...input, slug: await uniqueSlug(input.name), createdBy: actor._id, updatedBy: actor._id });
    clearRoleCache();
    return publicRole(role.toObject());
}

export async function copyRole(actor, id, payload = {}) {
    assertOwner(actor);
    const source = await AdminRole.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
    if (!source) throw new NotFoundError('Role not found');
    const name = String(payload.name || `${source.name} (copy)`).trim();
    const level = source.isOwner ? OWNER_LEVEL - 1 : source.level;
    return createRole(actor, {
        name,
        description: source.description,
        level,
        permissions: source.isOwner ? {} : sanitizeAdminPermissions(source.permissions),
        logScope: source.logScope,
        canCreateStaff: source.canCreateStaff,
        creatableRoleIds: (source.creatableRoleIds || []).map(String),
    });
}

async function updateRole__impl(actor, id, payload = {}) {
    assertOwner(actor);
    const role = await AdminRole.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
    if (!role) throw new NotFoundError('Role not found');
    if (role.isOwner) throw new ForbiddenError('The Owner role cannot be changed');
    const input = await readRoleInput(payload, { partial: true });
    await AdminRole.updateOne({ _id: role._id }, { $set: { ...input, updatedBy: actor._id } });
    clearRoleCache();
    return getRole(actor, role._id);
}

async function deleteRole__impl(actor, id) {
    assertOwner(actor);
    const role = await AdminRole.findOne({ _id: id, isDeleted: { $ne: true } }).lean();
    if (!role) throw new NotFoundError('Role not found');
    if (role.isSystem) throw new ForbiddenError('Built-in roles cannot be deleted; edit them instead');
    const inUse = await Admin.countDocuments({ roleId: role._id, isDeleted: { $ne: true } });
    if (inUse) throw new ValidationError(`This role is assigned to ${inUse} staff member(s). Move them to another role first.`);
    await AdminRole.updateOne({ _id: role._id }, { $set: { isDeleted: true, updatedBy: actor._id } });
    clearRoleCache();
    return { _id: role._id, deleted: true };
}

export function getPermissionCatalog() {
    return {
        actions: ADMIN_ACTIONS,
        sections: ADMIN_SECTION_CATALOG.filter((s) => !s.ownerOnly).map((s) => ({ ...s, actions: ADMIN_ACTIONS })),
        ownerOnlySections: ADMIN_SECTION_CATALOG.filter((s) => s.ownerOnly),
        logScopes: LOG_SCOPES,
    };
}

// ---- Activity log: these exports record who changed what (core/audit) ----
export const createStaff = audited(createStaff__impl, { action: 'staff.create', section: 'staff_management', targetType: 'staff', idArg: () => null, load: (id) => Admin.findById(id).select('name email phone adminType roleId extraPermissions revokedPermissions reportsTo isActive isDeleted scope').lean(), label: (d) => d?.name || d?.email });
export const updateStaff = audited(updateStaff__impl, { action: 'staff.update', section: 'staff_management', targetType: 'staff', idArg: 1, load: (id) => Admin.findById(id).select('name email phone adminType roleId extraPermissions revokedPermissions reportsTo isActive isDeleted scope').lean(), label: (d) => d?.name || d?.email, actionFor: (args) => (args[2]?.roleId ? 'staff.role_change' : args[2]?.extraPermissions || args[2]?.revokedPermissions || args[2]?.permissions ? 'staff.permissions_change' : args[2]?.scope ? 'staff.scope_change' : 'staff.update') });
export const setStaffStatus = audited(setStaffStatus__impl, { action: 'staff.status_change', section: 'staff_management', targetType: 'staff', idArg: 1, load: (id) => Admin.findById(id).select('name email phone adminType roleId extraPermissions revokedPermissions reportsTo isActive isDeleted scope').lean(), label: (d) => d?.name || d?.email, actionFor: (args) => (args[2] ? 'staff.activate' : 'staff.deactivate') });
export const deleteStaff = audited(deleteStaff__impl, { action: 'staff.delete', section: 'staff_management', targetType: 'staff', idArg: 1, load: (id) => Admin.findById(id).select('name email phone adminType roleId extraPermissions revokedPermissions reportsTo isActive isDeleted scope').lean(), label: (d) => d?.name || d?.email });
export const approveStaff = audited(approveStaff__impl, { action: 'staff.approve', section: 'staff_management', targetType: 'staff', idArg: 1, load: (id) => Admin.findById(id).select('name email roleId isActive approval').lean(), label: (d) => d?.name || d?.email, reason: (_a, _id, r) => r || '' });
export const returnStaff = audited(returnStaff__impl, { action: 'staff.return_to_maker', section: 'staff_management', targetType: 'staff', idArg: 1, load: (id) => Admin.findById(id).select('name email roleId isActive approval').lean(), label: (d) => d?.name || d?.email, reason: (_a, _id, r) => r || '' });
export const resubmitStaff = audited(resubmitStaff__impl, { action: 'staff.resubmit', section: 'staff_management', targetType: 'staff', idArg: 1, load: (id) => Admin.findById(id).select('name email roleId isActive approval').lean(), label: (d) => d?.name || d?.email });
export const createRole = audited(createRole__impl, { action: 'role.create', section: 'staff_management', targetType: 'role', idArg: () => null, load: (id) => AdminRole.findById(id).lean(), label: (d) => d?.name });
export const updateRole = audited(updateRole__impl, { action: 'role.update', section: 'staff_management', targetType: 'role', idArg: 1, load: (id) => AdminRole.findById(id).lean(), label: (d) => d?.name });
export const deleteRole = audited(deleteRole__impl, { action: 'role.delete', section: 'staff_management', targetType: 'role', idArg: 1, load: (id) => AdminRole.findById(id).lean(), label: (d) => d?.name });
