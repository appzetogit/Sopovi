import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { Product } from '../../admin/models/product.model.js';

/** Weight assumed for one unit when neither the product nor its pack size says. */
export const DEFAULT_UNIT_GRAMS = 500;
const MIN_GRAMS = 50;
const MAX_GRAMS = 50_000;

/** Default box dimensions in cm when neither booking override nor product dims are set. */
export const DEFAULT_PARCEL_DIMENSIONS = Object.freeze({ length: 20, breadth: 15, height: 10 });
const MIN_DIM_CM = 0.5;
const MAX_DIM_CM = 300;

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

const cleanDim = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : Number(v));

/**
 * Parses parcel dimensions ({ length, breadth|width, height } in cm).
 * Returns undefined when omitted or all blank; returns null only if allowClear
 * is set and the input explicitly clears all axes; throws ValidationError on
 * partial or out-of-range values.
 */
export function parseDimensionsInput(value, { allowClear = false } = {}) {
    if (value === undefined) return undefined;
    if (value === null || value === '') return allowClear ? null : undefined;
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new ValidationError('Parcel dimensions must be an object with length, breadth and height');
    }
    const rawL = cleanDim(value.length);
    const rawB = cleanDim(value.breadth ?? value.width);
    const rawH = cleanDim(value.height);
    if (rawL === null && rawB === null && rawH === null) {
        return allowClear ? null : undefined;
    }
    if (rawL === null || rawB === null || rawH === null) {
        throw new ValidationError('Length, breadth and height must all be provided in cm');
    }
    for (const [axis, n] of [['length', rawL], ['breadth', rawB], ['height', rawH]]) {
        if (!Number.isFinite(n) || n < MIN_DIM_CM || n > MAX_DIM_CM) {
            throw new ValidationError(`Parcel ${axis} must be between ${MIN_DIM_CM} cm and ${MAX_DIM_CM} cm`);
        }
    }
    return {
        length: Math.round(rawL * 100) / 100,
        breadth: Math.round(rawB * 100) / 100,
        height: Math.round(rawH * 100) / 100,
    };
}

/** Validates an explicit booking-time box dimension override, or returns undefined. */
export function parseDimensionsOverride(value) {
    return parseDimensionsInput(value, { allowClear: false });
}

const validProductDims = (d) => {
    const l = Number(d?.length);
    const b = Number(d?.breadth ?? d?.width);
    const h = Number(d?.height);
    return l > 0 && b > 0 && h > 0 ? { length: l, breadth: b, height: h } : null;
};

/** Returns `{ length, breadth, height }` when all three axes are positive numbers, else `null`. */
export const formatDimensions = validProductDims;

const computeWeightGrams = (items, byId) => {
    const total = items.reduce((sum, i) => {
        const p = byId.get(String(i.itemId || i.productId));
        const unit = Number(p?.weightGrams) || gramsFromPackSize(i.packSize || p?.packSize) || DEFAULT_UNIT_GRAMS;
        return sum + unit * (Number(i.quantity) || 1);
    }, 0);
    return Math.min(MAX_GRAMS, Math.max(MIN_GRAMS, Math.round(total || DEFAULT_UNIT_GRAMS)));
};

const computeDimensions = (items, byId) => {
    let maxL = 0;
    let maxB = 0;
    let sumH = 0;
    let hasAny = false;
    for (const i of items) {
        const p = byId.get(String(i.itemId || i.productId));
        const d = validProductDims(p?.dimensions);
        if (!d) continue;
        hasAny = true;
        const qty = Math.max(1, Number(i.quantity) || 1);
        maxL = Math.max(maxL, d.length);
        maxB = Math.max(maxB, d.breadth);
        sumH += d.height * qty;
    }
    if (!hasAny) return { ...DEFAULT_PARCEL_DIMENSIONS };
    return {
        length: Math.min(MAX_DIM_CM, Math.max(MIN_DIM_CM, Math.round(maxL * 100) / 100)),
        breadth: Math.min(MAX_DIM_CM, Math.max(MIN_DIM_CM, Math.round(maxB * 100) / 100)),
        height: Math.min(MAX_DIM_CM, Math.max(MIN_DIM_CM, Math.round(sumH * 100) / 100)),
    };
};

async function loadProductsByItemId(items = []) {
    const ids = [...new Set(items.map((i) => String(i.itemId || i.productId || '')).filter((id) => mongoose.isValidObjectId(id)))];
    const products = ids.length
        ? await Product.find({ _id: { $in: ids } }).select('weightGrams packSize dimensions').lean()
        : [];
    return new Map(products.map((p) => [String(p._id), p]));
}

/**
 * Parcel weight in grams and box dimensions in cm from ordered products, falling
 * back to packSize / DEFAULT_UNIT_GRAMS and DEFAULT_PARCEL_DIMENSIONS.
 */
export async function orderParcelMetrics(items = []) {
    const byId = await loadProductsByItemId(items);
    return {
        weightGrams: computeWeightGrams(items, byId),
        dimensions: computeDimensions(items, byId),
    };
}

/** Parcel dimensions in cm: derived from product dimensions or DEFAULT_PARCEL_DIMENSIONS. */
export async function orderDimensions(items = []) {
    const byId = await loadProductsByItemId(items);
    return computeDimensions(items, byId);
}

/**
 * Parcel weight in grams: for each line the product's own weight, else its pack
 * size, else DEFAULT_UNIT_GRAMS, times the quantity.
 */
export async function orderWeightGrams(items = []) {
    const byId = await loadProductsByItemId(items);
    return computeWeightGrams(items, byId);
}
