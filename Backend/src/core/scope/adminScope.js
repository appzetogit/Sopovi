import mongoose from 'mongoose';
import { getAuditContext } from '../audit/auditContext.js';

// Zone / pincode / category access for admin staff ("zone = hub" for now).
//
// An officer's scope lives on their admin record:
//   scope.zoneIds      – zones (hubs) they work in
//   scope.pincodes     – pincodes they work in
//   scope.categoryIds  – product categories they work in (sub-categories included)
// An empty list means "no limit" on that dimension; the owner is never limited.
//
// One filter, applied by a Mongoose plugin to every query made while serving
// an admin request, keeps lists, details, exports and actions inside the scope.

const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isId = (v) => v && mongoose.Types.ObjectId.isValid(String(v));

export const normalizeScope = (raw = {}) => ({
    zoneIds: [...new Set((raw.zoneIds || []).filter(isId).map(String))],
    pincodes: [...new Set((raw.pincodes || []).map((p) => String(p).replace(/\D/g, '')).filter((p) => p.length === 6))],
    categoryIds: [...new Set((raw.categoryIds || []).filter(isId).map(String))],
});

/** The scope that applies to this admin, or null when they are not limited. */
export const effectiveScope = (access) => {
    if (!access || access.isOwner) return null;
    const s = normalizeScope(access.scope || {});
    if (!s.zoneIds.length && !s.pincodes.length && !s.categoryIds.length) return null;
    return s;
};

/** Called by the auth middleware once the admin is known. */
export const setRequestScope = (access) => {
    const ctx = getAuditContext();
    if (!ctx) return;
    ctx.scope = effectiveScope(access);
    ctx.scopeCache = {};
};

/** Run something without the scope (internal lookups, the scope's own queries). */
export const SKIP = { skipScope: true };

/* ------------------------------------------------------------------ */
/* What is inside the scope                                            */
/* ------------------------------------------------------------------ */

const sellerFilter = (s) => {
    const parts = [];
    if (s.zoneIds.length) parts.push({ zoneId: { $in: s.zoneIds.map(oid) } });
    if (s.pincodes.length) parts.push({ $or: [{ pincode: { $in: s.pincodes } }, { 'location.pincode': { $in: s.pincodes } }] });
    return parts.length ? (parts.length === 1 ? parts[0] : { $and: parts }) : null;
};

const cached = async (ctx, key, fn) => {
    ctx.scopeCache ||= {};
    if (!(key in ctx.scopeCache)) ctx.scopeCache[key] = fn();
    return ctx.scopeCache[key];
};

const scopedSellerIds = (ctx) =>
    cached(ctx, 'sellers', async () => {
        const f = sellerFilter(ctx.scope);
        if (!f) return null;
        const { Seller } = await import('../../modules/commerce/seller/models/seller.model.js');
        const rows = await Seller.find(f).setOptions({ ...SKIP, includeDeleted: true }).select('_id').lean();
        return rows.map((r) => r._id);
    });

const zonePolygons = (ctx) =>
    cached(ctx, 'zonePolygons', async () => {
        if (!ctx.scope.zoneIds.length) return [];
        const { Zone } = await import('../../modules/commerce/admin/models/zone.model.js');
        const zones = await Zone.find({ _id: { $in: ctx.scope.zoneIds.map(oid) } }).select('coordinates').lean();
        return zones
            .filter((z) => Array.isArray(z.coordinates) && z.coordinates.length >= 3)
            .map((z) => {
                const ring = z.coordinates.map((c) => [Number(c.longitude), Number(c.latitude)]);
                const [fx, fy] = ring[0];
                const [lx, ly] = ring[ring.length - 1];
                if (fx !== lx || fy !== ly) ring.push([fx, fy]);
                return { type: 'Polygon', coordinates: [ring] };
            });
    });

const riderFilter = async (ctx) => {
    if (!ctx.scope.zoneIds.length) return null;
    const polygons = await zonePolygons(ctx);
    const or = [{ zoneId: { $in: ctx.scope.zoneIds.map(oid) } }];
    for (const g of polygons) or.push({ zoneId: null, lastLocation: { $geoWithin: { $geometry: g } } });
    return { $or: or };
};

const scopedRiderIds = (ctx) =>
    cached(ctx, 'riders', async () => {
        const f = await riderFilter(ctx);
        if (!f) return null;
        const { DeliveryPartner } = await import('../../modules/commerce/delivery/models/deliveryPartner.model.js');
        const rows = await DeliveryPartner.find(f).setOptions(SKIP).select('_id').lean();
        return rows.map((r) => r._id);
    });

const scopedCategoryIds = (ctx) =>
    cached(ctx, 'categories', async () => {
        if (!ctx.scope.categoryIds.length) return null;
        const { Category } = await import('../../modules/commerce/admin/models/category.model.js');
        const ids = new Set(ctx.scope.categoryIds);
        let frontier = [...ids];
        for (let depth = 0; depth < 6 && frontier.length; depth += 1) {
            const kids = await Category.find({ parentId: { $in: frontier.map(oid) } }).select('_id').lean();
            frontier = kids.map((k) => String(k._id)).filter((id) => !ids.has(id));
            frontier.forEach((id) => ids.add(id));
        }
        return [...ids].map(oid);
    });

const scopedOrderIds = (ctx) =>
    cached(ctx, 'orders', async () => {
        const sellers = await scopedSellerIds(ctx);
        if (!sellers) return null;
        const { Order } = await import('../../modules/commerce/orders/models/order.model.js');
        const rows = await Order.find({ sellerId: { $in: sellers } }).setOptions(SKIP).select('_id').lean();
        return rows.map((r) => r._id);
    });

const bySeller = (field) => async (ctx) => {
    const ids = await scopedSellerIds(ctx);
    return ids ? { [field]: { $in: ids } } : null;
};

/** Filter per kind of record; null means "no limit". */
export const KINDS = {
    seller: async (ctx) => sellerFilter(ctx.scope),
    rider: riderFilter,
    order: bySeller('sellerId'),
    sellerOwned: bySeller('sellerId'),
    product: async (ctx) => {
        const parts = [];
        const sellers = await scopedSellerIds(ctx);
        if (sellers) parts.push({ sellerId: { $in: sellers } });
        const cats = await scopedCategoryIds(ctx);
        if (cats) parts.push({ categoryId: { $in: cats } });
        return parts.length ? (parts.length === 1 ? parts[0] : { $and: parts }) : null;
    },
    riderOwned: async (ctx) => {
        const ids = await scopedRiderIds(ctx);
        return ids ? { deliveryPartnerId: { $in: ids } } : null;
    },
    refund: async (ctx) => {
        const ids = await scopedOrderIds(ctx);
        return ids ? { orderId: { $in: ids } } : null;
    },
};

export async function scopeFilterFor(kind, ctx = getAuditContext()) {
    if (!ctx?.scope) return null;
    return KINDS[kind](ctx);
}

/* ------------------------------------------------------------------ */
/* The plugin                                                          */
/* ------------------------------------------------------------------ */

const QUERY_OPS = [
    'find', 'findOne', 'countDocuments', 'count', 'distinct', 'exists',
    'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace',
    'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'replaceOne',
];

export function adminScopePlugin(schema, { kind }) {
    if (!KINDS[kind]) throw new Error(`adminScopePlugin: unknown kind ${kind}`);
    async function applyToQuery() {
        const ctx = getAuditContext();
        if (!ctx?.scope || this.getOptions?.().skipScope) return;
        const f = await KINDS[kind](ctx);
        if (f) this.and([f]);
    }
    for (const op of QUERY_OPS) schema.pre(op, applyToQuery);
    schema.pre('aggregate', async function applyToAggregate() {
        const ctx = getAuditContext();
        if (!ctx?.scope || this.options?.skipScope) return;
        const f = await KINDS[kind](ctx);
        if (!f) return;
        const first = this.pipeline()[0];
        const at = first && (first.$geoNear || first.$search) ? 1 : 0;
        this.pipeline().splice(at, 0, { $match: f });
    });
}

/**
 * Is this one record outside the current admin's scope? Used to answer 403
 * (rather than a plain "not found") when an officer opens it by id.
 */
export async function isOutOfScope(Model, kind, filter) {
    const ctx = getAuditContext();
    if (!ctx?.scope) return false;
    const exists = await Model.exists(filter).setOptions({ ...SKIP, includeDeleted: true });
    if (!exists) return false;
    const f = await KINDS[kind](ctx);
    if (!f) return false;
    const inside = await Model.exists({ $and: [filter, f] }).setOptions({ ...SKIP, includeDeleted: true });
    return !inside;
}
