/**
 * Seller tax invoice + shipping label for an order, printed when the seller
 * hands the parcel to the delivery partner (or courier).
 *
 *   POST /seller/orders/:orderId/invoice        create, or update HSN codes / note
 *   GET  /seller/orders/:orderId/invoice        the invoice as JSON (for the app to draw)
 *   GET  /seller/orders/:orderId/invoice/pdf    printable A4: label on top, tax invoice below
 *
 * The invoice number is given once and never changes: INV<FY>-<seq>, counted
 * per seller per financial year (April–March, IST), at most 16 characters as
 * GST requires. Amounts come from the order as it was charged: item prices are
 * before GST, a coupon discount is spread over the items in proportion, and each
 * line is taxed at the rate snapshotted on the order. Same state → CGST + SGST,
 * different state → IGST.
 */
import mongoose from 'mongoose';
import { Order } from '../models/order.model.js';
import { Seller } from '../../seller/models/seller.model.js';
import { Product } from '../../admin/models/product.model.js';
import { ValidationError, ForbiddenError, NotFoundError } from '../../../../core/auth/errors.js';
import { buildOrderIdentityFilter, CANCELLED_ORDER_STATUSES } from './order.helpers.js';

/** From acceptance onwards. Not before the seller accepts, never for a cancelled order. */
export const INVOICE_STATUSES = ['confirmed', 'preparing', 'ready_for_pickup', 'reached_pickup', 'picked_up', 'reached_drop', 'delivered'];
/** HSN codes and the note can be changed until the order is delivered. */
const EDITABLE_STATUSES = INVOICE_STATUSES.filter((s) => s !== 'delivered');
const GST_SLABS = [0, 0.25, 3, 5, 12, 18, 28, 40];
const PLATFORM_NAME = 'Sopovi';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const clean = (s) => String(s ?? '').trim();
const join = (...parts) => parts.map(clean).filter(Boolean).join(', ');
const lineKey = (item) => [clean(item.itemId), clean(item.variantId)].filter(Boolean).join(':');
const sameState = (a, b) => clean(a).toLowerCase().replace(/[^a-z]/g, '') === clean(b).toLowerCase().replace(/[^a-z]/g, '');

/** Financial year label for a date in IST: 1 Dec 2026 → "2627". */
export function financialYear(date = new Date()) {
    const ist = new Date(new Date(date).getTime() + 5.5 * 3600 * 1000);
    const y = ist.getUTCFullYear();
    const start = ist.getUTCMonth() >= 3 ? y : y - 1;
    return `${String(start).slice(-2)}${String(start + 1).slice(-2)}`;
}

const Counters = () => mongoose.connection.db.collection('invoice_counters');

async function nextInvoiceNumber(sellerId, fy) {
    const res = await Counters().findOneAndUpdate(
        { _id: `${sellerId}:${fy}` },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after' },
    );
    const seq = (res?.value ?? res)?.seq || 1;
    return `INV${fy}-${String(seq).padStart(5, '0')}`;
}

const variantText = (item, names) => {
    const a = (item.variantAttributes || []).find((x) => names.includes(clean(x.name).toLowerCase()));
    return a ? clean(a.value) : '';
};

/** Nearest GST slab when within half a percent (rounding of rupee totals), else the raw rate. */
const snapRate = (rate) => {
    const near = GST_SLABS.find((s) => Math.abs(s - rate) <= 0.5);
    return near !== undefined ? near : r2(rate);
};

const splitTax = (taxable, rate, intra) => {
    const tax = r2(taxable * rate / 100);
    if (intra) {
        const half = r2(tax / 2);
        return { cgstRate: rate / 2, cgst: half, sgstRate: rate / 2, sgst: r2(tax - half), igstRate: 0, igst: 0, tax };
    }
    return { cgstRate: 0, cgst: 0, sgstRate: 0, sgst: 0, igstRate: rate, igst: tax, tax };
};

const isCod = (order) => ['cash', 'cod'].includes(clean(order.payment?.method).toLowerCase());

/**
 * The full invoice for an order, from the order, the seller and the stored
 * invoice record (number, date, HSN codes, note). Pure: no writes.
 */
export function buildInvoice(order, seller, record, { productHsn = {} } = {}) {
    const pricing = order.pricing || {};
    const items = order.items || [];
    const subtotal = Number(pricing.subtotal) || items.reduce((s, i) => s + (Number(i.price) || 0) * (Number(i.quantity) || 1), 0);
    const discount = Math.min(Number(pricing.discount) || 0, subtotal);
    const share = subtotal > 0 ? (subtotal - discount) / subtotal : 1;

    const ship = order.deliveryAddress || {};
    const customerName = clean(ship.fullName || ship.name || order.customerName) || 'Customer';
    const sellerState = clean(seller?.location?.state || seller?.state);
    const customerState = clean(ship.state);
    const intra = sellerState && customerState ? sameState(sellerState, customerState) : true;

    // Lines with no rate of their own were taxed at the order-wide rate of the
    // day; recover it from what was actually charged.
    const base = items.map((it) => {
        const gross = r2((Number(it.price) || 0) * (Number(it.quantity) || 1));
        const taxable = r2(gross * share);
        const own = it.gstRate;
        const hasOwn = own !== null && own !== undefined && Number.isFinite(Number(own));
        return { it, gross, taxable, discount: r2(gross - taxable), ownRate: hasOwn ? Number(own) : null };
    });
    const ownTax = base.filter((b) => b.ownRate !== null).reduce((s, b) => s + b.taxable * b.ownRate / 100, 0);
    const fallbackTaxable = base.filter((b) => b.ownRate === null).reduce((s, b) => s + b.taxable, 0);
    const fallbackRate = fallbackTaxable > 0 ? snapRate(Math.max(0, (Number(pricing.tax) || 0) - ownTax) / fallbackTaxable * 100) : 0;

    const hsnOverrides = record?.hsn || {};
    const lines = base.map(({ it, gross, taxable, discount: lineDiscount, ownRate }) => {
        const rate = ownRate !== null ? ownRate : fallbackRate;
        const key = lineKey(it);
        const size = variantText(it, ['size']);
        const color = variantText(it, ['color', 'colour']);
        return {
            key,
            description: it.variantName ? `${it.name} - ${it.variantName}` : it.name,
            name: it.name,
            sku: clean(it.sku),
            size,
            color,
            hsn: clean(hsnOverrides[key] || productHsn[clean(it.itemId)]),
            quantity: Number(it.quantity) || 1,
            unitPrice: r2(it.price),
            gross,
            discount: lineDiscount,
            taxable,
            gstRate: rate,
            ...splitTax(taxable, rate, intra),
            total: r2(taxable + r2(taxable * rate / 100)),
        };
    });

    const charges = [];
    const deliveryFee = r2(pricing.deliveryFee);
    if (deliveryFee > 0) {
        const gst = r2(pricing.deliveryFeeGst);
        const rate = gst > 0 ? snapRate(gst / deliveryFee * 100) : 0;
        charges.push({ key: 'delivery', description: 'Delivery charges', hsn: '996812', quantity: null, gross: deliveryFee, discount: 0, taxable: deliveryFee, gstRate: rate, ...splitTax(deliveryFee, rate, intra), total: r2(deliveryFee + r2(deliveryFee * rate / 100)) });
    }
    const packaging = r2(pricing.packagingFee);
    if (packaging > 0) {
        charges.push({ key: 'packaging', description: 'Packaging charges', hsn: '', quantity: null, gross: packaging, discount: 0, taxable: packaging, gstRate: 0, ...splitTax(packaging, 0, intra), total: packaging });
    }

    const all = [...lines, ...charges];
    const sum = (f) => r2(all.reduce((s, l) => s + (Number(l[f]) || 0), 0));
    const totals = {
        gross: sum('gross'), discount: sum('discount'), taxable: sum('taxable'),
        cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), tax: sum('tax'), total: sum('total'),
    };

    const orderTotal = r2(pricing.total);
    const cod = isCod(order);
    const paid = String(order.payment?.status || '').toLowerCase() === 'paid';
    const codAmount = cod && !paid ? r2(order.payment?.amountDue ?? orderTotal) : 0;

    const sellerAddress = join(
        seller?.location?.addressLine1 || seller?.addressLine1,
        seller?.location?.addressLine2 || seller?.addressLine2,
        seller?.location?.area || seller?.area,
        seller?.location?.city || seller?.city,
        sellerState,
    ) || clean(seller?.location?.formattedAddress || seller?.location?.address);
    const sellerPincode = clean(seller?.location?.pincode || seller?.pincode);

    const shipment = order.shipment || null;
    const rider = order.dispatch?.deliveryPartnerId && typeof order.dispatch.deliveryPartnerId === 'object' ? order.dispatch.deliveryPartnerId : null;
    const orderNumber = clean(order.order_id || order.orderId) || String(order._id);
    const trackingNumber = clean(shipment?.awb) || orderNumber;

    return {
        invoiceNumber: record.number,
        invoiceDate: record.date,
        financialYear: record.financialYear,
        copy: 'Original For Recipient',
        orderNumber,
        orderId: String(order._id),
        orderDate: order.createdAt,
        orderStatus: order.orderStatus,
        fulfilmentMode: order.fulfilmentMode || 'quick',
        note: clean(record.note),
        editable: EDITABLE_STATUSES.includes(order.orderStatus),
        label: {
            paymentMode: cod ? 'COD' : 'PREPAID',
            headline: cod && codAmount > 0 ? `COD: Collect Rs.${codAmount.toFixed(2)}` : 'PREPAID: Do not collect cash',
            codAmount,
            carrier: clean(shipment?.courierName) || `${PLATFORM_NAME} Delivery`,
            trackingNumber,
            barcodeValue: trackingNumber,
            qrValue: `SOPOVI:${orderNumber}`,
            deliveryPartner: rider ? { name: clean(rider.fullName || rider.name), phone: clean(rider.phone || rider.phoneNumber) } : null,
            destinationCode: clean(ship.zipCode),
            returnCode: sellerPincode,
            customer: {
                name: customerName,
                // Phone is left off the printed label; the rider sees it in their app.
                addressLines: [clean(ship.street), clean(ship.additionalDetails)].filter(Boolean),
                city: clean(ship.city),
                state: customerState,
                pincode: clean(ship.zipCode),
            },
            returnTo: {
                name: clean(seller?.sellerName),
                address: sellerAddress,
                pincode: sellerPincode,
            },
            products: lines.map((l) => ({ sku: l.sku, name: l.name, size: l.size, color: l.color, quantity: l.quantity })),
        },
        seller: {
            name: clean(seller?.sellerName),
            gstin: clean(seller?.gstNumber).toUpperCase(),
            pan: clean(seller?.panNumber).toUpperCase(),
            address: sellerAddress,
            state: sellerState,
            pincode: sellerPincode,
            phone: clean(seller?.primaryContactNumber || seller?.ownerPhone),
        },
        billTo: {
            name: clean(order.customerName) || customerName,
            address: join(ship.street, ship.additionalDetails, ship.city, ship.state, ship.zipCode),
            state: customerState,
        },
        shipTo: {
            name: customerName,
            address: join(ship.street, ship.additionalDetails, ship.city, ship.state, ship.zipCode),
            state: customerState,
        },
        placeOfSupply: customerState,
        supplyType: intra ? 'intra_state' : 'inter_state',
        lines,
        charges,
        totals,
        summary: {
            invoiceTotal: totals.total,
            platformFee: r2(pricing.platformFee),
            coinsDiscount: r2(order.coinsDiscount),
            orderTotal,
            amountToCollect: codAmount,
        },
        reverseCharge: false,
        footer: 'Tax is not payable on reverse charge basis. This is a computer generated invoice and does not require signature.',
    };
}

async function loadSellerOrder(orderId, sellerId) {
    const identity = buildOrderIdentityFilter(orderId);
    if (!identity) throw new ValidationError('Order id required');
    const order = await Order.findOne(identity)
        .populate('dispatch.deliveryPartnerId', 'name fullName phone phoneNumber')
        .lean();
    if (!order) throw new NotFoundError('Order not found');
    if (String(order.sellerId) !== String(sellerId)) throw new ForbiddenError('Not your seller order');
    return order;
}

async function hsnFromProducts(order) {
    const ids = (order.items || []).map((i) => i.itemId).filter((id) => mongoose.Types.ObjectId.isValid(id));
    if (!ids.length) return {};
    const products = await Product.find({ _id: { $in: ids } }).select('hsnCode').lean();
    return Object.fromEntries(products.filter((p) => p.hsnCode).map((p) => [String(p._id), p.hsnCode]));
}

const loadSeller = (sellerId) => Seller.findById(sellerId)
    .select('sellerName ownerPhone primaryContactNumber gstNumber panNumber location addressLine1 addressLine2 area city state pincode')
    .lean();

const HSN_RX = /^[0-9]{4,8}$/;

/**
 * Creates the invoice (first call gives the number), or updates its HSN codes
 * and note. `hsn` is { [line key]: code }; codes given are also saved on the
 * products so the next order picks them up.
 */
export async function generateSellerInvoice(orderId, sellerId, body = {}) {
    const order = await loadSellerOrder(orderId, sellerId);
    if (CANCELLED_ORDER_STATUSES.includes(order.orderStatus)) throw new ValidationError('This order is cancelled; it has no invoice.', { code: 'ORDER_CANCELLED' });
    if (!INVOICE_STATUSES.includes(order.orderStatus)) throw new ValidationError('Accept the order first; the invoice can be made once it is confirmed.', { code: 'ORDER_NOT_ACCEPTED' });

    const existing = order.invoice?.number ? order.invoice : null;
    const wantsChange = body.hsn !== undefined || body.note !== undefined;
    if (existing && wantsChange && !EDITABLE_STATUSES.includes(order.orderStatus)) {
        throw new ValidationError('This order is delivered; its invoice can no longer be changed.', { code: 'INVOICE_LOCKED' });
    }

    const keys = new Set((order.items || []).map(lineKey));
    const hsn = { ...(existing?.hsn || {}) };
    if (body.hsn !== undefined) {
        if (!body.hsn || typeof body.hsn !== 'object' || Array.isArray(body.hsn)) throw new ValidationError('hsn must be an object of { lineKey: code }');
        for (const [k, v] of Object.entries(body.hsn)) {
            if (!keys.has(k)) throw new ValidationError(`Unknown line ${k}`);
            const code = clean(v);
            if (code && !HSN_RX.test(code)) throw new ValidationError(`HSN code for ${k} must be 4 to 8 digits`);
            if (code) hsn[k] = code; else delete hsn[k];
        }
    }
    let note = existing?.note || '';
    if (body.note !== undefined) {
        note = clean(body.note);
        if (note.length > 300) throw new ValidationError('Note can be at most 300 characters');
    }

    const now = new Date();
    let record;
    if (existing) {
        record = { ...existing, hsn, note, updatedAt: now };
        await Order.collection.updateOne({ _id: order._id }, { $set: { 'invoice.hsn': hsn, 'invoice.note': note, 'invoice.updatedAt': now } });
    } else {
        const fy = financialYear(now);
        const number = await nextInvoiceNumber(String(sellerId), fy);
        record = { number, date: now, financialYear: fy, generatedAt: now, generatedBy: new mongoose.Types.ObjectId(String(sellerId)), updatedAt: now, hsn, note, downloads: 0 };
        // Conditional: two taps at once give one number (the loser re-reads).
        const res = await Order.collection.updateOne(
            { _id: order._id, $or: [{ 'invoice.number': { $exists: false } }, { 'invoice.number': null }] },
            { $set: { invoice: record } },
        );
        if (!res.modifiedCount) {
            const fresh = await Order.findById(order._id).select('invoice').lean();
            record = fresh.invoice;
        }
    }

    // Remember HSN codes on the products for the next order.
    const byItem = {};
    for (const it of order.items || []) {
        const code = hsn[lineKey(it)];
        if (code && mongoose.Types.ObjectId.isValid(it.itemId)) byItem[it.itemId] = code;
    }
    if (Object.keys(byItem).length) {
        await Product.collection.bulkWrite(Object.entries(byItem).map(([id, code]) => ({
            updateOne: { filter: { _id: new mongoose.Types.ObjectId(id), sellerId: new mongoose.Types.ObjectId(String(sellerId)) }, update: { $set: { hsnCode: code } } },
        })));
    }

    const [seller, productHsn] = await Promise.all([loadSeller(sellerId), hsnFromProducts(order)]);
    return { invoice: buildInvoice(order, seller, record, { productHsn }), created: !existing };
}

/** The stored invoice, drawn fresh from the order. 404 until it is generated. */
export async function getSellerInvoice(orderId, sellerId, { countDownload = false } = {}) {
    const order = await loadSellerOrder(orderId, sellerId);
    if (!order.invoice?.number) {
        const err = new NotFoundError('No invoice yet. Generate it first.');
        err.data = { code: 'INVOICE_NOT_GENERATED' };
        throw err;
    }
    if (countDownload) await Order.collection.updateOne({ _id: order._id }, { $inc: { 'invoice.downloads': 1 } });
    const [seller, productHsn] = await Promise.all([loadSeller(sellerId), hsnFromProducts(order)]);
    return buildInvoice(order, seller, order.invoice, { productHsn });
}
