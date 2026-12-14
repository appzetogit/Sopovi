import { sendResponse } from '../../utils/response.js';
import { hydrateAdmin } from '../roles/adminPermission.middleware.js';
import * as sec from './adminSecurity.service.js';

const run = (fn, message) => async (req, res, next) => {
    try {
        return sendResponse(res, 200, message, await fn(req));
    } catch (error) {
        return next(error);
    }
};
const actor = (req) => hydrateAdmin(req);

/* Sign-in steps (public, under /auth). */
export const twoFactorLoginController = run(
    (req) => sec.adminTwoFactorLogin(req.body?.challengeToken, req.body?.code),
    'Admin login successful'
);
export const twoFactorSetupLoginController = run(
    (req) => sec.adminTwoFactorSetupLogin(req.body?.challengeToken, req.body?.code),
    'Two-step sign-in is on. Admin login successful'
);

/* My security page (/admin/security). */
export const getMySecurityController = run(async (req) => sec.getMySecurity(await actor(req), req.user?.sid), 'Security');
export const beginTwoFactorController = run(async (req) => sec.beginTwoFactorSetup(await actor(req)), 'Scan the QR code');
export const confirmTwoFactorController = run(async (req) => sec.confirmTwoFactorSetup(await actor(req), req.body?.code), 'Two-step sign-in is on');
export const disableTwoFactorController = run(async (req) => sec.disableMyTwoFactor(await actor(req), req.body || {}), 'Two-step sign-in is off');
export const backupCodesController = run(async (req) => sec.regenerateBackupCodes(await actor(req), req.body?.code), 'New backup codes');
export const endSessionController = run(async (req) => sec.endMySession(await actor(req), String(req.params.sid)), 'Signed out of that device');
export const endOtherSessionsController = run(async (req) => sec.endOtherSessions(await actor(req), req.user?.sid), 'Signed out of every other device');
export const updateSecuritySettingsController = run(async (req) => sec.updateSecuritySettings(await actor(req), req.body || {}), 'Login security rules saved');
export const securityAlertsController = run(async (req) => sec.getSecurityAlerts(await actor(req), req.query || {}), 'Security alerts');

/* Staff (/admin/sub-admins/:id/...). */
export const staffSessionsController = run(async (req) => sec.listStaffSessions(await actor(req), req.params.id), 'Sessions');
export const forceLogoutStaffController = run(async (req) => sec.forceLogoutStaff(await actor(req), req.params.id), 'Signed out everywhere');
export const setStaffPasswordController = run(async (req) => sec.setStaffPassword(await actor(req), req.params.id, req.body || {}), 'Password changed');
export const resetStaffTwoFactorController = run(async (req) => sec.resetStaffTwoFactor(await actor(req), req.params.id), 'Two-step sign-in reset');
