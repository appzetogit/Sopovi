/**
 * Many orders at once, for a seller (their own) or an admin (sellerId null):
 * an Excel file of the orders, and the Sopovi labels of booked parcels in one PDF.
 */
import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { Seller } from '../../seller/models/seller.model.js';
import { Order } from '../models/order.model.js';
import { canExposeOrderToSeller } from './order.helpers.js';
import { LABEL_SELLER_FIELDS } from './orderInvoice.service.js';
import { buildParcelLabel, canPrint, renderParcelLabelsPdf } from './parcelLabel.js';
import { slotLabel } from './deliveryPreference.js';

export const MAX_LABELS = 100;
export const MAX_EXPORT = 2000;

function readIds(raw, max) {
    if (!Array.isArray(raw) || !raw.length) throw new ValidationError('Choose at least one order');
    const ids = [...new Set(raw.map((id) => String(id ?? '').trim()).filter(Boolean))];
    if (ids.length > max) throw new ValidationError(`Choose at most ${max} orders at once`);
    return ids;
}

const byIds = (ids) => {
    const mongoIds = ids.filter((id) => mongoose.isValidObjectId(id) && /^[0-9a-f]{24}$/i.test(id));
    return { $or: [{ _id: { $in: mongoIds } }, { order_id: { $in: ids } }] };
};

const mine = (sellerId) => (sellerId === null ? {} : { sellerId: new mongoose.Types.ObjectId(String(sellerId)) });
const visible = (sellerId) => (o) => sellerId === null || canExposeOrderToSeller(o) || o.payment?.status === 'refunded';

/** { pdf, printed, skipped: [{ orderNumber, reason }] } in the order the ids were given. */
export async function bulkLabelsPdf({ orderIds, layout = 'roll' } = {}, sellerId) {
    if (!['roll', 'a4'].includes(layout)) throw new ValidationError("layout must be 'roll' or 'a4'");
    const ids = readIds(orderIds, MAX_LABELS);
    const orders = (await Order.find({ ...byIds(ids), ...mine(sellerId) }).lean()).filter(visible(sellerId));
    if (!orders.length) throw new ValidationError('None of these orders were found');
    const at = (o) => { const i = ids.indexOf(String(o._id)); return i >= 0 ? i : ids.indexOf(o.order_id); };
    orders.sort((a, b) => at(a) - at(b));
    const sellers = new Map((await Seller.find({ _id: { $in: orders.map((o) => o.sellerId) } }).select(LABEL_SELLER_FIELDS).lean())
        .map((s) => [String(s._id), s]));
    const labels = [];
    const skipped = [];
    for (const o of orders) {
        const label = buildParcelLabel(o, sellers.get(String(o.sellerId)));
        if (label && canPrint(label)) labels.push(label);
        else skipped.push({ orderNumber: o.order_id || String(o._id), reason: label ? 'LABEL_TEXT_UNSUPPORTED' : 'NOT_BOOKED' });
    }
    if (!labels.length) {
        throw new ValidationError(
            skipped.every((s) => s.reason === 'NOT_BOOKED')
                ? 'No courier is booked for these orders yet; labels are made after that.'
                : 'None of these orders has a label that can be printed.',
            { code: 'NO_LABELS', skipped },
        );
    }
    return { pdf: await renderParcelLabelsPdf(labels, { layout }), printed: labels.length, skipped };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function exportFilter({ orderIds, from, to, status } = {}) {
    if (orderIds !== undefined) return byIds(readIds(orderIds, MAX_EXPORT));
    const range = {};
    for (const [value, key, time] of [[from, '$gte', '00:00:00.000'], [to, '$lte', '23:59:59.999']]) {
        if (!value) continue;
        const d = DAY.test(String(value)) ? new Date(`${value}T${time}+05:30`) : null;
        if (!d || Number.isNaN(d.getTime())) throw new ValidationError('Dates must be YYYY-MM-DD');
        range[key] = d;
    }
    if (!Object.keys(range).length) throw new ValidationError('Choose orders or a date range');
    const statuses = String(status || '').split(',').map((s) => s.trim()).filter(Boolean);
    return { createdAt: range, ...(statuses.length ? { orderStatus: { $in: statuses } } : {}) };
}

const ist = (d) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const PAY = { cash: 'Cash on Delivery', cod: 'Cash on Delivery', razorpay: 'Online', razorpay_qr: 'QR at delivery', wallet: 'Wallet' };
const words = (s) => String(s || '').replace(/_/g, ' ');
const COLUMNS = [
    ['Order ID', 22, (o) => o.order_id || String(o._id)],
    ['Placed on', 22, (o) => ist(o.createdAt)],
    ['Status', 18, (o) => words(o.orderStatus)],
    ['Service', 12, (o) => (o.fulfilmentMode === 'standard' ? 'Shop' : 'Quick')],
    ['Store', 22, (o) => o.sellerId?.sellerName || '', 'admin'],
    ['Customer', 22, (o) => o.customerName || o.deliveryAddress?.fullName || o.deliveryAddress?.name || o.userId?.name || ''],
    ['Phone', 15, (o) => o.customerPhone || o.deliveryAddress?.phone || o.userId?.phone || ''],
    ['Address', 45, (o) => [o.deliveryAddress?.street, o.deliveryAddress?.additionalDetails].filter(Boolean).join(', ')],
    ['City', 16, (o) => o.deliveryAddress?.city || ''],
    ['State', 16, (o) => o.deliveryAddress?.state || ''],
    ['Pincode', 10, (o) => o.deliveryAddress?.zipCode || ''],
    ['Items', 50, (o) => (o.items || []).map((i) => `${i.name}${i.variantName ? ` (${i.variantName})` : ''} x ${i.quantity || 1}`).join('\n')],
    ['Quantity', 10, (o) => (o.items || []).reduce((n, i) => n + (Number(i.quantity) || 1), 0)],
    ['Order total', 13, (o) => Number(o.pricing?.total) || 0],
    ['Payment', 18, (o) => PAY[o.payment?.method] || o.payment?.method || ''],
    ['Payment status', 16, (o) => words(o.payment?.status)],
    ['Preferred date', 15, (o) => o.deliveryPreference?.date || ''],
    ['Preferred time', 24, (o) => slotLabel(o.deliveryPreference?.slot)],
    ['Instructions', 30, (o) => [o.note, o.deliveryInstructions].filter(Boolean).join(' | ')],
    ['Courier', 18, (o) => o.shipment?.courierName || ''],
    ['AWB', 20, (o) => o.shipment?.awb || ''],
    ['Courier status', 18, (o) => words(o.shipment?.status)],
];

/** { file: Buffer, count, truncated } */
export async function exportOrdersExcel(body, sellerId) {
    const found = await Order.find({ $and: [exportFilter(body), mine(sellerId), { orderStatus: { $ne: 'pending_payment' } }] })
        .sort({ createdAt: -1 }).limit(MAX_EXPORT + 1)
        .populate('sellerId', 'sellerName').populate('userId', 'name phone').lean();
    const orders = found.slice(0, MAX_EXPORT).filter(visible(sellerId));
    if (!orders.length) throw new ValidationError('There are no orders to download');
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Orders', { views: [{ state: 'frozen', ySplit: 1 }] });
    const columns = COLUMNS.filter(([, , , who]) => who !== 'admin' || sellerId === null);
    sheet.columns = columns.map(([header, width]) => ({ header, width }));
    sheet.getRow(1).font = { bold: true };
    for (const o of orders) sheet.addRow(columns.map(([, , value]) => value(o))).alignment = { vertical: 'top', wrapText: true };
    return { file: Buffer.from(await book.xlsx.writeBuffer()), count: orders.length, truncated: found.length > MAX_EXPORT };
}
