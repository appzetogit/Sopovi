import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { Product } from '../../admin/models/product.model.js';

/** Weight assumed for one unit when neither the product nor its pack size says. */
export const DEFAULT_UNIT_GRAMS = 500;
const MIN_GRAMS = 50;
const MAX_GRAMS = 50_000;

const UNIT_GRAMS = { kg: 1000, g: 1, ml: 1, l: 1000 };
const SIZE = /(?:(\d+)\s*[x×]\s*)?(\d+(?:\.\d+)?)\s*(kgs?|kilograms?|gms?|grams?|g|ml|ltrs?|litres?|liters?|l)\b/i;

/** "500 g" -> 500, "6 x 200 ml" -> 1200; null when the text names no weight. */
export function gramsFromPackSize(value) {
    const m = String(value || '').match(SIZE);
    if (!m) return null;
    const u = m[3].toLowerCase();
    const unit = u.startsWith('k') ? 'kg' : u.startsWith('g') ? 'g' : u === 'ml' ? 'ml' : 'l';
    const grams = (Number(m[1]) || 1) * Number(m[2]) * UNIT_GRAMS[unit];
    // "5G" on a phone or "32 L" jeans are not weights worth trusting.
    return grams >= 10 && grams <= MAX_GRAMS ? Math.round(grams) : null;
}

/** A weight typed in at booking: grams, or undefined when none was given. */
export function parseWeightOverride(value) {
    if (value === undefined || value === null || value === '') return undefined;
    const grams = Math.round(Number(value));
    if (!Number.isFinite(grams) || grams < MIN_GRAMS || grams > MAX_GRAMS) {
        throw new ValidationError(`Parcel weight must be between ${MIN_GRAMS} g and ${MAX_GRAMS / 1000} kg`);
    }
    return grams;
}

/**
 * Parcel weight in grams: for each line the product's own weight, else its pack
 * size, else DEFAULT_UNIT_GRAMS, times the quantity.
 */
export async function orderWeightGrams(items = []) {
    const ids = [...new Set(items.map((i) => String(i.itemId || '')).filter((id) => mongoose.isValidObjectId(id)))];
    const products = ids.length
        ? await Product.find({ _id: { $in: ids } }).select('weightGrams packSize').lean()
        : [];
    const byId = new Map(products.map((p) => [String(p._id), p]));
    const total = items.reduce((sum, i) => {
        const p = byId.get(String(i.itemId));
        const unit = Number(p?.weightGrams) || gramsFromPackSize(i.packSize || p?.packSize) || DEFAULT_UNIT_GRAMS;
        return sum + unit * (Number(i.quantity) || 1);
    }, 0);
    return Math.min(MAX_GRAMS, Math.max(MIN_GRAMS, Math.round(total || DEFAULT_UNIT_GRAMS)));
}
