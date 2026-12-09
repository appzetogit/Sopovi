import express from 'express';
import { sendResponse } from '../../utils/response.js';
import { hydrateAdmin } from '../roles/adminPermission.middleware.js';
import { authMiddleware } from '../auth/auth.middleware.js';
import { requireRoles } from '../roles/role.middleware.js';
import { User } from '../users/user.model.js';
import * as svc from './reseller.service.js';

const run = (fn, message, status = 200) => async (req, res, next) => {
    try {
        return sendResponse(res, status, message, await fn(req));
    } catch (error) {
        return next(error);
    }
};
const admin = (req) => hydrateAdmin(req);
const userId = (req) => req.user?.userId;

/* ---- Reseller panel in the customer app: /api/v1/reseller (USER token) ---- */
export const resellerUserRoutes = express.Router();
resellerUserRoutes.use(authMiddleware, requireRoles('USER'));
resellerUserRoutes.get('/me', run(async (req) => {
    await svc.settleCommissions({ resellerId: (await svc.getMyReseller(userId(req))).reseller?.id || null, limit: 300 }).catch(() => {});
    return svc.getMyReseller(userId(req));
}, 'Reseller'));
resellerUserRoutes.post('/signup', run(async (req) => {
    const user = await User.findById(userId(req)).select('name phone email').lean();
    return svc.signUpReseller(user, req.body || {});
}, 'Reseller ID created', 201));
resellerUserRoutes.patch('/me', run((req) => svc.updateMyReseller(userId(req), req.body || {}), 'Saved'));
resellerUserRoutes.get('/commissions', run((req) => svc.listMyCommissions(userId(req), req.query || {}), 'Commission'));
resellerUserRoutes.get('/payouts', run((req) => svc.listMyPayouts(userId(req)), 'Payouts'));
resellerUserRoutes.post('/payouts', run((req) => svc.requestPayout(userId(req), req.body || {}), 'Payout requested', 201));

/* ---- Public: a share link was opened. /api/v1/reseller-links/click ---- */
export const resellerPublicRoutes = express.Router();
resellerPublicRoutes.post('/click', run((req) => svc.recordClick(req.body || {}), 'Link recorded'));

/* ---- Admin: /api/v1/admin/resellers ---- */
export const listResellersController = run(async (req) => svc.adminListResellers(await admin(req), req.query || {}), 'Resellers');
export const getResellerController = run(async (req) => {
    await svc.settleCommissions({ resellerId: req.params.id, limit: 300 }).catch(() => {});
    return svc.adminGetReseller(await admin(req), req.params.id);
}, 'Reseller');
export const setTierController = run(async (req) => svc.adminSetTier(await admin(req), req.params.id, String(req.body?.tier || '')), 'Tier changed');
export const getSettingsController = run(async () => svc.getResellerSettings(), 'Reseller rules');
export const updateSettingsController = run(async (req) => svc.updateResellerSettings(await admin(req), req.body || {}), 'Reseller rules saved');
export const listInvitesController = run(async (req) => svc.adminListInvites(await admin(req)), 'Invites');
export const createInviteController = run(async (req) => svc.adminCreateInvite(await admin(req), req.body || {}), 'Invite link created', 201);
export const listCommissionsController = run(async (req) => svc.adminListCommissions(await admin(req), req.query || {}), 'Commission');
export const reverseCommissionController = run(async (req) => svc.adminReverseCommission(await admin(req), req.params.id, req.body?.reason), 'Commission reversed');
export const listPayoutsController = run(async (req) => svc.adminListPayouts(await admin(req), req.query || {}), 'Payouts');
export const approvePayoutController = run(async (req) => svc.adminApprovePayout(await admin(req), req.params.id), 'Payout approved');
export const rejectPayoutController = run(async (req) => svc.adminRejectPayout(await admin(req), req.params.id, req.body?.reason), 'Payout rejected');
export const markPaidController = run(async (req) => svc.adminMarkPayoutPaid(await admin(req), req.params.id, req.body?.reference), 'Payout marked paid');
export const settleNowController = run(async (req) => {
    const a = await admin(req);
    if (!a?.isOwner) {
        const { hasPermission } = await import('../admin/adminAccess.js');
        if (!hasPermission(a, 'reseller_management', 'approve')) throw Object.assign(new Error('Forbidden: insufficient permissions'), { statusCode: 403 });
    }
    return svc.settleCommissions({});
}, 'Commission updated');
