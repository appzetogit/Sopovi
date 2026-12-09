import mongoose from 'mongoose';
import { accountStatusPlugin } from '../kyc/accountStatus.plugin.js';

// Reseller / affiliate. A reseller is a customer (User) with a reseller ID on
// top: same phone login, plus a code to share, commission and payouts.

const { ObjectId } = mongoose.Schema.Types;

const resellerSchema = new mongoose.Schema(
    {
        userId: { type: ObjectId, ref: 'User', required: true, unique: true },
        name: { type: String, trim: true, required: true },
        phone: { type: String, trim: true, default: '' },
        email: { type: String, trim: true, lowercase: true, default: '' },
        /** Shared in links (?ref=CODE). Upper-case letters and digits. */
        code: { type: String, required: true, unique: true, uppercase: true, trim: true },
        tier: { type: String, trim: true, default: 'standard' },
        /** How they joined: open sign-up, another reseller's code, or an admin invite. */
        joinedVia: { type: String, enum: ['open', 'referral', 'invite'], default: 'open' },
        referredBy: { type: ObjectId, ref: 'Reseller', default: null, index: true },
        inviteId: { type: ObjectId, ref: 'ResellerInvite', default: null },
        // KYC (Phase 3 documents for type "reseller").
        panNumber: { type: String, trim: true, uppercase: true, default: '' },
        nameOnPan: { type: String, trim: true, default: '' },
        panImage: { type: String, default: '' },
        accountNumber: { type: String, trim: true, default: '' },
        ifscCode: { type: String, trim: true, uppercase: true, default: '' },
        accountHolderName: { type: String, trim: true, default: '' },
        upiId: { type: String, trim: true, default: '' },
        // Legacy-style status kept in step with accountStatus by the plugin.
        status: { type: String, default: 'pending' },
    },
    { collection: 'resellers', timestamps: true }
);

resellerSchema.plugin(accountStatusPlugin, { type: 'reseller' });
resellerSchema.index({ accountStatus: 1, createdAt: -1 });

export const Reseller = mongoose.models.Reseller || mongoose.model('Reseller', resellerSchema);

/* ---------------- Settings (owner) ---------------- */

const settingsSchema = new mongoose.Schema(
    {
        key: { type: String, default: 'default', unique: true },
        enabled: { type: Boolean, default: true },
        /** open: anyone may sign up; invite_only: needs a reseller's code or an admin invite. */
        signupMode: { type: String, enum: ['open', 'invite_only'], default: 'open' },
        /** Commission % used when no category or tier rate applies. */
        defaultRate: { type: Number, default: 5, min: 0, max: 50 },
        /** Per-category %, beats the tier and default rates. */
        categoryRates: {
            type: [{ _id: false, categoryId: { type: ObjectId, ref: 'Category' }, rate: { type: Number, min: 0, max: 50 } }],
            default: [],
        },
        /** Tiers, each with its own %. A reseller's tier rate beats the default. */
        tiers: {
            type: [{ _id: false, key: { type: String, trim: true }, label: { type: String, trim: true }, rate: { type: Number, min: 0, max: 50 } }],
            default: () => [{ key: 'standard', label: 'Standard', rate: 5 }],
        },
        /** How long a link click counts for an order. */
        attributionDays: { type: Number, default: 7, min: 1, max: 90 },
        minPayout: { type: Number, default: 100, min: 0 },
        /** Payouts above this need a second admin to approve (maker-checker). */
        payoutCheckerAbove: { type: Number, default: 5000, min: 0 },
        /** Alert when this many attributed orders share a device or address within 7 days. */
        fraudRepeatThreshold: { type: Number, default: 3, min: 2, max: 50 },
        updatedById: { type: ObjectId, ref: 'Admin', default: null },
    },
    { collection: 'reseller_settings', timestamps: true }
);
export const ResellerSettings = mongoose.models.ResellerSettings || mongoose.model('ResellerSettings', settingsSchema);

/* ---------------- Admin invite links ---------------- */

const inviteSchema = new mongoose.Schema(
    {
        token: { type: String, required: true, unique: true },
        note: { type: String, trim: true, default: '' },
        tier: { type: String, trim: true, default: '' },
        createdById: { type: ObjectId, ref: 'Admin', required: true },
        createdByName: { type: String, default: '' },
        usedById: { type: ObjectId, ref: 'Reseller', default: null },
        usedAt: { type: Date, default: null },
        expiresAt: { type: Date, required: true },
    },
    { collection: 'reseller_invites', timestamps: true }
);
export const ResellerInvite = mongoose.models.ResellerInvite || mongoose.model('ResellerInvite', inviteSchema);

/* ---------------- Link clicks (attribution) ---------------- */

const clickSchema = new mongoose.Schema(
    {
        resellerId: { type: ObjectId, ref: 'Reseller', required: true, index: true },
        code: { type: String, required: true },
        target: { type: String, default: '' },
        ip: { type: String, default: '' },
        device: { type: String, default: '' },
        expiresAt: { type: Date, required: true },
    },
    { collection: 'reseller_clicks', timestamps: { createdAt: true, updatedAt: false } }
);
// Kept 30 days past the attribution window for reports, then removed.
clickSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
export const ResellerClick = mongoose.models.ResellerClick || mongoose.model('ResellerClick', clickSchema);

/* ---------------- Commission (one row per attributed order) ---------------- */

export const COMMISSION_STATUSES = ['pending', 'confirmed', 'reversed', 'rejected'];

const commissionSchema = new mongoose.Schema(
    {
        resellerId: { type: ObjectId, ref: 'Reseller', required: true, index: true },
        orderId: { type: ObjectId, ref: 'Order', required: true, unique: true },
        orderCode: { type: String, default: '' },
        customerId: { type: ObjectId, ref: 'User', default: null },
        clickId: { type: ObjectId, ref: 'ResellerClick', default: null },
        items: {
            type: [{
                _id: false,
                itemId: String, name: String, categoryId: ObjectId, categoryName: String,
                amount: Number, rate: Number, commission: Number,
            }],
            default: [],
        },
        orderAmount: { type: Number, default: 0 },
        amount: { type: Number, default: 0 },
        /** pending until the return window closes; confirmed then; reversed on cancel/return/refund; rejected (e.g. own order). */
        status: { type: String, enum: COMMISSION_STATUSES, default: 'pending', index: true },
        reason: { type: String, default: '' },
        confirmedAt: { type: Date, default: null },
        reversedAt: { type: Date, default: null },
        flagged: { type: Boolean, default: false, index: true },
        flagReason: { type: String, default: '' },
        deviceId: { type: String, default: '' },
        addressKey: { type: String, default: '' },
    },
    { collection: 'reseller_commissions', timestamps: true }
);
commissionSchema.index({ resellerId: 1, createdAt: -1 });
commissionSchema.index({ status: 1, createdAt: 1 });
export const ResellerCommission = mongoose.models.ResellerCommission || mongoose.model('ResellerCommission', commissionSchema);

/* ---------------- Payouts ---------------- */

export const PAYOUT_STATUSES = ['requested', 'checker_pending', 'approved', 'paid', 'rejected', 'cancelled'];
/** Statuses that hold money back from the balance. */
export const PAYOUT_HOLDING = ['requested', 'checker_pending', 'approved', 'paid'];

const payoutSchema = new mongoose.Schema(
    {
        resellerId: { type: ObjectId, ref: 'Reseller', required: true, index: true },
        amount: { type: Number, required: true, min: 1 },
        method: { type: String, enum: ['bank', 'upi'], required: true },
        destination: {
            accountNumber: String, ifscCode: String, accountHolderName: String, upiId: String,
        },
        status: { type: String, enum: PAYOUT_STATUSES, default: 'requested', index: true },
        approvals: {
            type: [{ _id: false, byId: ObjectId, byName: String, at: Date }],
            default: [],
        },
        reference: { type: String, trim: true, default: '' },
        reason: { type: String, trim: true, default: '' },
        decidedAt: { type: Date, default: null },
        paidAt: { type: Date, default: null },
    },
    { collection: 'reseller_payouts', timestamps: true }
);
export const ResellerPayout = mongoose.models.ResellerPayout || mongoose.model('ResellerPayout', payoutSchema);
