import mongoose from 'mongoose';
import { ADMIN_ACTIONS, ALL_ADMIN_SECTIONS, LOG_SCOPES } from '../../constants/permissions.js';

const rolePermissionsSchema = new mongoose.Schema(
    Object.fromEntries(
        ALL_ADMIN_SECTIONS.map((section) => [section, { type: [String], enum: ADMIN_ACTIONS, default: [] }])
    ),
    { _id: false, strict: true }
);

/**
 * An admin role: a named permission set with a level. Higher level = more senior.
 * Staff can only create or manage people whose role level is below their own.
 */
const adminRoleSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        slug: { type: String, required: true, trim: true, lowercase: true, unique: true },
        description: { type: String, default: '' },
        level: { type: Number, required: true, min: 1, max: 100 },
        permissions: { type: rolePermissionsSchema, default: () => ({}) },
        // Which logs holders may read: all, their team, their own, or their modules only.
        logScope: { type: String, enum: LOG_SCOPES, default: 'own' },
        // May holders create staff IDs (always of a lower level)?
        canCreateStaff: { type: Boolean, default: false },
        // Optional allow-list of roles holders may assign. Empty = any lower-level role.
        creatableRoleIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'AdminRole', default: [] },
        // Seeded from the role matrix. Owner is locked; the rest can be edited.
        isSystem: { type: Boolean, default: false },
        isOwner: { type: Boolean, default: false },
        isDeleted: { type: Boolean, default: false },
        createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    },
    { collection: 'admin_roles', timestamps: true }
);

export const AdminRole = mongoose.models.AdminRole || mongoose.model('AdminRole', adminRoleSchema);
