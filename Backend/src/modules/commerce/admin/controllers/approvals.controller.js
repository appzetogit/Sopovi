import { hydrateAdmin } from '../../../../core/roles/adminPermission.middleware.js';
import { getApprovalQueue, getApprovalCounts } from '../../../../core/approvals/approvalQueue.service.js';
import { getMakerCheckerSettings, updateMakerCheckerSettings } from '../../../../core/approvals/makerChecker.service.js';

const BOXES = ['waiting', 'sent', 'returned'];

export async function getQueueController(req, res, next) {
    try {
        const box = BOXES.includes(req.query.box) ? req.query.box : 'waiting';
        const data = await getApprovalQueue(await hydrateAdmin(req), box);
        res.status(200).json({ success: true, message: 'Approval queue fetched', data });
    } catch (e) { next(e); }
}

export async function getCountsController(req, res, next) {
    try {
        const data = await getApprovalCounts(await hydrateAdmin(req));
        res.status(200).json({ success: true, message: 'Approval counts fetched', data });
    } catch (e) { next(e); }
}

export async function getSettingsController(req, res, next) {
    try {
        res.status(200).json({ success: true, message: 'Maker-checker rules fetched', data: await getMakerCheckerSettings() });
    } catch (e) { next(e); }
}

export async function updateSettingsController(req, res, next) {
    try {
        const data = await updateMakerCheckerSettings(await hydrateAdmin(req), req.body || {});
        res.status(200).json({ success: true, message: 'Maker-checker rules saved', data });
    } catch (e) { next(e); }
}
