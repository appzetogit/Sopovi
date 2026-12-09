import { Admin } from './admin.model.js';
import { RefreshToken } from '../refreshTokens/refreshToken.model.js';
import { AdminSession } from './adminSession.model.js';

export const ADMIN_SESSION_REVOKED_MESSAGE = 'Your admin session has ended. Please sign in again.';

/**
 * Admin tokens carry `sessionEpoch`. Admins stay signed in on many tabs and
 * machines at once, so signing in never bumps it; only revocation does
 * (deactivate, delete, password change). Tokens minted before this field
 * existed carry no epoch and are accepted while the account stays active.
 */
export const isAdminSessionLive = (admin, presentedEpoch) => {
    if (!admin || admin.isDeleted || admin.isActive === false) return false;
    if (presentedEpoch === undefined || presentedEpoch === null) return true;
    return Number(presentedEpoch) === (Number(admin.sessionEpoch) || 0);
};

/** Signs an admin out everywhere: live access tokens fail the epoch check and refresh tokens are deleted. */
export const revokeAdminSessions = async (adminId) => {
    if (!adminId) return;
    await Admin.updateOne({ _id: adminId }, { $inc: { sessionEpoch: 1 } });
    await RefreshToken.deleteMany({ userId: adminId });
    await AdminSession.updateMany({ adminId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: 'revoked' } });
};
