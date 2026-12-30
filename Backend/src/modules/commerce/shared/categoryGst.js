/**
 * GST by category. A line is taxed at the product's own rate, else its
 * category's, else the parent category's, else the order-wide rate in fee
 * settings. The rate is saved on the order, so a new one never changes a past
 * order.
 *
 * Some goods (clothes, shoes) change slab with the price of one piece, so a
 * category can hold a second rate for pieces that cost more than a set price.
 * The three fields belong together: a category with a rate uses only its own.
 */
import { Category } from '../admin/models/category.model.js';
import { ValidationError } from '../../../core/auth/errors.js';

/** The rates GST has. Anything else is a typing mistake. */
export const GST_SLABS = [0, 0.25, 3, 5, 12, 18, 28, 40];

const isEmpty = (v) => v === '' || v === null || v === undefined;
const idOf = (v) => String(v?._id ?? v ?? '');

/** categoryId -> { gstRate, gstAbovePrice, gstRateAbove }, a child taking its parent's when it has none. */
export async function loadCategoryGst(categoryIds = []) {
    const byId = new Map();
    let wanted = [...new Set(categoryIds.map(idOf).filter(Boolean))];
    const ids = wanted;
    // Two levels exist; the limit only stops a loop of parents.
    for (let depth = 0; wanted.length && depth < 5; depth++) {
        const found = await Category.find({ _id: { $in: wanted } }).select('_id parentId gstRate gstAbovePrice gstRateAbove').lean();
        for (const c of found) byId.set(idOf(c), c);
        wanted = [...new Set(found.filter((c) => isEmpty(c.gstRate)).map((c) => idOf(c.parentId)).filter((id) => id && !byId.has(id)))];
    }
    const rules = new Map();
    for (const id of ids) {
        let cur = byId.get(id);
        for (let depth = 0; cur && isEmpty(cur.gstRate) && depth < 5; depth++) cur = byId.get(idOf(cur.parentId));
        if (cur && !isEmpty(cur.gstRate)) rules.set(id, cur);
    }
    return rules;
}

/** The GST rate of one line; null leaves it to the order-wide rate. `unitPrice` is what the customer pays for one piece, before GST. */
export function gstRateFor(product, unitPrice, categoryGst) {
    if (!isEmpty(product?.gstRate)) return Number(product.gstRate);
    const rule = categoryGst.get(idOf(product?.categoryId));
    if (!rule) return null;
    const above = Number(rule.gstAbovePrice) > 0 && !isEmpty(rule.gstRateAbove) && Number(unitPrice) > Number(rule.gstAbovePrice);
    return Number(above ? rule.gstRateAbove : rule.gstRate);
}

/** Checks and returns the three fields for saving, or null when the request has none of them. `current` fills the ones not sent. */
export function categoryGstFields(body, current = {}) {
    const keys = ['gstRate', 'gstAbovePrice', 'gstRateAbove'];
    if (!keys.some((k) => body[k] !== undefined)) return null;
    const [gstRate, gstAbovePrice, gstRateAbove] = keys.map((k) => {
        const v = body[k] !== undefined ? body[k] : current[k];
        return isEmpty(v) ? null : Number(v);
    });
    if (gstRate === null) return { gstRate: null, gstAbovePrice: null, gstRateAbove: null };
    for (const rate of [gstRate, gstRateAbove]) {
        if (rate !== null && !GST_SLABS.includes(rate)) throw new ValidationError(`GST must be one of ${GST_SLABS.join(', ')}%`);
    }
    if ((gstAbovePrice === null) !== (gstRateAbove === null)) throw new ValidationError('Enter both the price and the GST rate above it, or leave both empty');
    if (gstAbovePrice !== null && !(gstAbovePrice > 0)) throw new ValidationError('The GST price limit must be more than 0');
    return { gstRate, gstAbovePrice, gstRateAbove };
}
