/**
 * Commission is added on top of the seller's price.
 *
 *   seller lists 500, commission 10%  ->  the customer's price is 550
 *   the seller is owed 500, the platform keeps 50
 *
 * Products store the seller's price, and only that. The customer's price is
 * worked out here whenever a product is shown or ordered, so a new rate applies
 * at once and never rewrites a product. An order keeps the split it was placed
 * with (see order.model.js), so a new rate never changes a past order.
 *
 * Which rate: the seller's own rule, else the category's, else its parent's,
 * else none. A percentage, or for a seller's rule also a fixed sum per unit.
 *
 * Nothing may be sold above its MRP: where the rate would take the customer's
 * price past it, the price stops at the MRP and the commission is what is left.
 */
import mongoose from 'mongoose';
import { Category } from '../admin/models/category.model.js';
import { SellerCommission } from '../admin/models/sellerCommission.model.js';
import { ValidationError } from '../../../core/auth/errors.js';

const CACHE_MS = 60 * 1000;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const idOf = (v) => String(v?._id ?? v ?? '');
const NONE = { type: 'percentage', value: 0 };

let rulesCache = null;
let ratesCache = null;

/** Active per-seller rules. */
export async function getActiveSellerCommissionRules() {
    if (rulesCache && Date.now() - rulesCache.at < CACHE_MS) return rulesCache.value;
    const value = await SellerCommission.find({ status: { $ne: false } }).lean();
    rulesCache = { at: Date.now(), value };
    return value;
}

/** categoryId -> effective percent, a child inheriting its parent's rate. */
export async function getCategoryRates() {
    if (ratesCache && Date.now() - ratesCache.at < CACHE_MS) return ratesCache.value;
    const cats = await Category.find({}).select('_id parentId commissionPercent').lean();
    const byId = new Map(cats.map((c) => [String(c._id), c]));
    const value = new Map();
    for (const c of cats) {
        let cur = c;
        for (let depth = 0; cur && depth < 10; depth++) {
            if (cur.commissionPercent !== null && cur.commissionPercent !== undefined) {
                value.set(String(c._id), Number(cur.commissionPercent));
                break;
            }
            cur = cur.parentId ? byId.get(String(cur.parentId)) : null;
        }
    }
    ratesCache = { at: Date.now(), value };
    return value;
}

/** Call after a rate changes. */
export function clearCommissionCaches() {
    rulesCache = null;
    ratesCache = null;
}

/** Everything needed to price products now. */
export async function loadCommission() {
    const [rules, categoryRates] = await Promise.all([getActiveSellerCommissionRules(), getCategoryRates()]);
    const sellerRules = new Map();
    for (const r of rules) {
        const id = idOf(r.sellerId || r.seller || r.seller_id);
        const value = Math.max(0, Number(r.defaultCommission?.value) || 0);
        if (id) sellerRules.set(id, { type: r.defaultCommission?.type === 'amount' ? 'amount' : 'percentage', value });
    }
    return { sellerRules, categoryRates };
}

export const commissionRuleFor = ({ sellerId, categoryId } = {}, commission) =>
    commission.sellerRules.get(idOf(sellerId))
    || { type: 'percentage', value: commission.categoryRates.get(idOf(categoryId)) || 0 };

/** What the customer pays for one unit, before GST and fees. */
export function customerPriceOf(sellerPrice, rule = NONE, mrp = null) {
    const price = Number(sellerPrice) || 0;
    if (price <= 0) return price;
    const marked = rule.type === 'amount' ? round2(price + rule.value) : Math.round(price * (100 + rule.value)) / 100;
    const cap = Number(mrp);
    return cap > 0 ? Math.max(price, Math.min(marked, cap)) : marked;
}

const ownOr = (own, fallback) => (Number(own) > 0 ? own : fallback);

/** The product as customers see it: its price, and each variant's, with commission in it. */
export function forCustomer(product, commission) {
    if (!product) return product;
    const rule = commissionRuleFor(product, commission);
    const priced = (doc, mrp) => {
        const price = customerPriceOf(doc.price, rule, mrp);
        // "Other price" is struck through, so it has to be above what is charged.
        return { ...doc, price, ...(Number(doc.otherPrice) > 0 && Number(doc.otherPrice) <= price ? { otherPrice: 0 } : {}) };
    };
    return {
        ...priced(product, product.mrp),
        ...(Array.isArray(product.variants) ? { variants: product.variants.map((v) => priced(v, ownOr(v.mrp, product.mrp))) } : {}),
    };
}

/** One order line's split, per unit. */
export function commissionSplit(sellerPrice, product, variant, commission) {
    const rule = commissionRuleFor(product, commission);
    const price = customerPriceOf(sellerPrice, rule, ownOr(variant?.mrp, product.mrp));
    return {
        price,
        sellerPrice: round2(sellerPrice),
        commissionPercent: rule.type === 'percentage' ? rule.value : null,
        commissionAmount: round2(price - sellerPrice),
    };
}

/** customerPriceOf as a MongoDB expression over a product document. */
export function customerPriceExpression(price, mrp, commission) {
    const asId = (id) => new mongoose.Types.ObjectId(id);
    const valid = (id) => /^[0-9a-f]{24}$/i.test(id);
    const byRate = new Map();
    for (const [id, rate] of commission.categoryRates) {
        if (!rate || !valid(id)) continue;
        if (!byRate.has(rate)) byRate.set(rate, []);
        byRate.get(rate).push(asId(id));
    }
    const pick = (branches, otherwise) => (branches.length ? { $switch: { branches, default: otherwise } } : otherwise);
    const sellers = [...commission.sellerRules].filter(([id]) => valid(id));
    const branch = ([id], then) => ({ case: { $eq: ['$sellerId', asId(id)] }, then });
    const percent = pick(
        sellers.map((s) => branch(s, s[1].type === 'percentage' ? s[1].value : 0)),
        pick([...byRate].map(([rate, ids]) => ({ case: { $in: ['$categoryId', ids] }, then: rate })), 0),
    );
    const fixed = pick(sellers.filter((s) => s[1].type === 'amount').map((s) => branch(s, s[1].value)), 0);
    return {
        $let: {
            vars: {
                base: price,
                cap: mrp,
                marked: { $add: [{ $divide: [{ $floor: { $add: [{ $multiply: [price, { $add: [100, percent] }] }, 0.5] } }, 100] }, fixed] },
            },
            in: { $cond: [{ $gt: ['$$cap', 0] }, { $max: ['$$base', { $min: ['$$marked', '$$cap'] }] }, '$$marked'] },
        },
    };
}

/** Refuses a price that would reach customers above the MRP once commission is added. */
export async function assertCustomerPriceWithinMrp({ sellerId, categoryId, price, mrp, variants = [] }) {
    const rule = commissionRuleFor({ sellerId, categoryId }, await loadCommission());
    const lines = variants?.length ? variants.map((v) => ({ name: v.name, price: v.price, mrp: ownOr(v.mrp, mrp) })) : [{ name: '', price, mrp }];
    for (const line of lines) {
        const cap = Number(line.mrp);
        if (!(cap > 0) || !(rule.value > 0)) continue;
        const full = customerPriceOf(line.price, rule);
        if (full <= cap) continue;
        const highest = rule.type === 'amount' ? cap - rule.value : Math.floor((cap * 10000) / (100 + rule.value)) / 100;
        const what = rule.type === 'amount' ? `₹${rule.value}` : `${rule.value}%`;
        throw new ValidationError(
            `${line.name ? `${line.name}: ` : ''}With the ${what} commission the customer price is ₹${full}, above the MRP of ₹${cap}. `
            + (highest > 0 ? `Your price can be at most ₹${round2(highest)}.` : 'Please check the MRP.'),
        );
    }
}

/** What a seller is shown before saving a product. For display: orders are priced afresh. */
export async function commissionPreview({ sellerId, categoryId, price, mrp }) {
    const rule = commissionRuleFor({ sellerId, categoryId }, await loadCommission());
    const own = round2(price);
    const customerPrice = customerPriceOf(own, rule, mrp);
    return { type: rule.type, value: rule.value, sellerPrice: own, commission: round2(customerPrice - own), customerPrice, youReceive: own };
}

/** Lists customers are sent are cached; a new rate has to reach them now. */
export async function refreshCustomerPrices() {
    clearCommissionCaches();
    const { invalidateCache } = await import('../../../middleware/cache.js');
    await Promise.all(['seller_menu', 'public_products', 'public_product', 'product_recommendations', 'search_products', 'sellers', 'seller_detail']
        .map((prefix) => invalidateCache(`${prefix}:*`).catch(() => {})));
}

const PRIVATE = new Set(['sellerPrice', 'sellerSubtotal', 'commissionPercent', 'commissionAmount', 'sellerCommission', 'sellerShare', 'platformProfit', 'platformNetProfit']);

/** Express middleware: keeps the platform's and the seller's split out of customer and rider responses. */
export function hideCommission(_req, res, next) {
    const send = res.json.bind(res);
    res.json = (body) => send(body && typeof body === 'object'
        ? JSON.parse(JSON.stringify(body, (key, value) => (PRIVATE.has(key) ? undefined : value)))
        : body);
    next();
}
