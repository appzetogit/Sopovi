import mongoose from 'mongoose';
import { Seller } from '../../modules/commerce/seller/models/seller.model.js';
import { Reseller } from '../reseller/reseller.model.js';
import { DeliveryPartner } from '../../modules/commerce/delivery/models/deliveryPartner.model.js';
import { RefreshToken } from '../refreshTokens/refreshToken.model.js';
import { Notification } from '../notifications/models/notification.model.js';
import { revokeAllSellerSessions } from '../auth/sessionVersion.js';
import { hasPermission } from '../admin/adminAccess.js';
import { recordAudit } from '../audit/audit.service.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../auth/errors.js';
import { assertNotOwnWork, ownWorkBlock } from '../approvals/makerChecker.service.js';
import { logger } from '../../utils/logger.js';
import {
    ACCOUNT_STATUS_LABELS,
    DOCUMENTS,
    PERMISSIONS,
    TRANSITIONS,
    fromLegacyStatus,
    toLegacyStatus,
} from './accountStatus.constants.js';

const MODELS = { seller: Seller, rider: DeliveryPartner, reseller: Reseller };
const OWNER_TYPE = { seller: 'SELLER', rider: 'DELIVERY_PARTNER', reseller: 'USER' };
const TYPE_LABEL = { seller: 'store', rider: 'delivery partner account', reseller: 'reseller ID' };
// A reseller is a customer account with a reseller ID on top: messages go to the customer.
const ownerIdOf = (type, r) => (type === 'reseller' ? r.userId : r._id);

const modelFor = (type) => {
    const model = MODELS[type];
    if (!model) throw new ValidationError(`Unknown ID type "${type}"`);
    return model;
};
const nameOf = (type, r) => (type === 'seller' ? r?.sellerName || r?.ownerName : r?.name || r?.phone) || '';
export const currentStatus = (type, r) => r?.accountStatus || fromLegacyStatus(type, r?.status);
const clean = (s) => (typeof s === 'string' ? s.trim() : '');

const load = async (type, id) => {
    if (!mongoose.Types.ObjectId.isValid(String(id))) throw new NotFoundError('Record not found');
    const r = await modelFor(type).findById(id).lean();
    if (!r) throw new NotFoundError('Record not found');
    return r;
};

const DETAIL_LABELS = {
    nameOnAadhaar: 'Name', nameOnPan: 'Name', gstLegalName: 'Legal name', gstAddress: 'Address', fssaiExpiry: 'Expiry',
    accountHolderName: 'Name', bankAccountHolderName: 'Name', ifscCode: 'IFSC', bankIfscCode: 'IFSC', bankName: 'Bank',
    accountType: 'Type', upiId: 'UPI',
};

/** Each KYC document with its review state. `forOwner` leaves out reviewer details. */
export function documentsOf(type, r, { forOwner = false } = {}) {
    return DOCUMENTS[type].map((d) => {
        const present = d.present(r);
        const state = r?.kyc?.[d.key] || {};
        const item = {
            key: d.key,
            label: d.label,
            required: Boolean(d.required(r)),
            present,
            status: present ? state.status || 'pending' : 'missing',
            reason: state.status === 'rejected' ? state.reason || null : null,
            submittedAt: state.submittedAt || null,
            reviewedAt: state.reviewedAt || null,
        };
        if (!forOwner) {
            item.number = d.number ? r?.[d.number] || null : null;
            item.files = d.files.map((f) => ({ field: f, url: r?.[f] || null })).filter((f) => f.url);
            item.reviewedByName = state.reviewedByName || null;
            // The rest of the document's text (IFSC, UPI ID, name on card…), so a change to it can be checked.
            item.details = d.fields
                .filter((f) => f !== d.number && DETAIL_LABELS[f] && r?.[f])
                .map((f) => ({ label: DETAIL_LABELS[f], value: r[f] instanceof Date ? r[f].toISOString().slice(0, 10) : String(r[f]) }));
        }
        return item;
    });
}

/** Documents that stop the ID from going Active. */
export function activationBlockers(type, r) {
    return documentsOf(type, r)
        .filter((d) => d.required && d.status !== 'verified')
        .map((d) => ({ key: d.key, label: d.label, status: d.status }));
}

const canDo = (viewer, type, need) => {
    if (!viewer) return false;
    if (viewer.isOwner) return true;
    const [section, action] = PERMISSIONS[type][need];
    return hasPermission(viewer, section, action);
};

export async function getAccountKyc(type, id, viewer) {
    const r = await load(type, id);
    const status = currentStatus(type, r);
    const blockers = activationBlockers(type, r);
    const selfBlock = await ownWorkBlock(type, r.preparedById, viewer);
    const actions = Object.entries(TRANSITIONS)
        .filter(([, t]) => t.from.includes(status) && canDo(viewer, type, t.need))
        .filter(([, t]) => !t.preparedOnly || r.preparedById)
        .map(([key, t]) => {
            const blockedBy = t.guard && blockers.length ? blockers.map((b) => b.label) : [];
            if (key === 'activate' && selfBlock) blockedBy.push(selfBlock);
            return { key, label: t.label, to: t.to, reasonRequired: t.reason, blockedBy };
        });
    return {
        id: String(r._id),
        type,
        name: nameOf(type, r),
        accountStatus: status,
        statusLabel: ACCOUNT_STATUS_LABELS[status],
        statusReason: r.statusReason || (['rejected', 'suspended'].includes(status) ? r.rejectionReason || null : null),
        statusChangedAt: r.statusChangedAt || null,
        history: [...(r.statusHistory || [])].reverse(),
        documents: documentsOf(type, r),
        blockers,
        actions,
        canReviewDocuments: canDo(viewer, type, 'verify'),
        preparedBy: r.preparedById ? { id: String(r.preparedById), name: r.preparedByName, at: r.preparedAt } : null,
    };
}

/** What the seller or rider sees about their own account. */
export async function getOwnAccountKyc(type, id) {
    const r = await load(type, id);
    const status = currentStatus(type, r);
    return {
        accountStatus: status,
        statusLabel: ACCOUNT_STATUS_LABELS[status],
        statusReason: r.statusReason || (['rejected', 'suspended'].includes(status) ? r.rejectionReason || null : null),
        documents: documentsOf(type, r, { forOwner: true }),
        toFix: documentsOf(type, r, { forOwner: true }).filter((d) => d.status === 'rejected' || (d.required && d.status === 'missing')),
    };
}

const actorFields = (viewer) => ({
    byType: viewer ? 'admin' : 'system',
    byId: viewer?._id || null,
    byName: viewer?.name || viewer?.email || null,
});

/** Mark one document verified or rejected. */
export async function reviewDocument(type, id, docKey, { decision, reason } = {}, viewer) {
    if (!canDo(viewer, type, 'verify')) throw new ForbiddenError('You are not allowed to verify documents');
    const def = DOCUMENTS[type]?.find((d) => d.key === docKey);
    if (!def) throw new ValidationError(`Unknown document "${docKey}"`);
    if (!['verified', 'rejected'].includes(decision)) throw new ValidationError('decision must be "verified" or "rejected"');
    const why = clean(reason);
    if (decision === 'rejected' && !why) throw new ValidationError('Give a reason so the applicant knows what to fix');

    const r = await load(type, id);
    if (!def.present(r)) throw new ValidationError(`${def.label} has not been uploaded`);
    // A reseller signs themselves up; the first admin to check a document is the maker.
    if (type === 'reseller') {
        const { markResellerPreparedBy } = await import('../reseller/reseller.service.js');
        await markResellerPreparedBy(r._id, viewer);
    }
    const before = r.kyc?.[docKey] || { status: 'pending' };
    const now = new Date();
    const next = {
        status: decision,
        reason: decision === 'rejected' ? why : null,
        submittedAt: before.submittedAt || null,
        reviewedAt: now,
        reviewedBy: viewer?._id || null,
        reviewedByName: viewer?.name || viewer?.email || null,
    };
    await modelFor(type).updateOne({ _id: r._id }, { $set: { [`kyc.${docKey}`]: next } });
    await recordAudit({
        action: `kyc.document_${decision}`,
        section: PERMISSIONS[type].verify[0],
        targetType: type,
        targetId: r._id,
        targetLabel: `${nameOf(type, r)} – ${def.label}`,
        zoneId: r.zoneId,
        before: { document: docKey, status: before.status, reason: before.reason || null },
        after: { document: docKey, status: next.status, reason: next.reason },
        reason: why,
    });
    // Other statuses tell the owner when the ID moves (re-upload, on hold); a live store doesn't move.
    if (type === 'seller' && decision === 'rejected' && currentStatus(type, r) === 'active') {
        await notifyLiveStoreOfRejection(r, def.label, why);
    }
    return getAccountKyc(type, id, viewer);
}

const MESSAGES = {
    active: (type, name) => ({ title: 'Your account is active', message: `${name ? `"${name}" ` : ''}has been approved. You can start now.`, category: 'account_approved' }),
    on_hold: (type, name, reason) => ({ title: 'Your application is on hold', message: `Your ${TYPE_LABEL[type]} is on hold. Reason: ${reason}`, category: 'account_on_hold' }),
    need_reupload: (type, name, reason, docs) => ({
        title: 'Please re-upload documents',
        message: `Please upload again: ${docs.join(', ')}.${reason ? ` ${reason}` : ''}`,
        category: 'account_need_reupload',
    }),
    rejected: (type, name, reason) => ({ title: 'Update on your application', message: `Your ${TYPE_LABEL[type]} was not approved. Reason: ${reason}`, category: 'account_rejected' }),
    suspended: (type, name, reason) => ({ title: 'Your account is suspended', message: `Your ${TYPE_LABEL[type]} has been suspended. Reason: ${reason}`, category: 'account_suspended' }),
};

async function notifyLiveStoreOfRejection(r, label, reason) {
    const title = `Please correct your ${label}`;
    const message = `Your ${label} could not be verified. Reason: ${reason}. Your store is still live.`;
    try {
        await Notification.create({
            ownerType: OWNER_TYPE.seller,
            ownerId: r._id,
            title,
            message,
            link: '/seller/outlet-info',
            category: 'document_rejected',
            source: 'ACCOUNT_STATUS',
            metadata: { accountStatus: 'active', reason, documents: [label] },
        });
        const { notifyOwnerSafely } = await import('../notifications/firebase.service.js');
        await notifyOwnerSafely({ ownerType: OWNER_TYPE.seller, ownerId: r._id }, { title, body: message, data: { type: 'document_rejected', link: '/seller/outlet-info' } });
    } catch (e) {
        logger.warn(`[KYC] could not tell store ${r._id} about a rejected document: ${e?.message}`);
    }
}

async function notifyOwner(type, r, to, reason, rejectedDocs) {
    const build = MESSAGES[to];
    if (!build) return;
    const { title, message, category } = build(type, nameOf(type, r), reason, rejectedDocs);
    const ownerType = OWNER_TYPE[type];
    try {
        await Notification.create({
            ownerType,
            ownerId: ownerIdOf(type, r),
            title,
            message,
            link: type === 'seller' ? '/seller/pending-verification' : type === 'reseller' ? '/reseller' : '/delivery',
            category,
            source: 'ACCOUNT_STATUS',
            metadata: { accountStatus: to, reason: reason || null, documents: rejectedDocs || [] },
        });
    } catch (e) {
        logger.warn(`[KYC] inbox notification failed for ${type} ${r._id}: ${e?.message}`);
    }
    try {
        const { notifyOwnerSafely } = await import('../notifications/firebase.service.js');
        await notifyOwnerSafely(
            { ownerType, ownerId: ownerIdOf(type, r) },
            { title, body: message, data: { type: `account_${to}`, accountStatus: to, reason: reason || '' } }
        );
    } catch (e) {
        logger.warn(`[KYC] push failed for ${type} ${r._id}: ${e?.message}`);
    }
}

/** Sign the account out everywhere (suspend / reject). */
async function revokeSessions(type, id) {
    // A suspended reseller ID keeps its customer login; the reseller panel checks the status.
    if (type === 'reseller') return;
    if (type === 'seller') {
        await revokeAllSellerSessions(id);
    } else {
        await DeliveryPartner.updateOne({ _id: id }, { $inc: { tokenVersion: 1 }, $set: { availabilityStatus: 'offline' } });
    }
    await RefreshToken.deleteMany({ userId: id });
}

/** Seller: an approval also publishes a location change waiting for review. */
function sellerPendingLocation(r, $set, $unset) {
    if (r.locationUpdateStatus !== 'pending' || !r.pendingLocation) return;
    const p = r.pendingLocation;
    $set.location = p;
    for (const k of ['addressLine1', 'addressLine2', 'area', 'city', 'state', 'pincode', 'landmark']) $set[k] = p[k] || r[k] || '';
    if (r.pendingZoneId) $set.zoneId = r.pendingZoneId;
    $set.locationUpdateStatus = 'approved';
    $set.locationUpdateReviewedAt = new Date();
    Object.assign($unset, { pendingLocation: 1, pendingZoneId: 1, locationUpdateRequestedAt: 1, locationRejectionReason: 1 });
}

/**
 * Move an ID from one status to another.
 *   opts.rejectDocuments – [{ key, reason }] to reject in the same step (re-upload requests)
 *   opts.system          – no admin; used for automatic moves
 */
export async function changeAccountStatus(type, id, action, { reason, rejectDocuments } = {}, viewer, opts = {}) {
    const t = TRANSITIONS[action];
    if (!t) throw new ValidationError(`Unknown action "${action}"`);
    if (!opts.system && !canDo(viewer, type, t.need)) {
        throw new ForbiddenError(`You are not allowed to ${t.label.toLowerCase()} this ID`);
    }
    let r = await load(type, id);
    const from = currentStatus(type, r);
    if (!t.from.includes(from)) {
        throw new ValidationError(`Can't ${t.label.toLowerCase()}: this ID is ${ACCOUNT_STATUS_LABELS[from]}`);
    }
    const why = clean(reason);
    if (t.reason && !why) throw new ValidationError('A reason is required for this action');
    if (t.preparedOnly && !r.preparedById) throw new ValidationError('This ID was not prepared by staff, so there is no one to send it back to');
    // Maker-checker: the person who prepared the ID can't be the one who approves it.
    if (action === 'activate' && !opts.system) await assertNotOwnWork(type, r.preparedById, viewer);

    if (Array.isArray(rejectDocuments) && rejectDocuments.length) {
        for (const d of rejectDocuments) {
            await reviewDocument(type, id, d.key, { decision: 'rejected', reason: clean(d.reason) || why }, viewer);
        }
        r = await load(type, id);
    }

    const docs = documentsOf(type, r);
    const rejected = docs.filter((d) => d.status === 'rejected');
    if (action === 'request_reupload' && !rejected.length) {
        throw new ValidationError('Reject at least one document first, so the applicant knows what to upload again');
    }
    if (t.guard) {
        const blockers = activationBlockers(type, r);
        if (blockers.length) {
            throw new ValidationError(
                `Verify every required document first: ${blockers.map((b) => `${b.label} (${b.status})`).join(', ')}`,
                { blockers }
            );
        }
    }

    const now = new Date();
    const $set = {
        accountStatus: t.to,
        status: toLegacyStatus(type, t.to),
        statusReason: t.to === 'active' ? null : why || null,
        statusChangedAt: now,
    };
    const $unset = {};
    if (t.to === 'active') {
        $set.approvedAt = now;
        Object.assign($unset, { rejectedAt: 1, rejectionReason: 1 });
        if (type === 'seller') sellerPendingLocation(r, $set, $unset);
    } else if (t.to === 'rejected' || t.to === 'suspended') {
        $set.rejectedAt = now;
        $set.rejectionReason = why;
        if (type === 'seller') $set.approvedAt = null;
    }
    const entry = { from, to: t.to, action, reason: why || null, at: now, ...actorFields(opts.system ? null : viewer) };
    const update = { $set, $push: { statusHistory: entry } };
    if (Object.keys($unset).length) update.$unset = $unset;
    const res = await modelFor(type).updateOne({ _id: r._id, accountStatus: r.accountStatus ?? { $exists: false } }, update);
    if (!res.matchedCount) throw new ValidationError('This ID was changed by someone else just now. Reload and try again.');

    if (t.to === 'rejected' || t.to === 'suspended') await revokeSessions(type, r._id);
    await notifyOwner(type, r, t.to, why, rejected.map((d) => d.label));
    await recordAudit({
        action: `${type}.${action}`,
        section: PERMISSIONS[type][t.need][0],
        targetType: type,
        targetId: r._id,
        targetLabel: nameOf(type, r),
        zoneId: r.zoneId,
        before: { accountStatus: from, status: r.status },
        after: { accountStatus: t.to, status: $set.status },
        reason: why,
        actor: opts.system ? { type: 'system', name: 'System' } : undefined,
    });
    return opts.system ? null : getAccountKyc(type, id, viewer);
}

/**
 * After the seller or rider uploads documents again: if some are still
 * rejected the account waits for those; once none are, it goes back to the
 * review queue.
 */
export async function afterOwnerResubmit(type, id) {
    try {
        const r = await modelFor(type).findById(id).lean();
        if (!r) return;
        const status = currentStatus(type, r);
        if (!['pending', 'need_reupload', 'on_hold', 'under_review'].includes(status)) return;
        const stillRejected = documentsOf(type, r).filter((d) => d.status === 'rejected');
        const to = stillRejected.length ? 'need_reupload' : 'pending';
        if (to === status) return;
        if (to === 'pending' && status !== 'need_reupload') return;
        const now = new Date();
        await modelFor(type).updateOne(
            { _id: r._id },
            {
                $set: { accountStatus: to, status: toLegacyStatus(type, to), statusChangedAt: now, statusReason: to === 'pending' ? null : r.statusReason },
                $push: {
                    statusHistory: {
                        from: status, to, action: to === 'pending' ? 'resubmitted' : 'still_needs_reupload',
                        reason: null, byType: 'self', byId: r._id, byName: nameOf(type, r), at: now,
                    },
                },
            }
        );
        if (to === 'pending') {
            await recordAudit({
                action: `${type}.resubmitted`,
                section: PERMISSIONS[type].verify[0],
                targetType: type,
                targetId: r._id,
                targetLabel: nameOf(type, r),
                zoneId: r.zoneId,
                before: { accountStatus: status },
                after: { accountStatus: to },
                actor: { type: OWNER_TYPE[type].toLowerCase(), id: r._id, name: nameOf(type, r) },
            });
        }
    } catch (e) {
        logger.warn(`[KYC] afterOwnerResubmit failed for ${type} ${id}: ${e?.message}`);
    }
}

/**
 * One-time move of existing records to the new status set. Records already
 * moved are skipped, so it is safe on every start.
 *   approved → active (documents present at that time count as verified)
 *   rejected with "Disabled by admin" → suspended, other rejected → rejected
 *   rider deactivated → suspended
 */
export async function migrateAccountStatuses() {
    const result = {};
    for (const type of Object.keys(MODELS)) {
        const col = modelFor(type).collection;
        const cursor = col.find({ accountStatus: { $exists: false } });
        let moved = 0;
        for await (const r of cursor) {
            let to = fromLegacyStatus(type, r.status);
            if (type === 'seller' && r.status === 'rejected' && r.rejectionReason === 'Disabled by admin') to = 'suspended';
            const $set = { accountStatus: to, statusChangedAt: r.approvedAt || r.rejectedAt || r.updatedAt || new Date() };
            if (to === 'suspended') {
                $set.status = toLegacyStatus(type, to);
                $set.statusReason = r.rejectionReason || null;
            }
            if (to === 'rejected') $set.statusReason = r.rejectionReason || null;
            if (to === 'active' || to === 'suspended') {
                for (const d of DOCUMENTS[type]) {
                    if (d.present(r) && !r.kyc?.[d.key]) {
                        $set[`kyc.${d.key}`] = {
                            status: 'verified', reason: null, submittedAt: null,
                            reviewedAt: r.approvedAt || null, reviewedBy: null,
                            reviewedByName: 'Approved before document checks',
                        };
                    }
                }
            }
            $set.statusHistory = [{
                from: null, to, action: 'migrated', reason: 'Moved to the new status set',
                byType: 'system', byId: null, byName: 'System', at: new Date(),
            }];
            await col.updateOne({ _id: r._id, accountStatus: { $exists: false } }, { $set });
            moved += 1;
        }
        result[type] = moved;
    }
    if (result.seller || result.rider) logger.info(`[KYC] account statuses migrated: ${JSON.stringify(result)}`);
    return result;
}

/**
 * The older approve / reject / ban buttons and endpoints, mapped onto the
 * status moves so they follow the same rules (document check, reason, history).
 *   decision: 'approve' | 'reject' | 'disable' | 'enable'
 * Returns the updated record, or null when the record is not found.
 */
export async function legacyDecision(type, id, decision, reason, viewer) {
    let r;
    try { r = await load(type, id); } catch { return null; }
    const status = currentStatus(type, r);
    const why = clean(reason);
    let steps;
    if (decision === 'approve' || decision === 'enable') {
        if (status === 'active') steps = [];
        else if (status === 'suspended') steps = [['reactivate', why || 'Reactivated by admin']];
        else if (status === 'rejected' || status === 'draft') {
            const blockers = activationBlockers(type, r);
            if (blockers.length) {
                throw new ValidationError(
                    `Verify every required document first: ${blockers.map((b) => `${b.label} (${b.status})`).join(', ')}`,
                    { blockers }
                );
            }
            steps = [['submit', why], ['activate', why]];
        } else if (status === 'need_reupload') {
            throw new ValidationError('Waiting for the applicant to upload documents again; resume the review first');
        } else steps = [['activate', why]];
    } else {
        if (!why) throw new ValidationError('A reason is required');
        if (status === 'active') steps = [['suspend', why]];
        else if (status === 'suspended' || status === 'rejected') steps = [];
        else steps = [['reject', why]];
    }
    for (const [action, rs] of steps) await changeAccountStatus(type, id, action, { reason: rs }, viewer);
    return modelFor(type).findById(id).lean();
}
