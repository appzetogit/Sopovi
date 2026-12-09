import mongoose from 'mongoose';

/**
 * Append-only activity log. Nobody (owner included) can edit or delete an entry
 * through the app: every update/delete path on this model throws.
 */
const actorSchema = new mongoose.Schema(
    {
        id: { type: mongoose.Schema.Types.ObjectId, default: null },
        type: { type: String, enum: ['admin', 'user', 'system', 'anonymous'], default: 'system' },
        name: { type: String, default: '' },
        email: { type: String, default: '' },
        roleName: { type: String, default: '' },
        roleSlug: { type: String, default: '' },
        level: { type: Number, default: null },
        isOwner: { type: Boolean, default: false },
    },
    { _id: false }
);

const auditLogSchema = new mongoose.Schema(
    {
        actor: { type: actorSchema, default: () => ({}) },
        // e.g. seller.approve, staff.create, admin.login_failed
        action: { type: String, required: true },
        // Permission section the action belongs to (drives "module" log scope).
        section: { type: String, default: '' },
        target: {
            type: { type: String, default: '' },
            id: { type: String, default: '' },
            label: { type: String, default: '' },
        },
        zoneId: { type: mongoose.Schema.Types.ObjectId, default: null },
        before: { type: mongoose.Schema.Types.Mixed, default: null },
        after: { type: mongoose.Schema.Types.Mixed, default: null },
        changes: { type: [String], default: [] },
        reason: { type: String, default: '' },
        outcome: { type: String, enum: ['success', 'failure', 'denied'], default: 'success' },
        message: { type: String, default: '' },
        ip: { type: String, default: '' },
        userAgent: { type: String, default: '' },
        requestId: { type: String, default: '' },
        method: { type: String, default: '' },
        path: { type: String, default: '' },
        statusCode: { type: Number, default: null },
        source: { type: String, enum: ['service', 'api'], default: 'service' },
    },
    { collection: 'audit_logs', timestamps: { createdAt: true, updatedAt: false }, minimize: false }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ 'actor.id': 1, createdAt: -1 });
auditLogSchema.index({ 'target.type': 1, 'target.id': 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ section: 1, createdAt: -1 });
auditLogSchema.index({ zoneId: 1, createdAt: -1 });

const refuse = function refuse(next) {
    const err = new Error('Activity log entries cannot be changed or deleted');
    err.statusCode = 403;
    next(err);
};
for (const op of [
    'updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace',
    'deleteOne', 'deleteMany', 'findOneAndDelete',
]) {
    auditLogSchema.pre(op, refuse);
}
auditLogSchema.pre('save', function onlyInsert(next) {
    if (!this.isNew) return refuse(next);
    return next();
});

export const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
