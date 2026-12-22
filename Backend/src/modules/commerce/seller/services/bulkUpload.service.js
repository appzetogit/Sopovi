import { assertCustomerPriceWithinMrp } from '../../shared/commission.js';
import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { Product } from '../../admin/models/product.model.js';
import { Category } from '../../admin/models/category.model.js';
import { Seller } from '../models/seller.model.js';
import { ValidationError } from '../../../../core/auth/errors.js';
import { normalizeFoodType } from '../../shared/foodType.js';
import { applyCategoryAttributes, getCategoryAttributes } from '../../admin/services/attribute.service.js';
import { normalizeProductImages } from '../../admin/services/productImages.util.js';
import { logger } from '../../../../utils/logger.js';
import { CHANNELS, approvedChannelsOf, availableInPipeline } from '../../shared/channels.js';
import { isHostedUploadUrl, saveImageFromUrl } from '../../../../services/storage.service.js';

const PREP_TIME_OPTIONS = [
    '5-10 mins', '10-15 mins', '15-20 mins', '20-25 mins', 
    '25-30 mins', '30-40 mins', '40-50 mins', '50+ mins'
];

const TEMPLATE_SAMPLE_ROW_SIGNATURE = Object.freeze({
    category: 'starters',
    name: 'paneer tikka',
    description: 'spicy marinated paneer grilled to perfection',
    price: 250,
    foodType: 'veg',
    prepTime: '20-25 mins',
    imageUrl: 'https://example.com/paneer.jpg',
    variants: [
        { name: 'half', price: 150 },
        { name: 'full', price: 280 }
    ]
});

const isLegacyTemplateSampleRow = (data = {}) => {
    const normalizedVariants = Array.isArray(data.variants)
        ? data.variants.map((v) => ({
            name: String(v?.name || '').trim().toLowerCase(),
            price: Number(v?.price || 0)
        }))
        : [];

    if (normalizedVariants.length !== TEMPLATE_SAMPLE_ROW_SIGNATURE.variants.length) return false;

    const variantsMatch = TEMPLATE_SAMPLE_ROW_SIGNATURE.variants.every((sampleVariant, idx) => {
        const rowVariant = normalizedVariants[idx];
        return (
            rowVariant &&
            rowVariant.name === sampleVariant.name &&
            rowVariant.price === sampleVariant.price
        );
    });

    if (!variantsMatch) return false;

    return (
        String(data.category || '').trim().toLowerCase() === TEMPLATE_SAMPLE_ROW_SIGNATURE.category &&
        String(data.name || '').trim().toLowerCase() === TEMPLATE_SAMPLE_ROW_SIGNATURE.name &&
        String(data.description || '').trim().toLowerCase() === TEMPLATE_SAMPLE_ROW_SIGNATURE.description &&
        Number(data.price || 0) === TEMPLATE_SAMPLE_ROW_SIGNATURE.price &&
        String(data.foodType || '').trim().toLowerCase() === TEMPLATE_SAMPLE_ROW_SIGNATURE.foodType &&
        String(data.prepTime || '').trim().toLowerCase() === TEMPLATE_SAMPLE_ROW_SIGNATURE.prepTime &&
        String(data.imageUrl || '').trim().toLowerCase() === TEMPLATE_SAMPLE_ROW_SIGNATURE.imageUrl
    );
};

/**
 * Optional per-channel columns (CHANNELS_CONTRACT.md). Blank keeps the
 * product's current value (or the default for a new product); "Yes" needs the
 * seller to be approved for that channel.
 */
const CHANNEL_COLUMNS = Object.freeze([
    { header: 'Sell in Quick (Yes/No)', key: 'sellQuick', channel: 'quick', kind: 'sell' },
    { header: 'Sell in Shop (Yes/No)', key: 'sellShop', channel: 'shop', kind: 'sell' },
    { header: 'Quick stock', key: 'stockQuick', channel: 'quick', kind: 'stock' },
    { header: 'Shop stock', key: 'stockShop', channel: 'shop', kind: 'stock' },
]);
const CHANNEL_LABEL = { quick: 'Quick', shop: 'Shop' };

/** Optional product columns. Blank keeps the product's current value. */
const DETAIL_COLUMNS = Object.freeze([
    { header: 'Brand', key: 'brand', width: 18 },
    { header: 'MRP', key: 'mrp', width: 12 },
    { header: 'GST %', key: 'gstRate', width: 10 },
    { header: 'SKU', key: 'sku', width: 18 },
]);

/** Variants the template has room for. A sheet with more "Variant N ..." columns also works. */
const TEMPLATE_VARIANTS = 10;
/** "Variant N <part>" columns; only Name and Price are in every template. */
const VARIANT_PARTS = Object.freeze([
    { part: 'Name', key: 'name', width: 20 },
    { part: 'Price', key: 'price', width: 15 },
    { part: 'MRP', key: 'mrp', width: 15 },
    { part: 'SKU', key: 'sku', width: 18 },
    { part: 'Size', key: 'size', width: 14 },
    { part: 'Colour', key: 'colour', width: 16 },
]);

const MAX_ITEMS = 500;
const SAVE_ATTEMPTS = 3;

const normalizeHeader = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();

/** A problem with one row, reported as is (no "Parsing error" prefix). */
const rowError = (message) => Object.assign(new Error(message), { rowError: true });

/** "Yes"/"No"/blank -> true/false/undefined; anything else throws. */
function parseYesNo(raw, header) {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v) return undefined;
    if (['yes', 'y', 'true', '1'].includes(v)) return true;
    if (['no', 'n', 'false', '0'].includes(v)) return false;
    throw rowError(`${header} must be Yes or No`);
}

/** Whole number >= 0, or blank (undefined). */
function parseStockCount(raw, header) {
    const v = String(raw ?? '').trim();
    if (!v) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw rowError(`${header} must be a whole number of 0 or more`);
    return n;
}

/** A price-like number, or undefined when blank. Anything that is not a number is an error, not 0. */
function parseAmount(raw, header, { max = Infinity } = {}) {
    const v = String(raw ?? '').replace(/[₹,%\s]/g, '');
    if (!v) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > max) {
        throw rowError(`${header} must be a number${max < Infinity ? ` from 0 to ${max}` : ' of 0 or more'}`);
    }
    return n;
}

const columnLetter = (n) => (n > 26 ? columnLetter(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));

/**
 * Generates an Excel template for bulk menu upload.
 */
export async function generateBulkMenuTemplate() {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Menu Template');

    // Define Columns
    sheet.columns = [
        { header: 'Category*', key: 'category', width: 20 },
        { header: 'Item Name*', key: 'name', width: 30 },
        { header: 'Description', key: 'description', width: 40 },
        { header: 'Base Price*', key: 'price', width: 15 },
        { header: 'Veg/Non-Veg (optional)', key: 'foodType', width: 25 },
        { header: 'Recommended (Yes/No)', key: 'isRecommended', width: 25 },
        { header: 'Preparation Time*', key: 'prepTime', width: 25 },
        { header: 'Image URL', key: 'imageUrl', width: 40 },
        ...DETAIL_COLUMNS,
        ...CHANNEL_COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.kind === 'sell' ? 22 : 14 })),
        ...Array.from({ length: TEMPLATE_VARIANTS }, (_, i) => VARIANT_PARTS.map((v) => ({
            header: `Variant ${i + 1} ${v.part}`, key: `v${i + 1}_${v.key}`, width: v.width,
        }))).flat(),
    ];

    // Style headers
    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFE0E0E0' }
    };

    const lettersOf = (keys) => keys.map((key) => columnLetter(sheet.columns.findIndex((c) => c.key === key) + 1));
    const variantKeys = (key) => Array.from({ length: TEMPLATE_VARIANTS }, (_, i) => `v${i + 1}_${key}`);
    const amountColumns = lettersOf(['price', 'mrp', ...variantKeys('price'), ...variantKeys('mrp')]);
    const [gstColumn] = lettersOf(['gstRate']);
    const sellColumns = lettersOf(['sellQuick', 'sellShop']);
    const stockColumns = lettersOf(['stockQuick', 'stockShop']);

    // Add Data Validations for 500 rows
    for (let i = 2; i <= 501; i++) {
        // Food Type Dropdown
        sheet.getCell(`E${i}`).dataValidation = {
            type: 'list',
            allowBlank: false,
            formulae: ['"Veg,Non-Veg"']
        };

        // Recommended Dropdown
        sheet.getCell(`F${i}`).dataValidation = {
            type: 'list',
            allowBlank: true,
            formulae: ['"Yes,No"']
        };

        // Preparation Time Dropdown
        sheet.getCell(`G${i}`).dataValidation = {
            type: 'list',
            allowBlank: false,
            formulae: [`"${PREP_TIME_OPTIONS.join(',')}"`]
        };

        // Numeric Validation for Prices
        amountColumns.forEach((col) => {
            sheet.getCell(`${col}${i}`).dataValidation = {
                type: 'decimal',
                operator: 'greaterThanOrEqual',
                showErrorMessage: true,
                allowBlank: true,
                formulae: [0],
                errorTitle: 'Invalid Price',
                error: 'Price must be a number greater than or equal to 0'
            };
        });

        sheet.getCell(`${gstColumn}${i}`).dataValidation = {
            type: 'decimal',
            operator: 'between',
            showErrorMessage: true,
            allowBlank: true,
            formulae: [0, 100],
            errorTitle: 'Invalid GST',
            error: 'GST must be a number from 0 to 100, like 5 or 18'
        };

        // Channel columns: Yes/No, then whole-number stock.
        sellColumns.forEach((col) => {
            sheet.getCell(`${col}${i}`).dataValidation = {
                type: 'list',
                allowBlank: true,
                formulae: ['"Yes,No"']
            };
        });
        stockColumns.forEach((col) => {
            sheet.getCell(`${col}${i}`).dataValidation = {
                type: 'whole',
                operator: 'greaterThanOrEqual',
                showErrorMessage: true,
                allowBlank: true,
                formulae: [0],
                errorTitle: 'Invalid Stock',
                error: 'Stock must be a whole number of 0 or more (blank keeps the current stock)'
            };
        });
    }

    return workbook;
}

/* ------------------------------------------------- merging a row into a product */

const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const attributeKey = (attributes = []) =>
    attributes.map((a) => `${a.name}=${a.value}`.toLowerCase()).sort().join('|');
/** The parts of a variant a customer sees; a change here needs the admin's approval. */
const variantFace = (variants = []) =>
    JSON.stringify(variants.map((v) => [v.name, Number(v.price), v.mrp ?? null, attributeKey(v.attributes)]));

/**
 * The product's variants with the row's changes on top. A variant is found by
 * its name, else by its size/colour, else by its SKU, and keeps its id, stock,
 * photos and everything else the sheet does not mention. Variants the sheet
 * leaves out stay; new ones are added at the end.
 */
function mergeVariants(existing = [], rows = []) {
    const merged = existing.map((v) => ({ ...v }));
    const used = new Set();
    for (const row of rows) {
        const free = (test) => merged.findIndex((v, i) => !used.has(i) && test(v));
        const key = attributeKey(row.attributes);
        let at = row.name ? free((v) => same(v.name, row.name)) : -1;
        if (at < 0 && key) at = free((v) => attributeKey(v.attributes) === key);
        if (at < 0 && row.sku) at = free((v) => v.sku && same(v.sku, row.sku));

        const name = row.name || row.attributes.map((a) => a.value).join(' / ') || merged[at]?.name;
        if (!name) throw rowError(`Variant ${row.number} needs a name, size or colour`);
        const given = {
            ...(row.name && { name: row.name }),
            ...(row.price !== undefined && { price: row.price }),
            ...(row.mrp !== undefined && { mrp: row.mrp }),
            ...(row.sku && { sku: row.sku }),
            ...(row.attributes.length && { attributes: row.attributes }),
        };
        if (at < 0) {
            merged.push({ _id: new mongoose.Types.ObjectId(), name, ...given });
            at = merged.length - 1;
        } else {
            merged[at] = { ...merged[at], ...given };
        }
        used.add(at);
        if (!(Number(merged[at].price) > 0)) throw rowError(`Variant ${row.number} (${name}) needs a price above 0`);
    }

    // Only what this row touched: an older clash elsewhere is not its fault.
    for (const at of used) {
        const v = merged[at];
        const others = merged.filter((_, i) => i !== at);
        if (others.some((o) => same(o.name, v.name))) throw rowError(`Two variants are named ${v.name}`);
        const key = attributeKey(v.attributes);
        if (key && others.some((o) => attributeKey(o.attributes) === key)) {
            throw rowError(`Two variants have the same size and colour: ${v.name}`);
        }
    }
    return merged;
}

function assertWithinMrp(price, mrp, variants) {
    for (const v of variants) {
        const limit = v.mrp ?? mrp;
        if (limit > 0 && v.price > limit) throw rowError(`Price of ${v.name} (${v.price}) cannot be above its MRP of ${limit}`);
    }
    if (!variants.length && mrp > 0 && price > mrp) throw rowError(`Price (${price}) cannot be above the MRP of ${mrp}`);
}

/**
 * Creates or updates one row's product.
 *
 * On an update only what the sheet gives is written. It goes back for approval
 * by the same rule as an edit in the app: only when something a customer sees
 * has changed. The write is conditional on the product being untouched since it
 * was read, so an order taking stock meanwhile is not undone; it is read again.
 */
async function saveRow({ data, category: namedCategory, imageUrl, fetchImage, seller, insertChannels, approvalStatus }) {
    for (let attempt = 1; ; attempt += 1) {
        const existing = await Product.findOne({ name: data.name, sellerId: seller._id }).select('+imageSourceUrl').lean();
        // Category names repeat ("T-Shirts" under Men and Women): keep the one it is in.
        const category = existing?.categoryId && same(existing.categoryName, data.category)
            ? { _id: existing.categoryId, name: existing.categoryName }
            : namedCategory;
        const variantRows = await withAttributes(data.variants, category._id);
        if (!variantRows.length && existing?.variants?.length && data.price !== undefined && data.price !== existing.price) {
            throw rowError('This item has variants. Change the price in its Variant columns');
        }
        const variants = variantRows.length ? mergeVariants(existing?.variants, variantRows) : (existing?.variants || []);
        const price = variants.length ? Math.min(...variants.map((v) => v.price)) : (data.price ?? existing?.price);
        if (price === undefined || (!existing && !(price > 0))) throw rowError('Base Price must be more than 0');
        assertWithinMrp(price, data.mrp ?? existing?.mrp, variants);
        if (!existing || data.price !== undefined || data.mrp !== undefined || variantRows.length) {
            await assertCustomerPriceWithinMrp({ sellerId: seller._id, categoryId: category._id, price, mrp: data.mrp ?? existing?.mrp, variants })
                .catch((err) => { throw rowError(err.message); });
        }

        const set = {
            categoryId: category._id,
            categoryName: category.name,
            price,
            ...(variantRows.length && { variants }),
            ...(data.description && { description: data.description }),
            ...(data.foodType && { foodType: normalizeFoodType(data.foodType) }),
            ...(data.isRecommended !== undefined && { isRecommended: data.isRecommended }),
            ...(data.prepTime && { preparationTime: data.prepTime }),
            ...(data.brand && { brand: data.brand }),
            ...(data.sku && { sku: data.sku }),
            ...(data.mrp !== undefined && { mrp: data.mrp }),
            ...(data.gstRate !== undefined && { gstRate: data.gstRate }),
        };
        // The same link as last time is the photo the product already has.
        if (imageUrl && imageUrl !== existing?.imageSourceUrl && imageUrl !== existing?.image) {
            const url = await fetchImage();
            if (url) Object.assign(set, normalizeProductImages({ image: url }, existing || {}), { imageSourceUrl: imageUrl });
        }

        const now = new Date();
        const approval = approvalStatus === 'pending'
            ? { approvalStatus, requestedAt: now, approvedAt: null, rejectionReason: '', rejectedAt: null }
            : { approvalStatus, requestedAt: null, approvedAt: now, rejectionReason: '', rejectedAt: null };

        if (!existing) {
            await Product.create({
                ...set,
                ...approval,
                name: data.name,
                sellerId: seller._id,
                channels: { ...insertChannels, ...data.channels },
                stock: data.stock,
            });
            return;
        }

        const changed = ['price', 'description', 'foodType', 'preparationTime', 'image']
            .some((key) => key in set && String(set[key] ?? '') !== String(existing[key] ?? ''))
            || String(existing.categoryId || '') !== String(category._id)
            || (set.variants && variantFace(set.variants) !== variantFace(existing.variants));
        const alreadyFine = (existing.approvalStatus || 'approved') === 'approved';
        if (!alreadyFine || (changed && approvalStatus === 'pending')) Object.assign(set, approval);

        for (const c of CHANNELS) {
            if (data.channels[c] !== undefined) set[`channels.${c}`] = data.channels[c];
            if (data.stock[c] !== undefined) {
                set[`stock.${c}`] = data.stock[c];
                set[`lowStockNotifiedAt.${c}`] = null;
            }
        }
        const res = await Product.updateOne(
            { _id: existing._id, sellerId: seller._id, updatedAt: existing.updatedAt ?? null },
            { $set: set },
            { runValidators: true },
        );
        if (res.matchedCount === 1) return;
        if (attempt >= SAVE_ATTEMPTS) throw rowError('This item was being changed at the same time. Please upload it again');
    }
}

/**
 * Processes the uploaded bulk menu Excel file.
 */
export async function processBulkMenuUpload(sellerId, fileBuffer, options = {}) {
    const approvalStatus = options.approvalStatus === 'approved' ? 'approved' : 'pending';
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(fileBuffer);
    const sheet = workbook.getWorksheet(1);
    if (!sheet) throw new ValidationError('Invalid Excel file: worksheet missing');

    const requiredHeaders = [
        'Category*',
        'Item Name*',
        'Description',
        'Base Price*',
        'Veg/Non-Veg (optional)',
        'Recommended (Yes/No)',
        'Preparation Time*',
        'Image URL',
        'Variant 1 Name',
        'Variant 1 Price',
        'Variant 2 Name',
        'Variant 2 Price',
        'Variant 3 Name',
        'Variant 3 Price',
    ];

    const headerRow = sheet.getRow(1);
    // Every column is found by its header, wherever it is in the sheet.
    const columnOf = new Map();
    headerRow.eachCell((cell, index) => {
        const header = normalizeHeader(cell.text);
        if (header && !columnOf.has(header)) columnOf.set(header, index);
    });
    const missingHeaders = requiredHeaders.filter(
        (header) => !columnOf.has(normalizeHeader(header)),
    );
    if (missingHeaders.length > 0) {
        throw new ValidationError(
            `Uploaded Excel is missing required column(s): ${missingHeaders.join(', ')}`,
        );
    }

    const variantNumbers = [...new Set(
        [...columnOf.keys()].map((h) => h.match(/^variant (\d+) (?:name|size|colou?r)$/)?.[1]).filter(Boolean).map(Number),
    )].sort((a, b) => a - b);

    const seller = await Seller.findById(sellerId).lean();
    const approvedChannels = approvedChannelsOf(seller);
    const insertChannels = approvedChannels.length
        ? Object.fromEntries(CHANNELS.map((c) => [c, approvedChannels.includes(c)]))
        : { quick: true, shop: true };
    if (!seller) throw new ValidationError('Store not found');

    const items = [];
    const parsingErrors = [];
    let skippedRows = 0;
    let rowCount = 0;

    const getTextValue = (cell) => {
        if (!cell || cell.value === null || cell.value === undefined) return '';
        
        // Handle Hyperlinks (often how URLs are stored in Excel)
        if (typeof cell.value === 'object') {
            if (cell.value.hyperlink) return String(cell.value.hyperlink).trim();
            if (cell.value.text) return String(cell.value.text).trim();
        }
        
        // Handle Rich Text
        if (cell.value.richText) {
            return cell.value.richText.map(rt => rt.text).join('').trim();
        }
        
        // Handle Formula Result
        if (typeof cell.value === 'object' && cell.value.result !== undefined) {
            return String(cell.value.result).trim();
        }
        
        // Handle Shared Strings / Plain Values
        return String(cell.value).trim();
    };

    sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return; // Skip Header
        const cell = (header) => {
            const index = columnOf.get(normalizeHeader(header));
            return index ? row.getCell(index) : null;
        };
        const text = (header) => getTextValue(cell(header));
        if (rowCount >= MAX_ITEMS) {
            if (text('Category*') || text('Item Name*')) skippedRows += 1;
            return;
        }

        try {
            const data = {
                category: text('Category*'),
                name: text('Item Name*'),
                description: text('Description'),
                price: parseAmount(text('Base Price*'), 'Base Price'),
                foodType: text('Veg/Non-Veg (optional)'),
                isRecommended: parseYesNo(text('Recommended (Yes/No)'), 'Recommended'),
                prepTime: text('Preparation Time*'),
                imageUrl: text('Image URL'),
                brand: text('Brand'),
                sku: text('SKU'),
                mrp: parseAmount(text('MRP'), 'MRP'),
                gstRate: parseAmount(text('GST %'), 'GST %', { max: 100 }),
                variants: [],
                channels: {},
                stock: {}
            };
            // Typing "5%" in Excel stores 0.05 with a percent format.
            if (data.gstRate !== undefined && typeof cell('GST %').value === 'number' && String(cell('GST %').numFmt || '').includes('%')) {
                data.gstRate = Math.round(data.gstRate * 10000) / 100;
            }
            for (const col of CHANNEL_COLUMNS) {
                const raw = text(col.header);
                if (col.kind === 'sell') {
                    const on = parseYesNo(raw, col.header);
                    if (on !== undefined) data.channels[col.channel] = on;
                } else {
                    const count = parseStockCount(raw, col.header);
                    if (count !== undefined) data.stock[col.channel] = count;
                }
            }

            // Mandatory Field Check
            if (!data.category || !data.name) {
                // Only report as error if row is not completely empty
                const hasAnyData = row.values.some(v => v !== null && v !== undefined && v !== '');
                if (hasAnyData) {
                    parsingErrors.push({
                        row: rowNumber,
                        item: data.name || 'Unknown Entry',
                        error: 'Category and Item Name are mandatory'
                    });
                }
                return;
            }

            rowCount++;

            // Channel columns against the seller's approved channels.
            for (const c of CHANNELS) {
                if (data.channels[c] === true && !approvedChannels.includes(c)) {
                    throw rowError(`Your store is not approved to sell in ${CHANNEL_LABEL[c]}`);
                }
                if (data.stock[c] !== undefined && !approvedChannels.includes(c)) {
                    throw rowError(`${CHANNEL_LABEL[c]} stock given, but your store is not approved to sell in ${CHANNEL_LABEL[c]}`);
                }
            }
            if (CHANNELS.every((c) => data.channels[c] === false)) {
                throw rowError('A product must sell in at least one of Quick or Shop');
            }

            for (const number of variantNumbers) {
                const label = `Variant ${number}`;
                const variant = {
                    number,
                    name: text(`${label} Name`),
                    price: parseAmount(text(`${label} Price`), `${label} Price`),
                    mrp: parseAmount(text(`${label} MRP`), `${label} MRP`),
                    sku: text(`${label} SKU`),
                    size: text(`${label} Size`),
                    colour: text(`${label} Colour`) || text(`${label} Color`),
                };
                const { number: _n, ...given } = variant;
                if (Object.values(given).some((v) => v !== '' && v !== undefined)) data.variants.push(variant);
            }

            // Backward compatibility guard:
            // Old templates had a pre-filled sample row (Paneer Tikka). Skip it automatically.
            if (isLegacyTemplateSampleRow(data)) {
                return;
            }

            // Two rows for one item would each undo the other.
            const earlier = items.find((it) => it.data.name === data.name);
            if (earlier) throw rowError(`Same item name as row ${earlier.rowNumber}. Put all its variants in one row`);

            items.push({ data, rowNumber });
        } catch (err) {
            parsingErrors.push({
                row: rowNumber,
                item: text('Item Name*') || 'Unknown Entry',
                error: err.rowError ? err.message : `Parsing error: ${err.message}`
            });
        }
    });

    if (skippedRows) {
        parsingErrors.push({ row: 'N/A', item: `${skippedRows} more item(s)`, error: `Only ${MAX_ITEMS} items can be uploaded at a time. Upload the rest in another file` });
    }

    if (items.length === 0 && parsingErrors.length === 0) {
        throw new ValidationError('No valid items found in the Excel sheet');
    }

    const results = {
        success: 0,
        // The skipped rows share one message but are each a row that was not saved.
        failed: parsingErrors.length + Math.max(0, skippedRows - 1),
        details: [...parsingErrors]
    };

    // --- OPTIMIZATION: Resolve All Categories First ---
    const categoryCache = new Map();
    const uniqueCategoryNames = [...new Set(items.map(it => it.data.category))];
    
    for (const catName of uniqueCategoryNames) {
        const normalized = catName.trim();
        let cat = await Category.findOne({
            name: { $regex: new RegExp(`^${escapeRegExp(normalized)}$`, 'i') },
            $or: [{ sellerId: null }, { sellerId: seller._id }]
        });

        if (!cat) {
            cat = await Category.create({
                name: normalized,
                sellerId: seller._id,
                createdBySellerId: seller._id,
                approvalStatus: 'approved',
                zoneId: seller.zoneId,
                isActive: true
            });
        }
        categoryCache.set(normalized.toLowerCase(), cat);
    }

    // --- OPTIMIZATION: Batch process items with concurrency ---
    const CONCURRENCY = 10;
    const itemChunks = [];
    for (let i = 0; i < items.length; i += CONCURRENCY) {
        itemChunks.push(items.slice(i, i + CONCURRENCY));
    }

    for (const chunk of itemChunks) {
        const chunkPromises = chunk.map(async (item) => {
            try {
                const { data, rowNumber } = item;

                // 1. Get Pre-Resolved Category
                const category = categoryCache.get(data.category.toLowerCase());
                if (!category) throw new Error(`Category ${data.category} could not be resolved`);

                // 2. Image, fetched only if the product does not have it already
                let fetched;
                const fetchImage = () => (fetched ??= (async () => {
                    let finalImageUrl = '';
                    const trimmedUrl = data.imageUrl.trim();
                    // Keep already-hosted URLs (local VPS or legacy Cloudinary)
                    if (isHostedUploadUrl(trimmedUrl) || trimmedUrl.includes('cloudinary.com')) {
                        finalImageUrl = trimmedUrl;
                    } else if (trimmedUrl.startsWith('http') || trimmedUrl.startsWith('//')) {
                        try {
                            const urlToUpload = trimmedUrl.startsWith('//') ? `https:${trimmedUrl}` : trimmedUrl;
                            const saved = await saveImageFromUrl(
                                urlToUpload,
                                `sellers/${sellerId}/products`
                            );
                            finalImageUrl = saved.url;
                        } catch (imgErr) {
                            console.error(`Row ${rowNumber}: Image upload failed [${trimmedUrl}]:`, imgErr.message);
                        }
                    }
                    return finalImageUrl;
                })());

                await saveRow({
                    data, category, imageUrl: data.imageUrl.trim(), fetchImage,
                    seller, insertChannels, approvalStatus,
                });
                results.success++;

            } catch (err) {
                results.failed++;
                results.details.push({
                    row: item.rowNumber,
                    item: item?.data?.name || 'Unknown Entry',
                    error: err.rowError || err.name === 'ValidationError' ? err.message : `Could not be saved: ${err.message}`
                });
            }
        });

        await Promise.all(chunkPromises);
    }

    if (results.success > 0) {
        try {
            // availableIn / isAvailable are worked out from the stored document.
            await Product.collection.updateMany({ sellerId: seller._id }, availableInPipeline());
        } catch (err) {
            logger.error(`Availability refresh failed after bulk upload for seller ${sellerId}: ${err?.message || err}`);
        }
        try {
            const { invalidateCache } = await import('../../../../middleware/cache.js');
            await invalidateCache(`seller_menu:${sellerId}`);
        } catch (cacheErr) {
            console.error('Failed to invalidate cache after bulk upload:', cacheErr);
        }
    }

    return results;
}

/** Turns each variant's size and colour into attributes the category accepts. */
async function withAttributes(rows, categoryId) {
    if (!rows.some((r) => r.size || r.colour)) return rows.map((r) => ({ ...r, attributes: [] }));
    const { attributes } = await getCategoryAttributes(categoryId);
    const colourName = attributes.find((a) => ['color', 'colour'].includes(a.key))?.name || 'Color';
    return applyCategoryAttributes(categoryId, rows.map((r) => ({
        ...r,
        attributes: [
            ...(r.size ? [{ name: 'Size', value: r.size }] : []),
            ...(r.colour ? [{ name: colourName, value: r.colour }] : []),
        ],
    })));
}

/**
 * Escapes characters for use in a regular expression.
 */
function escapeRegExp(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
