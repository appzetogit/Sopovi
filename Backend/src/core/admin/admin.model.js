import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { config } from '../../config/env.js';
import { ADMIN_ACTIONS, ADMIN_PERMISSION_SECTIONS } from '../../constants/permissions.js';

const adminPermissionsSchema = new mongoose.Schema(
    Object.fromEntries(
        ADMIN_PERMISSION_SECTIONS.map((section) => [
            section,
            {
                type: [String],
                enum: ADMIN_ACTIONS,
                default: []
            }
        ])
    ),
    { _id: false, strict: true }
);

const adminSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true
        },
        password: {
            type: String,
            required: true
        },
        name: { type: String, trim: true, default: '' },
        phone: { type: String, trim: true, default: '' },
        profileImage: { type: String, trim: true, default: '' },
        fcmTokens: {
            type: [String],
            default: []
        },
        fcmTokenMobile: {
            type: [String],
            default: []
        },
        role: {
            type: String,
            default: 'ADMIN'
        },
        adminType: {
            type: String,
            enum: ['super_admin', 'sub_admin'],
            default: 'super_admin'
        },
        // Legacy per-person grid. Used only while an admin has no roleId.
        permissions: {
            type: adminPermissionsSchema,
            default: () => ({})
        },
        // Role-based access (core/admin/adminAccess.js computes the effective set).
        roleId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'AdminRole',
            default: null,
            index: true
        },
        // Per-person overrides on top of the role.
        extraPermissions: {
            type: adminPermissionsSchema,
            default: () => ({})
        },
        revokedPermissions: {
            type: adminPermissionsSchema,
            default: () => ({})
        },
        // "Team" for team-scoped logs and staff lists: everyone who reports to you.
        reportsTo: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Admin',
            default: null,
            index: true
        },
        isActive: {
            type: Boolean,
            default: true
        },
        isDeleted: {
            type: Boolean,
            default: false
        },
        // Maker-checker for staff IDs: who prepared this ID and who approved it.
        // pending/returned IDs stay inactive until a second person approves them.
        approval: {
            status: { type: String, enum: ['pending', 'approved', 'returned'], default: undefined },
            preparedById: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
            preparedByName: { type: String, default: null },
            preparedAt: { type: Date, default: null },
            decidedById: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
            decidedByName: { type: String, default: null },
            decidedAt: { type: Date, default: null },
            reason: { type: String, default: null },
        },
        // Zone (hub) / pincode / category access. Empty lists mean "no limit";
        // see core/scope/adminScope.js.
        scope: {
            zoneIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Zone' }], default: [] },
            pincodes: { type: [String], default: [] },
            categoryIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Category' }], default: [] },
        },
        // Login security (core/admin/adminSecurity.service.js).
        security: {
            failedLogins: { type: Number, default: 0 },
            lockedUntil: { type: Date, default: null },
            twoFactorEnabled: { type: Boolean, default: false },
            // AES-GCM sealed TOTP secret; pending = set up but not confirmed yet.
            twoFactorSecret: { type: String, default: null, select: false },
            twoFactorPendingSecret: { type: String, default: null, select: false },
            twoFactorPendingAt: { type: Date, default: null },
            // sessionEpoch when it was made: a password change ends the old setup key.
            twoFactorPendingEpoch: { type: Number, default: null },
            twoFactorLastStep: { type: Number, default: null, select: false },
            twoFactorEnabledAt: { type: Date, default: null },
            backupCodes: { type: [String], default: [], select: false },
            mustChangePassword: { type: Boolean, default: false },
            passwordChangedAt: { type: Date, default: null },
        },
        // Bumped to sign the admin out everywhere (see core/admin/adminSession.js).
        sessionEpoch: {
            type: Number,
            default: 0
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Admin',
            default: null
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Admin',
            default: null
        },
        servicesAccess: {
            type: [String],
            enum: ['commerce', 'quickCommerce', 'taxi'],
            default: ['commerce']
        }
    },
    {
        collection: 'admins',
        timestamps: true
    }
);

adminSchema.index({ servicesAccess: 1 });
adminSchema.index({ adminType: 1, isDeleted: 1, isActive: 1 });

// Older scripts wrote 'quick' / 'shop' (and other legacy values). Map them to the
// current names before validation so any save (password change, profile) works.
const SERVICE_ALIASES = { quick: 'quickCommerce', shop: 'commerce', food: 'commerce' };
const SERVICES = ['commerce', 'quickCommerce', 'taxi'];
adminSchema.pre('validate', function (next) {
    if (Array.isArray(this.servicesAccess)) {
        const mapped = [...new Set(this.servicesAccess.map((s) => SERVICE_ALIASES[s] || s).filter((s) => SERVICES.includes(s)))];
        const current = [...this.servicesAccess];
        if (mapped.length !== current.length || mapped.some((s, i) => s !== current[i])) {
            this.servicesAccess = mapped.length ? mapped : ['commerce'];
        }
    }
    next();
});

adminSchema.pre('save', async function (next) {
    if (!this.isModified('password')) {
        return next();
    }

    const salt = await bcrypt.genSalt(config.bcryptSaltRounds);
    this.password = await bcrypt.hash(this.password, salt);
    next();
});

adminSchema.methods.comparePassword = function (candidatePassword) {
    return bcrypt.compare(candidatePassword, this.password);
};

export const Admin = mongoose.model('Admin', adminSchema);

