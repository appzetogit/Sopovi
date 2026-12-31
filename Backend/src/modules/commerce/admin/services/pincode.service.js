import mongoose from 'mongoose';
import { NotFoundError, ForbiddenError, ValidationError } from '../../../../core/auth/errors.js';
import { getAuditContext } from '../../../../core/audit/auditContext.js';
import { invalidateCache } from '../../../../middleware/cache.js';
import { User } from '../../../../core/users/user.model.js';
import { Seller } from '../../seller/models/seller.model.js';
import { isPincode, unlistedPincodesAllowed } from '../../shared/pincodeRules.js';
import { BusinessSettings } from '../models/businessSettings.model.js';
import { PincodeRule } from '../models/pincodeRule.model.js';
import { Zone } from '../models/zone.model.js';

export const MAX_PINCODES_AT_ONCE = 2000;
const SWITCHES = ['quick', 'shop', 'cod'];

/** Listings are cached with their stores; a new rule must show at once. */
const clearListings = () => Promise.all(
    ['sellers', 'stores_nearby', 'public_products', 'search_unified', 'search_products']
        .map((p) => invalidateCache(`${p}:*`).catch(() => {})),
);

/** An officer limited to some pincodes manages only those. */
const allowedPincodes = () => {
    const pins = getAuditContext()?.scope?.pincodes;
    return pins?.length ? pins : null;
};
const assertInScope = (pins) => {
    const allowed = allowedPincodes();
    if (allowed && pins.some((p) => !allowed.includes(p))) throw new ForbiddenError('This pincode is outside your area');
};

/** "452001, 452002 452010-452015" or an array -> unique pincodes. */
export function parsePincodes(raw) {
    const parts = (Array.isArray(raw) ? raw : [raw]).flatMap((v) => String(v ?? '').replace(/\s*-\s*/g, '-').split(/[\s,;]+/)).filter(Boolean);
    const out = new Set();
    for (const part of parts) {
        const [from, to, extra] = part.split('-');
        if (extra !== undefined || !isPincode(from) || (to !== undefined && (!isPincode(to) || Number(to) < Number(from)))) {
            throw new ValidationError(`"${part.slice(0, 30)}" is not a pincode`);
        }
        for (let n = Number(from); n <= Number(to ?? from); n += 1) {
            out.add(String(n));
            if (out.size > MAX_PINCODES_AT_ONCE) throw new ValidationError(`Add at most ${MAX_PINCODES_AT_ONCE} pincodes at once`);
        }
    }
    if (!out.size) throw new ValidationError('Enter at least one pincode');
    return [...out];
}

async function readChanges(body) {
    const set = {};
    for (const key of SWITCHES) {
        if (body[key] === undefined) continue;
        if (typeof body[key] !== 'boolean') throw new ValidationError(`${key} must be true or false`);
        set[key] = body[key];
    }
    if (body.area !== undefined) set.area = String(body.area || '').trim().slice(0, 120);
    if (body.sellerIds !== undefined) {
        if (!Array.isArray(body.sellerIds) || body.sellerIds.some((id) => !mongoose.isValidObjectId(id))) {
            throw new ValidationError('sellerIds must be a list of stores');
        }
        const ids = [...new Set(body.sellerIds.map(String))];
        if (ids.length && (await Seller.countDocuments({ _id: { $in: ids } })) !== ids.length) {
            throw new ValidationError('One of the chosen stores was not found');
        }
        set.sellerIds = ids;
    }
    return set;
}

const view = (r) => ({
    _id: String(r._id),
    pincode: r.pincode,
    area: r.area || '',
    quick: r.quick !== false,
    shop: r.shop !== false,
    cod: r.cod !== false,
    sellers: (r.sellerIds || []).filter((s) => s?._id).map((s) => ({ _id: String(s._id), name: s.sellerName || '' })),
    updatedAt: r.updatedAt,
});

export async function listPincodes(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 500);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const and = [];
    const allowed = allowedPincodes();
    if (allowed) and.push({ pincode: { $in: allowed } });
    const search = String(query.search || '').trim().slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (search) and.push({ $or: [{ pincode: { $regex: `^${search}` } }, { area: { $regex: search, $options: 'i' } }] });
    if (SWITCHES.includes(query.off)) and.push({ [query.off]: false });
    const filter = and.length ? { $and: and } : {};
    const [rows, total, unlistedAllowed] = await Promise.all([
        PincodeRule.find(filter).sort({ pincode: 1 }).skip((page - 1) * limit).limit(limit).populate('sellerIds', 'sellerName').lean(),
        PincodeRule.countDocuments(filter),
        unlistedPincodesAllowed(),
    ]);
    const pins = rows.map((r) => r.pincode);
    const [zones, stores] = await Promise.all([
        Zone.find({ pincodes: { $in: pins } }).select('name isActive pincodes').lean(),
        Seller.aggregate([
            { $match: { status: 'approved', $or: [{ pincode: { $in: pins } }, { 'location.pincode': { $in: pins } }] } },
            { $group: { _id: { $ifNull: ['$location.pincode', '$pincode'] }, n: { $sum: 1 } } },
        ]),
    ]);
    const located = new Map(stores.map((s) => [String(s._id), s.n]));
    return {
        pincodes: rows.map((r) => ({
            ...view(r),
            zones: zones.filter((z) => z.pincodes.includes(r.pincode)).map((z) => ({ _id: String(z._id), name: z.name, isActive: z.isActive !== false })),
            /** Live stores whose own address is here. */
            storesHere: located.get(r.pincode) || 0,
        })),
        total,
        page,
        limit,
        unlistedPincodes: unlistedAllowed ? 'allowed' : 'blocked',
    };
}

/** Adds pincodes, or changes those already there; what the body leaves out stays as it is. */
export async function savePincodes(body = {}, adminId = null) {
    const pins = parsePincodes(body.pincodes ?? body.pincode);
    assertInScope(pins);
    const set = await readChanges(body);
    const result = await PincodeRule.bulkWrite(
        pins.map((pincode) => ({ updateOne: { filter: { pincode }, update: { $set: { ...set, updatedBy: adminId } }, upsert: true } })),
        { ordered: false },
    );
    await clearListings();
    return { added: result.upsertedCount || 0, updated: pins.length - (result.upsertedCount || 0) };
}

export async function updatePincode(pincode, body = {}, adminId = null) {
    const pin = String(pincode || '').trim();
    assertInScope([pin]);
    const set = await readChanges(body);
    const row = await PincodeRule.findOneAndUpdate({ pincode: pin }, { $set: { ...set, updatedBy: adminId } }, { new: true })
        .populate('sellerIds', 'sellerName').lean();
    if (!row) throw new NotFoundError('Pincode not found');
    await clearListings();
    return view(row);
}

export async function deletePincode(pincode) {
    const pin = String(pincode || '').trim();
    assertInScope([pin]);
    const row = await PincodeRule.findOneAndDelete({ pincode: pin }).lean();
    if (!row) throw new NotFoundError('Pincode not found');
    await clearListings();
    return { pincode: pin };
}

export async function savePincodeSettings(body = {}) {
    if (!['allowed', 'blocked'].includes(body.unlistedPincodes)) {
        throw new ValidationError("unlistedPincodes must be 'allowed' or 'blocked'");
    }
    if (allowedPincodes()) throw new ForbiddenError('Only an admin for all areas can change this');
    if (body.unlistedPincodes === 'blocked' && !(await PincodeRule.exists({}))) {
        throw new ValidationError('Add your pincodes first. With none added, nobody could order.');
    }
    await BusinessSettings.findOneAndUpdate({}, { $set: { unlistedPincodes: body.unlistedPincodes } }, { upsert: true, setDefaultsOnInsert: true });
    await clearListings();
    return { unlistedPincodes: body.unlistedPincodes };
}

/** Stops or allows paying on delivery for one customer. */
export async function setCustomerCod(id, body = {}, adminId = null) {
    if (!mongoose.isValidObjectId(id)) throw new ValidationError('Invalid customer id');
    if (typeof body.codAllowed !== 'boolean') throw new ValidationError('codAllowed must be true or false');
    const blocked = !body.codAllowed;
    const user = await User.findOneAndUpdate(
        { _id: id, role: 'USER' },
        {
            $set: {
                codBlocked: blocked,
                codBlockedReason: blocked ? String(body.reason || '').trim().slice(0, 200) : '',
                codBlockedAt: blocked ? new Date() : null,
                codBlockedBy: blocked ? adminId : null,
            },
        },
        { new: true },
    ).select('codBlocked codBlockedReason').lean();
    if (!user) throw new NotFoundError('Customer not found');
    return { codAllowed: !user.codBlocked, codBlockedReason: user.codBlockedReason || '' };
}
