import mongoose from 'mongoose';
import { Seller } from '../../seller/models/seller.model.js';
import { Product } from '../../admin/models/product.model.js';
import {
    channelForFulfilmentMode,
    fulfilmentModeProductFilter,
    fulfilmentModeSellerFilter,
    parseFulfilmentMode
} from '../validators/storefront.validator.js';
import { productChannelFields } from '../../shared/channels.js';
import { serializeProductVariants } from '../../admin/services/productVariant.service.js';
import { finalPriceExpression, loadPriceCharges, withFinalPrices } from '../../shared/finalPrice.js';
import { packSizeRegex } from './queryParser.service.js';
import { Category } from '../../admin/models/category.model.js';

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isTrue = (v) => v === true || v === 'true' || v === '1';
const toNumber = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};
/** "a,b" or ['a', 'b'] → ['a', 'b'], trimmed, empties dropped. */
const toList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(','))
    .map((s) => String(s).trim())
    .filter(Boolean);

const SEARCH_FIELDS = ['name', 'brand', 'tags', 'categoryName'];

const PROJECTION = Object.fromEntries(
    ('_id sellerId name brand packSize image images price otherPrice mrp categoryId categoryName foodType rating '
        + 'totalRatings isAvailable channels stock lowStockThreshold availableIn stockOffMode maxQtyPerOrder variants tags gstRate createdAt')
        .split(' ').map((f) => [f, 1]),
);

export const SORTS = {
    relevance: { _score: -1, _id: 1 },
    price_asc: { _price: 1, _id: 1 },
    price_desc: { _price: -1, _id: 1 },
    rating: { rating: -1, totalRatings: -1, _id: 1 },
    newest: { createdAt: -1, _id: 1 },
};

const FINAL_SORTS = {
    price_asc: { _final: 1, _id: 1 },
    price_desc: { _final: -1, _id: 1 },
};

/** An active variant, as a filter sees it. */
const ACTIVE = { isActive: { $ne: false } };

/**
 * A variant that can be bought in the channel: active, not switched off there
 * and, when its own stock is counted, some left. A variant whose count is null
 * goes by the product's, which the storefront's product filter already covers.
 */
const sellableVariant = (channel) => (channel
    ? { ...ACTIVE, [`channels.${channel}`]: { $ne: false } }
    : { ...ACTIVE });
const sellableStock = (channel) => (channel
    ? [{ $or: [{ [`stock.${channel}`]: null }, { [`stock.${channel}`]: { $gt: 0 } }] }]
    : []);

/**
 * Attribute filters from the query: `attr[Size]=M,L&attr[Color]=Red`.
 * All of them have to hold on the same variant ("M" and "Red" means a variant
 * that is both, not an M in blue next to an L in red), and with a channel,
 * that variant has to be buyable there: a sold-out M does not match "M".
 */
export function attributeFilter(attr, channel = null) {
    if (!attr || typeof attr !== 'object') return null;
    const clauses = Object.entries(attr)
        .map(([name, values]) => [String(name).trim(), toList(values)])
        .filter(([name, values]) => name && values.length)
        .map(([name, values]) => ({
            attributes: {
                $elemMatch: {
                    name: { $regex: `^${escapeRegex(name)}$`, $options: 'i' },
                    value: { $in: values.map((v) => new RegExp(`^${escapeRegex(v)}$`, 'i')) },
                },
            },
        }));
    if (!clauses.length) return null;
    return { variants: { $elemMatch: { ...sellableVariant(channel), $and: [...clauses, ...sellableStock(channel)] } } };
}

/** Price range against what can actually be bought: an active variant's price, or the product's. */
export function priceFilter(min, max) {
    if (min === null && max === null) return null;
    const range = {};
    if (min !== null) range.$gte = min;
    if (max !== null) range.$lte = max;
    return {
        $or: [
            { 'variants.0': { $exists: false }, price: range },
            { variants: { $elemMatch: { ...ACTIVE, price: range } } },
        ],
    };
}

/** The same, against final prices (GST and platform fee included). */
export function finalPriceFilter(min, max, charges) {
    if (min === null && max === null) return null;
    const inRange = (price) => {
        const final = finalPriceExpression(price, charges);
        return { $and: [...(min !== null ? [{ $gte: [final, min] }] : []), ...(max !== null ? [{ $lte: [final, max] }] : [])] };
    };
    return {
        $expr: {
            $cond: [
                { $eq: [{ $size: { $ifNull: ['$variants', []] } }, 0] },
                inRange('$price'),
                {
                    $anyElementTrue: [{
                        $map: {
                            input: { $ifNull: ['$variants', []] },
                            as: 'v',
                            in: { $and: [{ $ne: ['$$v.isActive', false] }, inRange('$$v.price')] },
                        },
                    }],
                },
            ],
        },
    };
}

/**
 * Words shoppers spell differently from how the catalogue names things:
 * "coord" for "Co-ord Set", "necklace" for "Neckpiece".
 */
const WORD_SYNONYMS = [
    { rx: /^co-?ords?$/i, source: 'co[\\s-]?ord' },
    { rx: /^neck-?(?:laces?|pieces?)$/i, source: 'neck[\\s-]?(?:lace|piece)' },
];
export const wordRegex = (word) => {
    const synonym = WORD_SYNONYMS.find((s) => s.rx.test(word));
    return new RegExp(synonym ? synonym.source : escapeRegex(word), 'i');
};

/** Every word has to appear somewhere in the searchable fields, as a prefix or inside a word. */
function wordsFilter(term) {
    const words = term.split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return null;
    return {
        $and: words.map((word) => {
            const rx = wordRegex(word);
            return { $or: SEARCH_FIELDS.map((field) => ({ [field]: rx })) };
        }),
    };
}

/** Ranks name matches over brand, whole-name over prefix over inside-a-word. */
function scoreExpression(term) {
    const lower = term.toLowerCase();
    const scoreFor = (field) => {
        if (!lower) return 0;
        const value = { $toLower: { $ifNull: [`$${field}`, ''] } };
        const at = { $indexOfCP: [value, lower] };
        return {
            $switch: {
                branches: [
                    { case: { $eq: [value, lower] }, then: 100 },
                    { case: { $eq: [at, 0] }, then: 50 },
                    { case: { $gt: [at, -1] }, then: 20 },
                ],
                default: 0,
            },
        };
    };
    return {
        $add: [
            scoreFor('name'),
            { $multiply: [scoreFor('brand'), 0.5] },
            // Out of stock sinks rather than disappearing.
            { $cond: [{ $ne: ['$isAvailable', false] }, 10, 0] },
            { $min: [{ $ifNull: ['$rating', 0] }, 5] },
        ],
    };
}

/** The cheapest active variant's price, else the product's: what "from ₹X" shows and price sorts use. */
const PRICE_EXPRESSION = {
    $let: {
        vars: {
            active: {
                $filter: { input: { $ifNull: ['$variants', []] }, as: 'v', cond: { $ne: ['$$v.isActive', false] } },
            },
        },
        in: { $cond: [{ $gt: [{ $size: '$$active' }, 0] }, { $min: '$$active.price' }, '$price'] },
    },
};

async function facetsFor(match, channel = null, priceExpression = PRICE_EXPRESSION) {
    // Only sizes/colours that can be bought here: "M (3)" has to lead to three Ms.
    const variantMatch = { 'variants.isActive': { $ne: false } };
    if (channel) {
        variantMatch[`variants.channels.${channel}`] = { $ne: false };
        variantMatch.$or = [{ [`variants.stock.${channel}`]: null }, { [`variants.stock.${channel}`]: { $gt: 0 } }];
    }
    const [brands, price, attributes] = await Promise.all([
        Product.aggregate([
            { $match: { ...match, brand: { $nin: [null, ''] } } },
            { $group: { _id: '$brand', count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
            { $limit: 30 },
        ]),
        Product.aggregate([
            { $match: match },
            { $group: { _id: null, min: { $min: priceExpression }, max: { $max: priceExpression } } },
        ]),
        Product.aggregate([
            { $match: match },
            { $unwind: '$variants' },
            { $match: variantMatch },
            { $unwind: '$variants.attributes' },
            // Counted once per product, not per variant: "Red (3)" means three products.
            { $group: { _id: { name: '$variants.attributes.name', value: '$variants.attributes.value', product: '$_id' } } },
            { $group: { _id: { name: '$_id.name', value: '$_id.value' }, count: { $sum: 1 } } },
            { $sort: { '_id.name': 1, count: -1, '_id.value': 1 } },
        ]),
    ]);

    const byName = new Map();
    for (const row of attributes) {
        if (!byName.has(row._id.name)) byName.set(row._id.name, []);
        byName.get(row._id.name).push({ value: row._id.value, count: row.count });
    }
    return {
        brands: brands.map((b) => ({ value: b._id, count: b.count })),
        priceRange: price[0] ? { min: price[0].min, max: price[0].max } : null,
        attributes: [...byName].map(([name, values]) => ({ name, values })),
    };
}

/**
 * Product search: a grid of things you can buy, across the stores serving a zone.
 *
 * Query: q, categoryId, zoneId, fulfilmentMode (quick|standard), minDiscount, isVeg,
 * inStockOnly, quickOnly, minPrice,
 * maxPrice, brand (comma list), attr[Name]=v1,v2, packSize ("5 kg"), sort, page, limit, facets.
 *
 * finalPrices=1 makes minPrice, maxPrice, minDiscount, price sorts and the price
 * facet work on `finalPrice` (GST and platform fee included), for a storefront
 * that shows those. Without it they use the product's own price.
 *
 * Matching is by word: each word must appear in the name, brand, tags or
 * category, as a prefix or mid-word, which is what someone typing "mil" or
 * "red tee" expects. When that finds nothing, the English text index is tried,
 * which handles plurals and word forms ("shirts" finds "Shirt") and ranks by
 * how well any of the words match.
 */
export async function searchProducts(query = {}) {
    const pageNumber = Math.max(parseInt(query.page, 10) || 1, 1);
    const limitNumber = Math.min(Math.max(parseInt(query.limit, 10) || 20, 1), 50);
    const skip = (pageNumber - 1) * limitNumber;
    const term = String(query.q || '').trim().slice(0, 100);
    const sortKey = SORTS[query.sort] ? query.sort : 'relevance';
    const fulfilmentMode = parseFulfilmentMode(query.fulfilmentMode);
    const channel = channelForFulfilmentMode(fulfilmentMode);
    // Zones are a quick-delivery concept: the shop storefront ships anywhere,
    // so a zone only narrows the sellers when not browsing the shop.
    const zoneId = fulfilmentMode === 'standard' ? undefined : query.zoneId;

    // Only sellers that are live and serving this zone, so nothing comes back
    // that nobody can deliver.
    const sellerFilter = { status: 'approved', ...(fulfilmentModeSellerFilter(fulfilmentMode) || {}) };
    if (zoneId && mongoose.Types.ObjectId.isValid(zoneId)) sellerFilter.zoneId = new mongoose.Types.ObjectId(zoneId);
    const sellers = await Seller.find(sellerFilter)
        .select('sellerName profileImage rating isAcceptingOrders estimatedDeliveryTime estimatedDeliveryTimeMinutes zoneId')
        .lean();
    const empty = { products: [], total: 0, page: pageNumber, limit: limitNumber, sort: sortKey, matchedBy: null };
    if (!sellers.length) return empty;
    const sellerById = new Map(sellers.map((s) => [String(s._id), s]));

    const filters = [{ sellerId: { $in: sellers.map((s) => s._id) }, approvalStatus: 'approved' }];
    if (Array.isArray(query.categoryIds) && query.categoryIds.length) {
        // Smart search: a category and its subcategories (set by the server, never from the URL).
        filters.push({ categoryId: { $in: query.categoryIds.filter((id) => mongoose.Types.ObjectId.isValid(String(id))).map((id) => new mongoose.Types.ObjectId(String(id))) } });
    } else if (query.categoryId && mongoose.Types.ObjectId.isValid(query.categoryId)) {
        // Products hang off leaf categories, so a parent has to match its
        // children too — otherwise picking "Men" in the facets finds nothing.
        const children = await Category.find({ parentId: new mongoose.Types.ObjectId(query.categoryId) })
            .select('_id')
            .lean();
        const ids = [new mongoose.Types.ObjectId(query.categoryId), ...children.map((c) => c._id)];
        filters.push({ categoryId: { $in: ids } });
    }
    const pack = query.packSize ? packSizeRegex(query.packSize) : null;
    if (pack) filters.push({ $or: [{ packSize: pack }, { variants: { $elemMatch: { ...ACTIVE, name: pack } } }] });
    if (isTrue(query.isVeg)) filters.push({ foodType: 'Veg' });
    if (isTrue(query.inStockOnly)) filters.push({ isAvailable: { $ne: false } });
    if (isTrue(query.quickOnly)) filters.push({ 'channels.quick': { $ne: false } });
    const modeFilter = fulfilmentModeProductFilter(fulfilmentMode);
    if (modeFilter) filters.push(modeFilter);
    const brands = toList(query.brand);
    if (brands.length) filters.push({ brand: { $in: brands.map((b) => new RegExp(`^${escapeRegex(b)}$`, 'i')) } });
    const charges = await loadPriceCharges();
    const byFinal = isTrue(query.finalPrices);
    const price = byFinal
        ? finalPriceFilter(toNumber(query.minPrice), toNumber(query.maxPrice), charges)
        : priceFilter(toNumber(query.minPrice), toNumber(query.maxPrice));
    if (price) filters.push(price);
    // "Minimum 35% off" tiles (QUICK_MOBILE_SPEC.md): the saving on the listed
    // MRP, for products that carry one.
    const minDiscount = toNumber(query.minDiscount);
    if (minDiscount && minDiscount > 0 && minDiscount < 100) {
        const paid = byFinal ? finalPriceExpression('$price', charges) : '$price';
        // The price cards cross out: the MRP, else the seller's "other price".
        const compare = { $cond: [{ $gt: ['$mrp', 0] }, '$mrp', { $ifNull: ['$otherPrice', 0] }] };
        filters.push({
            $expr: {
                $and: [
                    { $gt: [compare, 0] },
                    { $gt: [compare, paid] },
                    {
                        $gte: [
                            { $multiply: [{ $divide: [{ $subtract: [compare, paid] }, compare] }, 100] },
                            minDiscount,
                        ],
                    },
                ],
            },
        });
    }
    const attrs = attributeFilter(query.attr, channel);
    if (attrs) filters.push(attrs);

    const base = { $and: filters };
    let match = term ? { $and: [...filters, wordsFilter(term)] } : base;
    let matchedBy = term ? 'words' : null;

    if (term && !(await Product.exists(match))) {
        // $text has to be at the top level of the match, next to the rest.
        match = { $and: filters, $text: { $search: term } };
        matchedBy = 'text';
    }

    const scoreStage = matchedBy === 'text'
        ? { _score: { $add: [{ $multiply: [{ $meta: 'textScore' }, 10] }, { $cond: [{ $ne: ['$isAvailable', false] }, 10, 0] }] } }
        : { _score: scoreExpression(term) };

    const [agg] = await Product.aggregate([
        { $match: match },
        { $addFields: { ...scoreStage, _price: PRICE_EXPRESSION } },
        ...(byFinal ? [{ $addFields: { _final: finalPriceExpression('$_price', charges) } }] : []),
        { $sort: byFinal ? FINAL_SORTS[sortKey] || SORTS[sortKey] : SORTS[sortKey] },
        {
            $facet: {
                items: [{ $skip: skip }, { $limit: limitNumber }, { $project: { ...PROJECTION, _price: 1 } }],
                total: [{ $count: 'value' }],
            },
        },
    ]);

    const products = (agg?.items || []).map(({ _price, ...product }) => {
        const seller = sellerById.get(String(product.sellerId));
        return withFinalPrices({
            ...product,
            // "From ₹X" for products with variants; the same number price sorts use.
            displayPrice: _price,
            variants: serializeProductVariants(product.variants, { product, channel })
                .filter((v) => !channel || v.enabledIn[channel]),
            ...productChannelFields(product, channel),
            inStock: channel ? productChannelFields(product).availableIn[channel] : product.isAvailable !== false,
            seller: seller
                ? {
                    _id: seller._id,
                    name: seller.sellerName || '',
                    image: seller.profileImage || '',
                    rating: seller.rating || 0,
                    isAcceptingOrders: seller.isAcceptingOrders !== false,
                    estimatedDeliveryTime: seller.estimatedDeliveryTime || '',
                    estimatedDeliveryTimeMinutes: seller.estimatedDeliveryTimeMinutes ?? null,
                }
                : null,
        }, product.gstRate, charges);
    });

    return {
        products,
        total: agg?.total?.[0]?.value || 0,
        page: pageNumber,
        limit: limitNumber,
        sort: sortKey,
        matchedBy,
        zoneFiltered: Boolean(zoneId && mongoose.Types.ObjectId.isValid(zoneId)),
        // Counted over everything matching the search and filters, so the
        // filter sheet only offers choices that lead somewhere.
        ...(isTrue(query.facets) ? { facets: await facetsFor(match, channel, byFinal ? finalPriceExpression(PRICE_EXPRESSION, charges) : PRICE_EXPRESSION) } : {}),
    };
}

/**
 * Stores near a point, nearest first, within radiusKm (default 5, max 50).
 * Uses the sellers' 2dsphere index; only approved stores with a location.
 */
export async function searchNearbyStores(query = {}) {
    const lat = toNumber(query.lat);
    const lng = toNumber(query.lng);
    if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        const { ValidationError } = await import('../../../../core/auth/errors.js');
        throw new ValidationError('lat and lng are required');
    }
    const radiusKm = Math.min(Math.max(toNumber(query.radiusKm) ?? 5, 0.1), 50);
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 20, 1), 50);

    const stores = await Seller.aggregate([
        {
            $geoNear: {
                near: { type: 'Point', coordinates: [lng, lat] },
                distanceField: 'distanceMeters',
                maxDistance: radiusKm * 1000,
                spherical: true,
                query: { status: 'approved' },
            },
        },
        { $limit: limit },
        {
            $project: {
                sellerName: 1, profileImage: 1, coverImages: { $slice: ['$coverImages', 1] }, rating: 1, totalRatings: 1,
                estimatedDeliveryTime: 1, estimatedDeliveryTimeMinutes: 1, isAcceptingOrders: 1, zoneId: 1,
                'location.area': 1, 'location.city': 1, distanceMeters: 1,
            },
        },
    ]);

    return {
        stores: stores.map(({ distanceMeters, ...s }) => ({
            ...s,
            isAcceptingOrders: s.isAcceptingOrders !== false,
            distanceKm: Math.round((distanceMeters / 1000) * 10) / 10,
        })),
        radiusKm,
    };
}
