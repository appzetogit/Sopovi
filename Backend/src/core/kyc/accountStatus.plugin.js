import mongoose from 'mongoose';
import { ACCOUNT_STATUSES, DOC_STATUSES, DOCUMENTS, toLegacyStatus, fromLegacyStatus } from './accountStatus.constants.js';

const kycDocSchema = new mongoose.Schema(
    {
        status: { type: String, enum: DOC_STATUSES, default: 'pending' },
        reason: { type: String, default: null, trim: true },
        submittedAt: { type: Date, default: null },
        reviewedAt: { type: Date, default: null },
        reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
        reviewedByName: { type: String, default: null },
    },
    { _id: false }
);

const historySchema = new mongoose.Schema(
    {
        from: { type: String, default: null },
        to: { type: String, required: true },
        action: { type: String, required: true },
        reason: { type: String, default: null },
        byType: { type: String, enum: ['admin', 'self', 'system'], default: 'system' },
        byId: { type: mongoose.Schema.Types.ObjectId, default: null },
        byName: { type: String, default: null },
        at: { type: Date, default: Date.now },
    },
    { _id: false }
);

const UPDATE_OPS = ['updateOne', 'updateMany', 'findOneAndUpdate'];

/**
 * Adds the shared account status, status history and per-document KYC state
 * to a model, and keeps the older `status` field in step with it:
 *  - setting `status` (old code paths) updates `accountStatus`, and the reverse;
 *  - changing any field of a KYC document sends that document back to "pending".
 */
export function accountStatusPlugin(schema, { type }) {
    const docs = DOCUMENTS[type];
    const kycShape = {};
    for (const d of docs) kycShape[d.key] = { type: kycDocSchema, default: undefined };

    schema.add({
        accountStatus: { type: String, enum: ACCOUNT_STATUSES, index: true },
        statusReason: { type: String, default: null, trim: true },
        statusChangedAt: { type: Date, default: null },
        statusHistory: { type: [historySchema], default: [] },
        // Maker-checker: the admin who prepared this ID (null when the owner signed up themselves).
        preparedById: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null, index: true },
        preparedByName: { type: String, default: null },
        preparedAt: { type: Date, default: null },
        kyc: { type: new mongoose.Schema(kycShape, { _id: false }), default: () => ({}) },
    });

    schema.pre('save', function syncOnSave() {
        if (this.isNew && this.accountStatus) {
            // Created with an explicit account status (e.g. a draft): it decides.
            this.status = toLegacyStatus(type, this.accountStatus);
        } else if (this.isNew || this.isModified('status') || this.isModified('accountStatus')) {
            if (this.isModified('accountStatus') && this.accountStatus && !this.isModified('status')) {
                this.status = toLegacyStatus(type, this.accountStatus);
            } else if (!this.accountStatus || this.isModified('status')) {
                this.accountStatus = fromLegacyStatus(type, this.status);
            }
        }
        const now = new Date();
        for (const d of docs) {
            if (this.isModified(`kyc.${d.key}`)) continue;
            if (d.fields.some((f) => this.isModified(f)) && d.present(this)) {
                this.set(`kyc.${d.key}`, { status: 'pending', reason: null, submittedAt: now });
            }
        }
    });

    for (const op of UPDATE_OPS) {
        schema.pre(op, async function syncOnUpdate() {
            const update = this.getUpdate();
            if (!update || Array.isArray(update)) return;
            // Plain keys are a $set; move them there so there is one place to look.
            const $set = { ...(update.$set || {}) };
            for (const k of Object.keys(update)) {
                if (!k.startsWith('$')) {
                    $set[k] = update[k];
                    delete update[k];
                }
            }
            const $unset = update.$unset || {};
            const touched = (f) => Object.prototype.hasOwnProperty.call($set, f) || Object.prototype.hasOwnProperty.call($unset, f);
            const touchesPrefix = (p) => Object.keys($set).some((k) => k === p || k.startsWith(`${p}.`));

            if (touched('status') && !touched('accountStatus') && $set.status) {
                $set.accountStatus = fromLegacyStatus(type, $set.status);
                $set.statusChangedAt = new Date();
            } else if (touched('accountStatus') && !touched('status') && $set.accountStatus) {
                $set.status = toLegacyStatus(type, $set.accountStatus);
            }

            // A document goes back to "pending" only when one of its fields gets a
            // new, non-empty value; re-saving the same value changes nothing.
            const filled = (v) => v !== undefined && v !== null && v !== '';
            const candidates = docs.filter((d) => !touchesPrefix(`kyc.${d.key}`) && !touchesPrefix('kyc')
                && d.fields.some((f) => Object.prototype.hasOwnProperty.call($set, f) && filled($set[f])));
            if (candidates.length && op !== 'updateMany') {
                const fields = [...new Set(candidates.flatMap((d) => d.fields))].join(' ');
                const current = await this.model.findOne(this.getQuery()).setOptions({ includeDeleted: true }).select(fields).lean();
                const norm = (v) => (v instanceof Date ? v.toISOString() : v === undefined || v === null ? '' : String(v));
                const now = new Date();
                for (const d of candidates) {
                    const changed = d.fields.some((f) => Object.prototype.hasOwnProperty.call($set, f) && filled($set[f])
                        && (!current || norm($set[f]) !== norm(current[f])));
                    if (changed) $set[`kyc.${d.key}`] = { status: 'pending', reason: null, submittedAt: now };
                }
            }
            if (Object.keys($set).length) update.$set = $set;
            this.setUpdate(update);
        });
    }
}
