import crypto from 'crypto';
import mongoose from 'mongoose';
import {
    Reseller, ResellerSettings, ResellerInvite, ResellerClick, ResellerCommission, ResellerPayout,
    PAYOUT_HOLDING,
} from './reseller.model.js';
import { recordAudit, audited } from '../audit/audit.service.js';
import { getAuditContext } from '../audit/auditContext.js';
import { hasPermission } from '../admin/adminAccess.js';
import { getOwnAccountKyc, afterOwnerResubmit, documentsOf } from '../kyc/accountStatus.service.js';
import { getMakerCheckerSettings } from '../approvals/makerChecker.service.js';
import { ValidationError, ForbiddenError, NotFoundError } from '../auth/errors.js';
import { logger } from '../../utils/logger.js';

// Phase 7: reseller / affiliate IDs.
//  - Sign-up (open, through a reseller's code, or an admin invite) with PAN and
//    bank/UPI checked through the Phase 3 KYC flow; activation can need a second admin.
//  - A shared link records a click; an order placed within the attribution window
//    carries the reseller. Commission is per line: category rate, else tier rate,
//    else the default rate.
//  - Commission stays pending until the return window after delivery closes, then
//    confirmed; a cancel, return or refund reverses it.
//  - Payouts from the confirmed balance; large ones need two admins.
//  - No commission on your own orders; repeated orders from one device or address raise an alert.

const DAY = 864e5;
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ''));
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);

/* ---------------- Settings ---------------- */

let settingsCache = null;
export const clearResellerSettingsCache = () => { settingsCache = null; };

export async function getResellerSettings() {
    if (settingsCache && settingsCache.at > Date.now() - 30_000) return settingsCache.value;
    let doc = await ResellerSettings.findOne({ key: 'default' }).lean();
    if (!doc) doc = (await ResellerSettings.create({ key: 'default' })).toObject();
    const value = {
        enabled: doc.enabled !== false,
        signupMode: doc.signupMode || 'open',
        defaultRate: Number(doc.defaultRate ?? 5),
        categoryRates: (doc.categoryRates || []).map((c) => ({ categoryId: String(c.categoryId), rate: Number(c.rate) })),
        tiers: (doc.tiers || []).map((t) => ({ key: t.key, label: t.label || t.key, rate: Number(t.rate) })),
        attributionDays: Number(doc.attributionDays ?? 7),
        minPayout: Number(doc.minPayout ?? 100),
        payoutCheckerAbove: Number(doc.payoutCheckerAbove ?? 5000),
        fraudRepeatThreshold: Number(doc.fraudRepeatThreshold ?? 3),
    };
    settingsCache = { at: Date.now(), value };
    return value;
}

const rateOk = (r) => Number.isFinite(Number(r)) && Number(r) >= 0 && Number(r) <= 50;

async function updateResellerSettings__impl(actor, body = {}) {
    if (!actor?.isOwner) throw new ForbiddenError('Only the owner sets reseller commission and rules');
    const set = { updatedById: actor._id };
    if (body.enabled !== undefined) set.enabled = Boolean(body.enabled);
    if (body.signupMode !== undefined) {
        if (!['open', 'invite_only'].includes(body.signupMode)) throw new ValidationError('signupMode must be open or invite_only');
        set.signupMode = body.signupMode;
    }
    if (body.defaultRate !== undefined) {
        if (!rateOk(body.defaultRate)) throw new ValidationError('Rates must be between 0 and 50 %');
        set.defaultRate = Number(body.defaultRate);
    }
    if (body.categoryRates !== undefined) {
        const list = Array.isArray(body.categoryRates) ? body.categoryRates : [];
        for (const c of list) {
            if (!isId(c.categoryId) || !rateOk(c.rate)) throw new ValidationError('Each category rate needs a category and a % between 0 and 50');
        }
        set.categoryRates = list.map((c) => ({ categoryId: oid(c.categoryId), rate: Number(c.rate) }));
    }
    if (body.tiers !== undefined) {
        const list = Array.isArray(body.tiers) ? body.tiers : [];
        const keys = new Set();
        for (const t of list) {
            const key = text(t.key, 40).toLowerCase();
            if (!key || keys.has(key) || !rateOk(t.rate)) throw new ValidationError('Each tier needs a unique name and a % between 0 and 50');
            keys.add(key);
        }
        if (!keys.has('standard')) throw new ValidationError('Keep a "standard" tier: new resellers start in it');
        set.tiers = list.map((t) => ({ key: text(t.key, 40).toLowerCase(), label: text(t.label || t.key, 60), rate: Number(t.rate) }));
    }
    for (const [k, min, max] of [['attributionDays', 1, 90], ['minPayout', 0, 1e7], ['payoutCheckerAbove', 0, 1e8], ['fraudRepeatThreshold', 2, 50]]) {
        if (body[k] === undefined) continue;
        const n = Number(body[k]);
        if (!Number.isFinite(n) || n < min || n > max) throw new ValidationError(`${k} must be between ${min} and ${max}`);
        set[k] = n;
    }
    await ResellerSettings.updateOne({ key: 'default' }, { $set: set }, { upsert: true });
    clearResellerSettingsCache();
    return getResellerSettings();
}
export const updateResellerSettings = audited(updateResellerSettings__impl, {
    action: 'reseller.settings_change', section: 'reseller_management', targetType: 'settings',
    idArg: () => 'reseller_settings', load: () => ResellerSettings.findOne({ key: 'default' }).lean(), label: () => 'Reseller rules',
});

/* ---------------- Balance ---------------- */

export async function balanceOf(resellerId) {
    const rid = oid(resellerId);
    const [byStatus, payouts] = await Promise.all([
        ResellerCommission.aggregate([{ $match: { resellerId: rid } }, { $group: { _id: '$status', sum: { $sum: '$amount' }, n: { $sum: 1 } } }]),
        ResellerPayout.aggregate([{ $match: { resellerId: rid } }, { $group: { _id: '$status', sum: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    ]);
    const c = Object.fromEntries(byStatus.map((r) => [r._id, r]));
    const p = Object.fromEntries(payouts.map((r) => [r._id, r]));
    const sumP = (statuses) => statuses.reduce((s, k) => s + (p[k]?.sum || 0), 0);
    const confirmed = c.confirmed?.sum || 0;
    return {
        pending: round2(c.pending?.sum || 0),
        confirmed: round2(confirmed),
        reversed: round2(c.reversed?.sum || 0),
        paid: round2(sumP(['paid'])),
        inPayout: round2(sumP(['requested', 'checker_pending', 'approved'])),
        available: round2(confirmed - sumP(PAYOUT_HOLDING)),
        orders: Object.values(c).reduce((s, r) => s + r.n, 0),
    };
}

/* ---------------- Customer side ---------------- */

const SAFE = 'userId name phone email code tier joinedVia accountStatus statusReason statusChangedAt createdAt panNumber nameOnPan panImage accountNumber ifscCode accountHolderName upiId';
const mask = (v) => (v ? `••••${String(v).slice(-4)}` : '');

const publicView = (r) => ({
    id: r._id, name: r.name, phone: r.phone, email: r.email, code: r.code, tier: r.tier, joinedVia: r.joinedVia,
    accountStatus: r.accountStatus, statusReason: r.statusReason || null, createdAt: r.createdAt,
    panNumber: r.panNumber ? mask(r.panNumber) : '', nameOnPan: r.nameOnPan, hasPanImage: Boolean(r.panImage),
    accountNumber: mask(r.accountNumber), ifscCode: r.ifscCode, accountHolderName: r.accountHolderName, upiId: r.upiId,
});

const newCode = async (name) => {
    const base = String(name || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'SOP';
    for (let i = 0; i < 8; i += 1) {
        const code = `${base}${crypto.randomInt(1000, 99999)}`;
        if (!(await Reseller.exists({ code }))) return code;
    }
    return `R${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
};

const KYC_FIELDS = ['panNumber', 'nameOnPan', 'panImage', 'accountNumber', 'ifscCode', 'accountHolderName', 'upiId'];
const readKycFields = (body = {}) => {
    const out = {};
    for (const k of KYC_FIELDS) if (body[k] !== undefined) out[k] = text(body[k], k === 'panImage' ? 600 : 80);
    if (out.panNumber !== undefined) {
        out.panNumber = out.panNumber.toUpperCase();
        if (out.panNumber && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(out.panNumber)) throw new ValidationError('PAN must look like ABCDE1234F');
    }
    if (out.ifscCode !== undefined) {
        out.ifscCode = out.ifscCode.toUpperCase();
        if (out.ifscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(out.ifscCode)) throw new ValidationError('IFSC must look like HDFC0001234');
    }
    if (out.accountNumber !== undefined && out.accountNumber && !/^\d{9,18}$/.test(out.accountNumber)) {
        throw new ValidationError('Bank account number must be 9 to 18 digits');
    }
    if (out.upiId !== undefined && out.upiId && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(out.upiId)) throw new ValidationError('UPI ID must look like name@bank');
    return out;
};

export async function getMyReseller(userId) {
    const settings = await getResellerSettings();
    const r = await Reseller.findOne({ userId: oid(userId) }).select(SAFE).lean();
    if (!r) {
        return { reseller: null, program: { enabled: settings.enabled, signupMode: settings.signupMode, defaultRate: settings.defaultRate, attributionDays: settings.attributionDays } };
    }
    const [kyc, balance] = await Promise.all([getOwnAccountKyc('reseller', r._id).catch(() => null), balanceOf(r._id)]);
    const tier = settings.tiers.find((t) => t.key === r.tier);
    return {
        reseller: publicView(r),
        kyc,
        balance,
        program: {
            enabled: settings.enabled, defaultRate: settings.defaultRate, tierRate: tier?.rate ?? null, tierLabel: tier?.label || r.tier,
            attributionDays: settings.attributionDays, minPayout: settings.minPayout,
        },
    };
}

export async function signUpReseller(user, body = {}) {
    const settings = await getResellerSettings();
    if (!settings.enabled) throw new ForbiddenError('The reseller programme is closed right now');
    if (await Reseller.exists({ userId: oid(user._id) })) throw new ValidationError('You already have a reseller ID');
    const name = text(body.name || user.name, 120);
    if (!name) throw new ValidationError('Your name is required');

    let joinedVia = 'open';
    let referredBy = null;
    let invite = null;
    const referralCode = text(body.referralCode, 30).toUpperCase();
    const inviteToken = text(body.inviteToken, 80);
    if (inviteToken) {
        invite = await ResellerInvite.findOne({ token: inviteToken, usedById: null, expiresAt: { $gt: new Date() } }).lean();
        if (!invite) throw new ValidationError('This invite link is not valid any more');
        joinedVia = 'invite';
    } else if (referralCode) {
        const ref = await Reseller.findOne({ code: referralCode, accountStatus: 'active' }).select('_id').lean();
        if (!ref) throw new ValidationError('That referral code is not valid');
        joinedVia = 'referral';
        referredBy = ref._id;
    } else if (settings.signupMode === 'invite_only') {
        throw new ForbiddenError("Sign-up needs a reseller's referral code or an invite link");
    }

    const kycFields = readKycFields(body);
    const complete = Boolean((kycFields.panNumber || kycFields.panImage) && (kycFields.accountNumber || kycFields.upiId));
    const now = new Date();
    const accountStatus = complete ? 'pending' : 'draft';
    const doc = await Reseller.create({
        userId: user._id, name, phone: text(user.phone, 20), email: text(body.email || user.email, 120).toLowerCase(),
        code: await newCode(name), tier: invite?.tier || 'standard', joinedVia, referredBy, inviteId: invite?._id || null,
        ...kycFields,
        accountStatus, statusChangedAt: now,
        statusHistory: [{ from: null, to: accountStatus, action: complete ? 'submit' : 'create', byType: 'self', byId: user._id, byName: name, at: now }],
    });
    if (invite) await ResellerInvite.updateOne({ _id: invite._id }, { $set: { usedById: doc._id, usedAt: now } });
    await recordAudit({
        action: 'reseller.signup', section: 'reseller_management', targetType: 'reseller', targetId: doc._id, targetLabel: name,
        message: `Joined via ${joinedVia}${referralCode ? ` (${referralCode})` : ''}`,
        actor: { id: user._id, type: 'user', name },
    });
    return getMyReseller(user._id);
}

export async function updateMyReseller(userId, body = {}) {
    const r = await Reseller.findOne({ userId: oid(userId) });
    if (!r) throw new NotFoundError('No reseller ID yet');
    if (['suspended', 'rejected'].includes(r.accountStatus)) throw new ForbiddenError('This reseller ID is closed. Contact support.');
    const set = readKycFields(body);
    if (body.name !== undefined && text(body.name, 120)) set.name = text(body.name, 120);
    if (body.email !== undefined) set.email = text(body.email, 120).toLowerCase();
    // The plugin resets a document's check when its fields change.
    await Reseller.updateOne({ _id: r._id }, { $set: set });
    const fresh = await Reseller.findById(r._id).lean();
    if (fresh.accountStatus === 'draft' && body.submit) {
        const missing = documentsOf('reseller', fresh).filter((d) => d.required && d.status === 'missing');
        if (missing.length) throw new ValidationError(`Add first: ${missing.map((d) => d.label).join(', ')}`);
        const now = new Date();
        await Reseller.updateOne({ _id: r._id }, {
            $set: { accountStatus: 'pending', status: 'pending', statusChangedAt: now },
            $push: { statusHistory: { from: 'draft', to: 'pending', action: 'submit', byType: 'self', byId: userId, byName: fresh.name, at: now } },
        });
    } else {
        await afterOwnerResubmit('reseller', r._id);
    }
    return getMyReseller(userId);
}

const requireMine = async (userId, { active = false } = {}) => {
    const r = await Reseller.findOne({ userId: oid(userId) }).lean();
    if (!r) throw new NotFoundError('No reseller ID yet');
    if (active && r.accountStatus !== 'active') throw new ForbiddenError('Your reseller ID is not active yet');
    return r;
};

export async function listMyCommissions(userId, query = {}) {
    const r = await requireMine(userId);
    const filter = { resellerId: r._id };
    if (query.status && ['pending', 'confirmed', 'reversed', 'rejected'].includes(query.status)) filter.status = query.status;
    const limit = Math.min(Number(query.limit) || 50, 200);
    const items = await ResellerCommission.find(filter).sort({ createdAt: -1 }).limit(limit)
        .select('orderCode orderAmount amount status reason createdAt confirmedAt reversedAt items').lean();
    return { items };
}

export async function listMyPayouts(userId) {
    const r = await requireMine(userId);
    const items = await ResellerPayout.find({ resellerId: r._id }).sort({ createdAt: -1 }).limit(100)
        .select('amount method status reference reason createdAt paidAt').lean();
    return { items };
}

export async function requestPayout(userId, body = {}) {
    const r = await requireMine(userId, { active: true });
    const settings = await getResellerSettings();
    const amount = round2(body.amount);
    if (!(amount > 0)) throw new ValidationError('Enter an amount');
    if (amount < settings.minPayout) throw new ValidationError(`The smallest payout is ₹${settings.minPayout}`);
    if (await ResellerPayout.exists({ resellerId: r._id, status: { $in: ['requested', 'checker_pending', 'approved'] } })) {
        throw new ValidationError('You already have a payout in progress');
    }
    const { available } = await balanceOf(r._id);
    if (amount > available) throw new ValidationError(`You can withdraw up to ₹${available}`);
    const docs = Object.fromEntries(documentsOf('reseller', r).map((d) => [d.key, d]));
    if (docs.bank?.status !== 'verified') throw new ForbiddenError('Your bank / UPI details must be verified first');
    const method = body.method === 'upi' || (!r.accountNumber && r.upiId) ? 'upi' : 'bank';
    if (method === 'upi' && !r.upiId) throw new ValidationError('Add a UPI ID first');
    if (method === 'bank' && !r.accountNumber) throw new ValidationError('Add a bank account first');
    const payout = await ResellerPayout.create({
        resellerId: r._id, amount, method,
        destination: method === 'upi' ? { upiId: r.upiId } : { accountNumber: r.accountNumber, ifscCode: r.ifscCode, accountHolderName: r.accountHolderName },
    });
    await recordAudit({
        action: 'reseller.payout_request', section: 'payouts', targetType: 'reseller_payout', targetId: payout._id,
        targetLabel: `${r.name} ₹${amount}`, actor: { id: r.userId, type: 'user', name: r.name },
    });
    return { payout: payout.toObject(), balance: await balanceOf(r._id) };
}

/* ---------------- Attribution ---------------- */

/** A share link was opened. Returns the click to keep with the visitor for the window. */
export async function recordClick({ code, target } = {}) {
    const settings = await getResellerSettings();
    const clean = text(code, 30).toUpperCase();
    if (!settings.enabled || !clean) return { clickId: null };
    const r = await Reseller.findOne({ code: clean, accountStatus: 'active' }).select('_id code').lean();
    if (!r) return { clickId: null };
    const ctx = getAuditContext();
    const expiresAt = new Date(Date.now() + settings.attributionDays * DAY);
    const click = await ResellerClick.create({
        resellerId: r._id, code: r.code, target: text(target, 300), ip: ctx?.ip || '', device: text(ctx?.userAgent, 300), expiresAt,
    });
    return { clickId: String(click._id), code: r.code, expiresAt };
}

const addressKeyOf = (order) => {
    const a = order.deliveryAddress || {};
    const raw = [a.street, a.zipCode, a.phone].map((s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()).join('|');
    return raw.replace(/\|/g, '') ? crypto.createHash('sha1').update(raw).digest('hex') : '';
};

async function categoryChain(ids) {
    const { Category } = await import('../../modules/commerce/admin/models/category.model.js');
    const parent = new Map();
    let frontier = [...new Set(ids.filter(isId).map(String))];
    for (let depth = 0; depth < 6 && frontier.length; depth += 1) {
        const rows = await Category.find({ _id: { $in: frontier.map(oid) } }).select('parentId').lean();
        frontier = [];
        for (const c of rows) {
            const p = c.parentId ? String(c.parentId) : null;
            parent.set(String(c._id), p);
            if (p && !parent.has(p)) frontier.push(p);
        }
    }
    return (id) => {
        const chain = [];
        let cur = id ? String(id) : null;
        while (cur && chain.length < 8) {
            chain.push(cur);
            cur = parent.get(cur) || null;
        }
        return chain;
    };
}

/** The commission % for one order line. */
export function rateFor(settings, reseller, chainOfCategory) {
    const byCat = new Map(settings.categoryRates.map((c) => [c.categoryId, c.rate]));
    for (const id of chainOfCategory) if (byCat.has(id)) return byCat.get(id);
    const tier = settings.tiers.find((t) => t.key === reseller.tier);
    if (tier && Number.isFinite(tier.rate)) return tier.rate;
    return settings.defaultRate;
}

/**
 * Called right after an order is saved. Never throws: attribution must not
 * stop anyone from ordering.
 */
export async function attributeOrder(order, { resellerRef, deviceId } = {}) {
    try {
        if (!resellerRef || !isId(resellerRef) || !order?._id) return null;
        const settings = await getResellerSettings();
        if (!settings.enabled) return null;
        const click = await ResellerClick.findById(resellerRef).lean();
        if (!click || new Date(click.expiresAt) < new Date()) return null;
        const reseller = await Reseller.findById(click.resellerId).lean();
        if (!reseller || reseller.accountStatus !== 'active') return null;

        const chainOf = await categoryChain((order.items || []).map((i) => i.categoryId).filter(Boolean));
        const subtotal = (order.items || []).reduce((s, i) => s + Number(i.price || 0) * Number(i.quantity || 0), 0);
        const discount = Number(order.pricing?.discount || 0);
        const factor = subtotal > 0 ? Math.max(0, (subtotal - discount) / subtotal) : 1;
        const items = (order.items || []).map((i) => {
            const amount = round2(Number(i.price || 0) * Number(i.quantity || 0) * factor);
            const rate = rateFor(settings, reseller, chainOf(i.categoryId));
            return {
                itemId: i.itemId, name: i.name, categoryId: i.categoryId || null, categoryName: i.categoryName || '',
                amount, rate, commission: round2((amount * rate) / 100),
            };
        });
        const amount = round2(items.reduce((s, i) => s + i.commission, 0));
        const own = String(reseller.userId) === String(order.userId);
        const addressKey = addressKeyOf(order);

        let flagged = false;
        let flagReason = '';
        if (!own && (deviceId || addressKey)) {
            const or = [];
            if (deviceId) or.push({ deviceId });
            if (addressKey) or.push({ addressKey });
            const recent = await ResellerCommission.countDocuments({
                resellerId: reseller._id, createdAt: { $gte: new Date(Date.now() - 7 * DAY) }, $or: or,
            });
            if (recent + 1 >= settings.fraudRepeatThreshold) {
                flagged = true;
                flagReason = `${recent + 1} orders in 7 days from the same device or address`;
            }
        }

        const row = await ResellerCommission.create({
            resellerId: reseller._id, orderId: order._id, orderCode: order.orderId || String(order._id),
            customerId: order.userId, clickId: click._id, items, orderAmount: round2(subtotal * factor), amount,
            status: own ? 'rejected' : 'pending', reason: own ? 'Own order: no commission' : '',
            flagged, flagReason, deviceId: text(deviceId, 120), addressKey,
        });
        if (flagged) {
            await recordAudit({
                action: 'reseller.fraud_alert', section: 'reseller_management', targetType: 'reseller', targetId: reseller._id,
                targetLabel: reseller.name, outcome: 'failure', message: flagReason,
                actor: { type: 'system', name: 'Reseller checks' },
            });
        }
        return row;
    } catch (e) {
        logger.warn(`[reseller] attribution failed for order ${order?._id}: ${e?.message}`);
        return null;
    }
}

/* ---------------- Commission states ---------------- */

const deliveredAtOf = (o) => {
    const h = (o.statusHistory || []).filter((x) => x.to === 'delivered').at(-1);
    return h?.at || o.dispatch?.deliveredAt || (o.orderStatus === 'delivered' ? o.updatedAt : null);
};

/**
 * Moves commissions on: pending → confirmed once the return window after
 * delivery has closed; pending/confirmed → reversed on cancel, return or refund.
 */
export async function settleCommissions({ now = new Date(), resellerId = null, limit = 1000 } = {}) {
    const { Order } = await import('../../modules/commerce/orders/models/order.model.js');
    const { ReturnRequest } = await import('../../modules/commerce/orders/models/returnRequest.model.js');
    const { getReturnWindowDays } = await import('../../modules/commerce/orders/services/returnRequest.service.js');
    const windowDays = Number(await getReturnWindowDays()) || 0;
    const filter = {
        $or: [
            { status: 'pending' },
            { status: 'confirmed', confirmedAt: { $gte: new Date(now.getTime() - 90 * DAY) } },
        ],
    };
    if (resellerId) filter.resellerId = oid(resellerId);
    const rows = await ResellerCommission.find(filter).sort({ createdAt: 1 }).limit(limit).select('orderId status').lean();
    if (!rows.length) return { confirmed: 0, reversed: 0 };
    const ids = rows.map((r) => r.orderId);
    const scope = { skipScope: true };
    const [orders, returns] = await Promise.all([
        Order.find({ _id: { $in: ids } }).setOptions(scope).select('orderStatus statusHistory dispatch.deliveredAt refund updatedAt').lean(),
        ReturnRequest.find({ orderId: { $in: ids } }).setOptions(scope).select('orderId status').lean(),
    ]);
    const orderById = new Map(orders.map((o) => [String(o._id), o]));
    const retByOrder = new Map();
    for (const r of returns) {
        const k = String(r.orderId);
        retByOrder.set(k, [...(retByOrder.get(k) || []), r.status]);
    }
    let confirmed = 0;
    let reversed = 0;
    for (const row of rows) {
        const o = orderById.get(String(row.orderId));
        const rets = retByOrder.get(String(row.orderId)) || [];
        let reverseWhy = '';
        if (!o) reverseWhy = 'Order no longer exists';
        else if (String(o.orderStatus || '').startsWith('cancelled')) reverseWhy = 'Order cancelled';
        else if (o.refund?.status === 'processed' && Number(o.refund?.amount) > 0) reverseWhy = 'Order refunded';
        else if (rets.some((s) => ['approved', 'received', 'refunded', 'replaced'].includes(s))) reverseWhy = 'Order returned';
        if (reverseWhy) {
            const res = await ResellerCommission.updateOne(
                { _id: row._id, status: row.status },
                { $set: { status: 'reversed', reason: row.status === 'confirmed' ? `${reverseWhy} after it was confirmed` : reverseWhy, reversedAt: now } }
            );
            reversed += res.modifiedCount;
            continue;
        }
        if (row.status !== 'pending' || o.orderStatus !== 'delivered') continue;
        if (rets.includes('requested')) continue; // a return is being decided
        const at = deliveredAtOf(o);
        if (!at || new Date(at).getTime() + windowDays * DAY > now.getTime()) continue;
        const res = await ResellerCommission.updateOne({ _id: row._id, status: 'pending' }, { $set: { status: 'confirmed', confirmedAt: now, reason: '' } });
        confirmed += res.modifiedCount;
    }
    if (confirmed || reversed) logger.info(`[reseller] commissions confirmed=${confirmed} reversed=${reversed}`);
    return { confirmed, reversed };
}

/* ---------------- Admin ---------------- */

const assertCan = (actor, section, action) => {
    if (!hasPermission(actor, section, action)) throw new ForbiddenError('Forbidden: insufficient permissions');
};

export async function adminListResellers(actor, query = {}) {
    assertCan(actor, 'reseller_management', 'view');
    const filter = {};
    if (query.status) filter.accountStatus = String(query.status);
    const search = text(query.search, 60);
    if (search) {
        const rx = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
        filter.$or = [{ name: rx }, { phone: rx }, { code: rx }, { email: rx }];
    }
    const rows = await Reseller.find(filter).sort({ createdAt: -1 }).limit(Math.min(Number(query.limit) || 200, 500))
        .select('name phone email code tier joinedVia accountStatus statusChangedAt createdAt').lean();
    const ids = rows.map((r) => r._id);
    const sums = await ResellerCommission.aggregate([
        { $match: { resellerId: { $in: ids } } },
        { $group: { _id: { r: '$resellerId', s: '$status' }, sum: { $sum: '$amount' }, n: { $sum: 1 }, flagged: { $sum: { $cond: ['$flagged', 1, 0] } } } },
    ]);
    const stat = new Map();
    for (const s of sums) {
        const k = String(s._id.r);
        const cur = stat.get(k) || { orders: 0, pending: 0, confirmed: 0, flagged: 0 };
        cur.orders += s.n;
        cur.flagged += s.flagged;
        if (s._id.s === 'pending') cur.pending += s.sum;
        if (s._id.s === 'confirmed') cur.confirmed += s.sum;
        stat.set(k, cur);
    }
    return { items: rows.map((r) => ({ ...r, stats: stat.get(String(r._id)) || { orders: 0, pending: 0, confirmed: 0, flagged: 0 } })) };
}

export async function adminGetReseller(actor, id) {
    assertCan(actor, 'reseller_management', 'view');
    if (!isId(id)) throw new ValidationError('Invalid reseller id');
    const r = await Reseller.findById(id).select(`${SAFE} referredBy inviteId`).lean();
    if (!r) throw new NotFoundError('Reseller not found');
    const [balance, commissions, payouts] = await Promise.all([
        balanceOf(r._id),
        ResellerCommission.find({ resellerId: r._id }).sort({ createdAt: -1 }).limit(100).lean(),
        ResellerPayout.find({ resellerId: r._id }).sort({ createdAt: -1 }).limit(50).lean(),
    ]);
    return { reseller: { ...r, accountNumber: mask(r.accountNumber) }, balance, commissions, payouts };
}

async function adminSetTier__impl(actor, id, tier) {
    assertCan(actor, 'reseller_management', 'edit');
    const settings = await getResellerSettings();
    if (!settings.tiers.some((t) => t.key === tier)) throw new ValidationError('Unknown tier');
    const res = await Reseller.updateOne({ _id: oid(id) }, { $set: { tier } });
    if (!res.matchedCount) throw new NotFoundError('Reseller not found');
    return { tier };
}
export const adminSetTier = audited(adminSetTier__impl, {
    action: 'reseller.tier_change', section: 'reseller_management', targetType: 'reseller', idArg: 1,
    load: (id) => Reseller.findById(id).select('name tier').lean(), label: (d) => d?.name,
});

async function adminCreateInvite__impl(actor, body = {}) {
    assertCan(actor, 'reseller_management', 'create');
    const settings = await getResellerSettings();
    const tier = text(body.tier, 40).toLowerCase();
    if (tier && !settings.tiers.some((t) => t.key === tier)) throw new ValidationError('Unknown tier');
    const days = Math.min(Math.max(Number(body.days) || 14, 1), 90);
    const invite = await ResellerInvite.create({
        token: crypto.randomBytes(16).toString('base64url'), note: text(body.note, 200), tier,
        createdById: actor._id, createdByName: actor.name || actor.email || '', expiresAt: new Date(Date.now() + days * DAY),
    });
    return invite.toObject();
}
export const adminCreateInvite = audited(adminCreateInvite__impl, {
    action: 'reseller.invite_create', section: 'reseller_management', targetType: 'reseller_invite', idArg: () => null,
    load: (id) => ResellerInvite.findById(id).select('note tier expiresAt').lean(), label: (d) => d?.note || 'Invite link',
});

export async function adminListInvites(actor) {
    assertCan(actor, 'reseller_management', 'view');
    const items = await ResellerInvite.find({}).sort({ createdAt: -1 }).limit(100).lean();
    return { items };
}

export async function adminListCommissions(actor, query = {}) {
    assertCan(actor, 'reseller_management', 'view');
    const filter = {};
    if (isId(query.resellerId)) filter.resellerId = oid(query.resellerId);
    if (query.status) filter.status = String(query.status);
    if (query.flagged === 'true') filter.flagged = true;
    const items = await ResellerCommission.find(filter).sort({ createdAt: -1 }).limit(Math.min(Number(query.limit) || 200, 1000))
        .populate('resellerId', 'name code').lean();
    return { items };
}

async function adminReverseCommission__impl(actor, id, reason) {
    assertCan(actor, 'reseller_management', 'approve');
    if (!text(reason)) throw new ValidationError('A reason is required');
    const res = await ResellerCommission.updateOne(
        { _id: oid(id), status: { $in: ['pending', 'confirmed'] } },
        { $set: { status: 'reversed', reason: `By admin: ${text(reason, 300)}`, reversedAt: new Date() } }
    );
    if (!res.modifiedCount) throw new ValidationError('Only pending or confirmed commission can be reversed');
    return { reversed: true };
}
export const adminReverseCommission = audited(adminReverseCommission__impl, {
    action: 'reseller.commission_reverse', section: 'reseller_management', targetType: 'reseller_commission', idArg: 1,
    load: (id) => ResellerCommission.findById(id).select('orderCode amount status reason').lean(), label: (d) => d?.orderCode,
    reason: (_a, _id, r) => r || '',
});

export async function adminListPayouts(actor, query = {}) {
    assertCan(actor, 'payouts', 'view');
    const filter = {};
    if (query.status) filter.status = String(query.status);
    const items = await ResellerPayout.find(filter).sort({ createdAt: -1 }).limit(200).populate('resellerId', 'name code phone').lean();
    return { items };
}

async function adminApprovePayout__impl(actor, id) {
    assertCan(actor, 'payouts', 'approve');
    const p = await ResellerPayout.findById(id).lean();
    if (!p) throw new NotFoundError('Payout not found');
    if (!['requested', 'checker_pending'].includes(p.status)) throw new ValidationError('This payout is not waiting for approval');
    const settings = await getResellerSettings();
    const big = p.amount > settings.payoutCheckerAbove;
    const entry = { byId: actor._id, byName: actor.name || actor.email || '', at: new Date() };
    if (p.status === 'checker_pending' && p.approvals.some((a) => String(a.byId) === String(actor._id))) {
        throw new ForbiddenError('You approved this payout already; a second person must approve it (maker-checker)');
    }
    // Large payouts need two different admins (the owner's one approval is enough).
    const next = big && !actor.isOwner && p.status === 'requested' ? 'checker_pending' : 'approved';
    const res = await ResellerPayout.updateOne(
        { _id: p._id, status: p.status },
        { $set: { status: next, ...(next === 'approved' ? { decidedAt: new Date() } : {}) }, $push: { approvals: entry } }
    );
    if (!res.modifiedCount) throw new ValidationError('Someone else changed this payout; reload');
    return { status: next };
}
export const adminApprovePayout = audited(adminApprovePayout__impl, {
    action: 'reseller.payout_approve', section: 'payouts', targetType: 'reseller_payout', idArg: 1,
    load: (id) => ResellerPayout.findById(id).select('amount status approvals').lean(), label: (d) => (d ? `₹${d.amount}` : ''),
});

async function adminRejectPayout__impl(actor, id, reason) {
    assertCan(actor, 'payouts', 'approve');
    if (!text(reason)) throw new ValidationError('A reason is required');
    const res = await ResellerPayout.updateOne(
        { _id: oid(id), status: { $in: ['requested', 'checker_pending', 'approved'] } },
        { $set: { status: 'rejected', reason: text(reason, 300), decidedAt: new Date() } }
    );
    if (!res.modifiedCount) throw new ValidationError('This payout can no longer be rejected');
    return { status: 'rejected' };
}
export const adminRejectPayout = audited(adminRejectPayout__impl, {
    action: 'reseller.payout_reject', section: 'payouts', targetType: 'reseller_payout', idArg: 1,
    load: (id) => ResellerPayout.findById(id).select('amount status reason').lean(), label: (d) => (d ? `₹${d.amount}` : ''),
    reason: (_a, _id, r) => r || '',
});

async function adminMarkPayoutPaid__impl(actor, id, reference) {
    assertCan(actor, 'payouts', 'approve');
    if (!text(reference)) throw new ValidationError('Enter the bank / UPI reference (UTR)');
    const res = await ResellerPayout.updateOne(
        { _id: oid(id), status: 'approved' },
        { $set: { status: 'paid', reference: text(reference, 80), paidAt: new Date() } }
    );
    if (!res.modifiedCount) throw new ValidationError('Only an approved payout can be marked paid');
    return { status: 'paid' };
}
export const adminMarkPayoutPaid = audited(adminMarkPayoutPaid__impl, {
    action: 'reseller.payout_paid', section: 'payouts', targetType: 'reseller_payout', idArg: 1,
    load: (id) => ResellerPayout.findById(id).select('amount status reference').lean(), label: (d) => (d ? `₹${d.amount}` : ''),
});

/** Reseller-side checks for maker-checker: the first admin to verify a document prepared it. */
export async function markResellerPreparedBy(resellerId, actor) {
    if (!actor || actor.isOwner) return;
    const mc = await getMakerCheckerSettings();
    if (!mc.reseller) return;
    await Reseller.updateOne(
        { _id: oid(resellerId), preparedById: null },
        { $set: { preparedById: actor._id, preparedByName: actor.name || actor.email || '', preparedAt: new Date() } }
    );
}
