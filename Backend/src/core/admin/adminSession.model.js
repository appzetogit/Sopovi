import mongoose from 'mongoose';

// One row per signed-in admin device. The refresh token is stored only as a
// SHA-256 hash and is replaced on every refresh (rotation). Access tokens carry
// `sid`; a revoked row ends that device's session on its next request.
const adminSessionSchema = new mongoose.Schema(
    {
        adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true, index: true },
        sid: { type: String, required: true, unique: true },
        refreshHash: { type: String, required: true, index: true },
        // The previous hash stays good for a short grace period, so two tabs
        // refreshing at the same moment don't sign each other out.
        prevRefreshHash: { type: String, default: null, index: true },
        rotatedAt: { type: Date, default: null },
        device: { type: String, default: '' },
        ip: { type: String, default: '' },
        lastSeenAt: { type: Date, default: Date.now },
        expiresAt: { type: Date, required: true },
        revokedAt: { type: Date, default: null },
        revokedReason: { type: String, default: null },
    },
    { collection: 'admin_sessions', timestamps: true }
);

adminSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AdminSession = mongoose.models.AdminSession || mongoose.model('AdminSession', adminSessionSchema);
