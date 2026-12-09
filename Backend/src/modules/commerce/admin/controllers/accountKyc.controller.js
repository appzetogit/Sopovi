import { hydrateAdmin } from '../../../../core/roles/adminPermission.middleware.js';
import { getAccountKyc, reviewDocument, changeAccountStatus } from '../../../../core/kyc/accountStatus.service.js';
import { ACCOUNT_STATUS_LABELS, TRANSITIONS } from '../../../../core/kyc/accountStatus.constants.js';

// Account status and per-document KYC for sellers and riders.
// The service checks the exact permission (verify / approve) for each move.

const TYPES = { sellers: 'seller', seller: 'seller', riders: 'rider', rider: 'rider', delivery: 'rider', resellers: 'reseller', reseller: 'reseller' };
const typeOf = (req) => TYPES[String(req.params.type || '').toLowerCase()];
const bad = (res) => res.status(400).json({ success: false, message: 'Unknown ID type' });

export async function getAccountKycController(req, res, next) {
    try {
        const type = typeOf(req);
        if (!type) return bad(res);
        const viewer = await hydrateAdmin(req);
        const data = await getAccountKyc(type, req.params.id, viewer);
        res.status(200).json({ success: true, message: 'Account status fetched', data });
    } catch (e) { next(e); }
}

export async function reviewDocumentController(req, res, next) {
    try {
        const type = typeOf(req);
        if (!type) return bad(res);
        const viewer = await hydrateAdmin(req);
        const data = await reviewDocument(type, req.params.id, req.params.doc, req.body || {}, viewer);
        res.status(200).json({ success: true, message: req.body?.decision === 'rejected' ? 'Document rejected' : 'Document verified', data });
    } catch (e) { next(e); }
}

export async function changeAccountStatusController(req, res, next) {
    try {
        const type = typeOf(req);
        if (!type) return bad(res);
        const viewer = await hydrateAdmin(req);
        const { action, reason, rejectDocuments } = req.body || {};
        const data = await changeAccountStatus(type, req.params.id, action, { reason, rejectDocuments }, viewer);
        res.status(200).json({ success: true, message: `${TRANSITIONS[action]?.label || 'Status'}: now ${ACCOUNT_STATUS_LABELS[data.accountStatus]}`, data });
    } catch (e) { next(e); }
}
