import mongoose from 'mongoose';
import { Seller } from '../../modules/commerce/seller/models/seller.model.js';
import { DeliveryPartner } from '../../modules/commerce/delivery/models/deliveryPartner.model.js';
import { Reseller } from '../reseller/reseller.model.js';
import { Admin } from '../admin/admin.model.js';
import { AdminRole } from '../admin/adminRole.model.js';
import { buildAccess, hasPermission } from '../admin/adminAccess.js';
import { canManage } from '../admin/staff.service.js';
import { documentsOf } from '../kyc/accountStatus.service.js';
import { ACCOUNT_STATUS_LABELS, DOCUMENTS, PERMISSIONS } from '../kyc/accountStatus.constants.js';
import { getMakerCheckerSettings } from './makerChecker.service.js';

// One list of IDs waiting on someone: sellers, riders and staff.
//   waiting  – things this admin can act on (and did not prepare themselves)
//   sent     – things this admin prepared that are still waiting
//   returned – things sent back to this admin to fix

const LIMIT = 300;
const REVIEW_STATES = ['pending', 'under_review', 'on_hold'];
const can = (viewer, type, need) => {
    if (viewer.isOwner) return true;
    const [section, action] = PERMISSIONS[type][need];
    return hasPermission(viewer, section, action);
};

const ageOf = (since, slaHours) => {
    const hours = since ? (Date.now() - new Date(since).getTime()) / 36e5 : 0;
    return { ageHours: Math.round(hours * 10) / 10, overdue: hours > slaHours };
};

const idItem = (type, r, slaHours, extra = {}) => {
    const since = r.statusChangedAt || r.preparedAt || r.createdAt;
    return {
        type,
        id: String(r._id),
        name: type === 'seller' ? r.sellerName : r.name || r.phone,
        status: r.accountStatus,
        statusLabel: ACCOUNT_STATUS_LABELS[r.accountStatus] || r.accountStatus,
        reason: r.statusReason || null,
        preparedByName: r.preparedByName || (type === 'rider' ? 'Self sign-up' : type === 'seller' && !r.preparedById ? 'Self sign-up' : null),
        zoneId: r.zoneId || null,
        since,
        ...ageOf(since, slaHours),
        ...extra,
    };
};

const staffItem = (a, roleName, slaHours) => {
    const since = a.approval?.preparedAt || a.createdAt;
    return {
        type: 'staff',
        id: String(a._id),
        name: a.name || a.email,
        email: a.email,
        roleName,
        status: a.approval?.status,
        statusLabel: a.approval?.status === 'returned' ? 'Sent back' : 'Waiting for approval',
        reason: a.approval?.status === 'returned' ? a.approval?.reason : null,
        preparedByName: a.approval?.preparedByName || null,
        since,
        ...ageOf(since, slaHours),
    };
};

const SELLER_FIELDS = 'sellerName accountStatus statusReason statusChangedAt preparedById preparedByName preparedAt zoneId createdAt statusHistory';
const RIDER_FIELDS = 'name phone accountStatus statusReason statusChangedAt preparedById preparedByName preparedAt zoneId createdAt';

/** Live stores that changed a document (bank, PAN, GST…): still selling, but the new one is unchecked. */
async function liveStoresWithChangedDocuments(sla) {
    const docs = DOCUMENTS.seller;
    const stores = await Seller.find({ accountStatus: 'active', $or: docs.map((d) => ({ [`kyc.${d.key}.status`]: 'pending' })) })
        .select([SELLER_FIELDS, 'kyc', ...docs.flatMap((d) => d.fields)].join(' ')).limit(LIMIT).lean();
    return stores.flatMap((r) => {
        const waiting = documentsOf('seller', r, { forOwner: true }).filter((d) => d.status === 'pending');
        if (!waiting.length) return [];
        const since = waiting.map((d) => r.kyc?.[d.key]?.submittedAt).filter(Boolean).sort((a, b) => a - b)[0] || r.statusChangedAt || r.createdAt;
        return [idItem('seller', r, sla, {
            statusLabel: `Live – check ${waiting.map((d) => d.label).join(', ')}`,
            since,
            ...ageOf(since, sla),
        })];
    });
}

export async function getApprovalQueue(viewer, box = 'waiting') {
    const settings = await getMakerCheckerSettings();
    const sla = settings.slaHours;
    const me = new mongoose.Types.ObjectId(String(viewer._id));
    const items = [];

    if (box === 'waiting') {
        if (can(viewer, 'seller', 'verify') || can(viewer, 'seller', 'activate')) {
            const notMine = viewer.isOwner || !settings.seller ? {} : { preparedById: { $ne: me } };
            const sellers = await Seller.find({ accountStatus: { $in: REVIEW_STATES }, ...notMine })
                .select(SELLER_FIELDS).sort({ statusChangedAt: 1 }).limit(LIMIT).lean();
            items.push(...sellers.map((r) => idItem('seller', r, sla)));
        }
        if (can(viewer, 'seller', 'verify')) items.push(...await liveStoresWithChangedDocuments(sla));
        if (can(viewer, 'rider', 'verify') || can(viewer, 'rider', 'activate')) {
            const notMine = viewer.isOwner || !settings.rider ? {} : { preparedById: { $ne: me } };
            const riders = await DeliveryPartner.find({ accountStatus: { $in: REVIEW_STATES }, ...notMine })
                .select(RIDER_FIELDS).sort({ statusChangedAt: 1 }).limit(LIMIT).lean();
            items.push(...riders.map((r) => idItem('rider', r, sla)));
        }
        if (can(viewer, 'reseller', 'verify') || can(viewer, 'reseller', 'activate')) {
            const notMine = viewer.isOwner || !settings.reseller ? {} : { preparedById: { $ne: me } };
            const resellers = await Reseller.find({ accountStatus: { $in: REVIEW_STATES }, ...notMine })
                .select(RIDER_FIELDS).sort({ statusChangedAt: 1 }).limit(LIMIT).lean();
            items.push(...resellers.map((r) => idItem('reseller', r, sla)));
        }
        if (viewer.isOwner || hasPermission(viewer, 'staff_management', 'edit')) {
            const staff = await Admin.find({ 'approval.status': 'pending', isDeleted: { $ne: true } })
                .select('-password').limit(LIMIT).lean();
            const roles = new Map((await AdminRole.find({}).lean()).map((r) => [String(r._id), r]));
            for (const a of staff) {
                const target = buildAccess(a, roles.get(String(a.roleId)) || null);
                if (!canManage(viewer, target)) continue;
                const mine = String(a.approval?.preparedById) === String(viewer._id);
                if (mine && !viewer.isOwner && settings.staff) continue;
                items.push(staffItem(a, roles.get(String(a.roleId))?.name, sla));
            }
        }
    } else if (box === 'sent' || box === 'returned') {
        const sellerStates = box === 'sent' ? REVIEW_STATES : ['draft', 'need_reupload'];
        const sellers = await Seller.find({ preparedById: me, accountStatus: { $in: sellerStates } })
            .select(SELLER_FIELDS).sort({ statusChangedAt: -1 }).limit(LIMIT).lean();
        for (const r of sellers) {
            // "Returned" drafts are ones a checker sent back; a fresh draft is still to be submitted.
            const lastAction = r.statusHistory?.at(-1)?.action;
            const returned = r.accountStatus === 'need_reupload' || lastAction === 'return_to_maker';
            if (box === 'returned' && !returned && r.accountStatus !== 'draft') continue;
            items.push(idItem('seller', r, sla, { notSubmitted: r.accountStatus === 'draft' && !returned }));
        }
        const staff = await Admin.find({
            'approval.preparedById': me,
            'approval.status': box === 'sent' ? 'pending' : 'returned',
            isDeleted: { $ne: true },
        }).select('-password').limit(LIMIT).lean();
        const roles = new Map((await AdminRole.find({}).lean()).map((r) => [String(r._id), r]));
        items.push(...staff.map((a) => staffItem(a, roles.get(String(a.roleId))?.name, sla)));
    } else {
        return { items: [], box, slaHours: sla };
    }

    items.sort((a, b) => new Date(a.since) - new Date(b.since));
    return {
        box,
        slaHours: sla,
        rules: { seller: settings.seller, staff: settings.staff, rider: settings.rider, reseller: settings.reseller },
        items: items.map(({ statusHistory, ...rest }) => rest),
    };
}

/** Counts for the three tabs. */
export async function getApprovalCounts(viewer) {
    const [waiting, sent, returned] = await Promise.all(
        ['waiting', 'sent', 'returned'].map((b) => getApprovalQueue(viewer, b))
    );
    return {
        waiting: waiting.items.length,
        overdue: waiting.items.filter((i) => i.overdue).length,
        sent: sent.items.length,
        returned: returned.items.length,
    };
}
