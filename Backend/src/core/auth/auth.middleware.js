import { verifyAccessToken } from './token.util.js';
import { sendError } from '../../utils/response.js';
import { User } from '../users/user.model.js';
import { Seller } from '../../modules/commerce/seller/models/seller.model.js';
import { DeliveryPartner } from '../../modules/commerce/delivery/models/deliveryPartner.model.js';
import { isSessionVersionValid, SESSION_REVOKED_MESSAGE } from './sessionVersion.js';
import { logger } from '../../utils/logger.js';
import { loadAdminAccess } from '../admin/adminAccess.js';
import { setAuditActor, restoreAuditContext } from '../audit/auditContext.js';
import { setRequestScope } from '../scope/adminScope.js';
import { isAdminDeviceSessionLive } from '../admin/adminSecurity.service.js';
import { isAdminSessionLive, ADMIN_SESSION_REVOKED_MESSAGE } from '../admin/adminSession.js';

export const requireAdmin = (req, res, next) => {
    if (req.user?.role !== 'ADMIN') {
        return sendError(res, 403, 'Admin access required');
    }
    next();
};

/**
 * Accounts whose sessions are version-checked: single-device for USER and
 * DELIVERY_PARTNER, up to MAX_SELLER_SESSIONS devices for SELLER.
 *
 * Admins are intentionally absent: the panel is routinely used across several
 * browser tabs and machines, so evicting the others on each sign-in would be a
 * regression rather than a safeguard.
 */
const SESSION_SCOPED_MODELS = {
    USER: User,
    SELLER: Seller,
    DELIVERY_PARTNER: DeliveryPartner
};

export const authMiddleware = (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : null;

    if (!token) {
        return sendError(res, 401, 'Authentication token missing');
    }

    let decoded;
    try {
        decoded = verifyAccessToken(token);
    } catch (error) {
        return sendError(res, 401, 'Invalid or expired token');
    }

    req.user = {
        userId: decoded.userId,
        role: decoded.role,
        adminType: decoded.adminType,
        ...(decoded.sid ? { sid: decoded.sid } : {})
    };

    if (decoded.role === 'ADMIN') {
        // Checked on every request so a deactivated, deleted or signed-out admin
        // loses access at once instead of when the access token expires.
        return Promise.all([loadAdminAccess(decoded.userId), isAdminDeviceSessionLive(decoded.sid)])
            .then(([admin, deviceLive]) => {
                if (!deviceLive || !isAdminSessionLive(admin, decoded.sessionEpoch)) {
                    return sendError(res, 401, ADMIN_SESSION_REVOKED_MESSAGE);
                }
                req.user.adminType = admin.adminType || 'super_admin';
                req.adminAccess = admin;
                // Re-enter the request context first: a Redis-backed limiter before
                // this route may have dropped it, and the scope filter lives there.
                return restoreAuditContext(req, res, () => {
                    setAuditActor(admin);
                    setRequestScope(admin);
                    next();
                });
            })
            .catch(() => sendError(res, 401, 'Authentication failed'));
    }

    const model = SESSION_SCOPED_MODELS[decoded.role];
    if (!model) return next();

    // One indexed lookup of two small fields. USER already paid for this to check
    // isActive; the version travels in the same query rather than a second round
    // trip, and the other two roles now share the same path.
    model
        .findById(decoded.userId)
        .select('isActive tokenVersion sessionVersions')
        .lean()
        .then((doc) => {
            if (!doc) return sendError(res, 401, 'Account not found');
            if (decoded.role === 'USER' && doc.isActive === false) {
                return sendError(res, 401, 'User account is deactivated');
            }

            // A token minted before the latest login belongs to a device that has
            // since been replaced (sellers: before the latest MAX_SELLER_SESSIONS
            // logins — see isSessionVersionValid).
            //
            // Tokens issued BEFORE this feature shipped carry no version at all.
            // Treating those as 0 would sign every existing user out the moment a
            // single new login bumped anyone; instead they are accepted until the
            // account next logs in, which is when the eviction genuinely applies.
            if (!isSessionVersionValid(decoded.role, doc, decoded.tokenVersion)) {
                logger.warn(
                    `[AUTH-REVOKED] ${decoded.role} id=${decoded.userId} presentedVersion=${decoded.tokenVersion} currentTokenVersion=${doc?.tokenVersion} liveSessions=${JSON.stringify(doc?.sessionVersions || [])}`
                );
                return sendError(res, 401, SESSION_REVOKED_MESSAGE);
            }

            return next();
        })
        .catch(() => sendError(res, 401, 'Authentication failed'));
};
export const optionalAuth = (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : null;

    if (!token) {
        return next();
    }

    try {
        const decoded = verifyAccessToken(token);
        req.user = {
            userId: decoded.userId,
            role: decoded.role,
            adminType: decoded.adminType
        };
        next();
    } catch (error) {
        // Silently ignore invalid tokens in optional auth
        next();
    }
};
