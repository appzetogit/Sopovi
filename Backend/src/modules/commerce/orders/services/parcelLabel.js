/**
 * The Sopovi label for a courier parcel (Shop orders), in the store's brand
 * instead of the courier's plain one. The barcode and QR hold the courier's own
 * AWB, so any courier scanner reads them.
 *
 * buildParcelLabel() collects what is printed; drawParcelLabel() draws it at any
 * size (alone on a 6x4 inch page, or on top of the A4 tax invoice).
 */
import PDFDocument from 'pdfkit';
import bwipjs from 'bwip-js';
import { ValidationError } from '../../../../core/auth/errors.js';
import { phone10 } from '../../delivery/services/shipping/bookingInput.js';

/** 6 x 4 inch, the usual label roll, in points. All drawing below is in this size. */
export const LABEL_W = 432;
export const LABEL_H = 288;

const PURPLE = '#3a1690';
const CARRIERS = { shiprocket: 'Shiprocket', shadowfax: 'Shadowfax' };

const clean = (s) => String(s ?? '').replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '').replace(/\s+/g, ' ').trim();
const join = (...parts) => parts.map(clean).filter(Boolean).join(', ');
const cityLine = (city, state, pin) => [join(city, state), clean(pin)].filter(Boolean).join(' - ');
const amount = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** What the label prints, or null while the order has no courier number. */
export function buildParcelLabel(order, seller) {
    const s = order?.shipment;
    if (!s?.awb) return null;
    const to = order.deliveryAddress || {};
    const loc = seller?.location || {};
    const pick = (key) => clean(seller?.[key] || loc[key]);
    const cash = ['cash', 'cod'].includes(clean(order.payment?.method).toLowerCase());
    const paid = clean(order.payment?.status).toLowerCase() === 'paid';
    const grams = Number(s.weightGrams) || 0;
    return {
        awb: clean(s.awb),
        orderNumber: clean(order.order_id || order.orderId) || String(order._id),
        deliveredBy: CARRIERS[s.provider] || clean(s.courierName) || 'Courier',
        courierName: clean(s.courierName),
        cod: cash && !paid,
        amount: cash && !paid ? Math.round((Number(order.payment?.amountDue ?? order.pricing?.total) || 0) * 100) / 100 : 0,
        weightKg: grams > 0 ? Math.round(grams) / 1000 : null,
        quantity: (order.items || []).reduce((n, i) => n + (Number(i.quantity) || 1), 0),
        from: {
            name: clean(seller?.sellerName),
            address: join(pick('addressLine1'), pick('addressLine2')) || clean(loc.formattedAddress || loc.address),
            city: cityLine(pick('city'), pick('state'), loc.pincode || seller?.pincode),
            phone: phone10(seller?.primaryContactNumber || seller?.ownerPhone),
        },
        to: {
            name: clean(order.customerName || to.fullName || to.name) || 'Customer',
            address: join(to.street, to.additionalDetails),
            city: cityLine(to.city, to.state, to.zipCode),
            phone: [order.customerPhone, to.phone].map(phone10).find((p) => /^[6-9]\d{9}$/.test(p)) || '',
        },
    };
}

/** The PDF font has Latin letters only; an address in Hindi would print as rubbish and lose the parcel. */
export const canPrint = (label) => !/[^\x20-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]/.test(
    [label.from, label.to].flatMap((a) => Object.values(a)).join(' '),
);

/** The label alone, one 6x4 inch page. Returns a Buffer. */
export async function renderParcelLabelPdf(label) {
    if (!canPrint(label)) {
        throw new ValidationError('This address has letters the Sopovi label cannot print. Please use the courier label.', { code: 'LABEL_TEXT_UNSUPPORTED' });
    }
    return renderParcelLabelsPdf([label]);
}

/** On A4: three labels a page, a little smaller, with a gap to cut along. */
const A4 = { size: [595.28, 841.89], perPage: 3, width: 405, x: 95, top: 10, step: 276 };

/** Printable labels in one PDF: a 6x4 inch page each ('roll'), or three on an A4 page ('a4'). */
export async function renderParcelLabelsPdf(labels, { layout = 'roll' } = {}) {
    const a4 = layout === 'a4';
    const title = labels.length === 1 ? `Label ${labels[0].orderNumber}` : `${labels.length} labels`;
    const doc = new PDFDocument({ size: a4 ? A4.size : [LABEL_W, LABEL_H], margin: 0, info: { Title: title, Author: 'Sopovi' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
    for (const [i, label] of labels.entries()) {
        const slot = a4 ? i % A4.perPage : 0;
        if (i && !slot) doc.addPage();
        if (a4) await drawParcelLabel(doc, label, A4.x, A4.top + slot * A4.step, A4.width);
        else await drawParcelLabel(doc, label, 0, 0, LABEL_W);
    }
    doc.end();
    return done;
}

/** Draws the label with its top left corner at (x, y), `width` points wide. */
export async function drawParcelLabel(doc, label, x, y, width) {
    const code = (bcid, opts) => bwipjs.toBuffer({ bcid, text: label.awb, includetext: false, ...opts });
    const [barcode, qr] = await Promise.all([
        code('code128', { scale: 4, height: 12 }),
        code('qrcode', { scale: 6 }),
    ]);

    const text = (s, tx, ty, o = {}) => doc.font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.size || 8).fillColor(o.color || '#000')
        .text(String(s ?? ''), tx, ty, { width: o.width, height: o.height, align: o.align || 'left', lineGap: o.gap ?? 1, ellipsis: Boolean(o.height), lineBreak: o.lineBreak ?? true });
    /** One line, made smaller until it fits. */
    const line = (s, tx, ty, w, o = {}) => {
        let size = o.size || 8;
        doc.font(o.bold ? 'Helvetica-Bold' : 'Helvetica');
        while (size > 5 && doc.fontSize(size).widthOfString(String(s)) > w - 1) size -= 0.25;
        text(s, tx, ty, { ...o, size, width: w, height: size * 1.3 });
    };
    /** Lines in a box, made smaller until all of it fits: an address is not cut off. */
    const block = (s, tx, ty, w, h, size) => {
        let fit = size;
        doc.font('Helvetica');
        while (fit > 5 && doc.fontSize(fit).heightOfString(s, { width: w, lineGap: 0.2 }) > h) fit -= 0.25;
        text(s, tx, ty, { size: fit, width: w, height: h + 1, gap: 0.2 });
    };
    const rule = (x1, y1, x2, y2) => doc.lineWidth(0.8).moveTo(x1, y1).lineTo(x2, y2).stroke('#000');

    doc.save();
    doc.translate(x, y).scale(width / LABEL_W);

    const L = 6; const R = LABEL_W - 6; const P = 14;
    const rows = [6, 56, 108, 172, 240, LABEL_H - 6];
    doc.lineWidth(1).roundedRect(L, rows[0], R - L, rows[5] - rows[0], 5).stroke('#000');
    for (const ry of rows.slice(1, 5)) rule(L, ry, R, ry);

    // Brand | Delivered by
    bag(doc, 16, 11, 38);
    text('Sopovi', 62, 13, { bold: true, size: 25, color: PURPLE, lineBreak: false });
    text('Shop Smart  \u2022  Save More', 63, 40, { bold: true, size: 7.5, color: PURPLE, lineBreak: false });
    rule(238, 13, 238, 49);
    text('Delivered by', 248, 15, { size: 8, lineBreak: false });
    line(label.deliveredBy, 248, 26, R - 258, { bold: true, size: 18 });

    // Barcode | numbers
    line(`Courier : ${label.courierName || label.deliveredBy}`, P, 61, 226, { bold: true, size: 8.5 });
    doc.image(barcode, P, 73, { width: 226, height: 31 });
    doc.roundedRect(252, 64, R - 260, 37, 4).fill(PURPLE);
    line(`AWB No. : ${label.awb}`, 259, 70, R - 274, { bold: true, size: 9.5, color: '#fff' });
    line(`Order No. : ${label.orderNumber}`, 259, 85, R - 274, { bold: true, size: 8.5, color: '#fff' });

    // From | QR | payment
    const party = (a, py, h, w, big) => {
        line(a.name, P, py, w, { bold: true, size: big ? 11 : 9 });
        const top = py + (big ? 14 : 12);
        block([a.address, a.city, a.phone ? `Mob: ${a.phone}` : ''].filter(Boolean).join('\n'), P, top, w, h - (big ? 14 : 12), big ? 9 : 7.5);
    };
    shop(doc, P, 112);
    text('From (Seller Details)', P + 15, 113, { bold: true, size: 8, lineBreak: false });
    party(label.from, 125, 45, 206, false);
    rule(230, rows[2], 230, rows[3]);
    doc.image(qr, 236, 112, { width: 56, height: 56 });
    rule(298, rows[2], 298, rows[3]);
    doc.rect(302, 111, R - 306, 17).fill('#000');
    text(label.cod ? 'COD' : 'PREPAID', 302, 114, { bold: true, size: 13, color: '#fff', width: R - 306, align: 'center' });
    if (label.cod) price(doc, amount(label.amount), 302, 131, R - 306);
    else text('Do not collect cash', 302, 135, { bold: true, size: 8.5, width: R - 306, align: 'center' });
    rule(298, 150, R, 150);
    if (label.weightKg) text(`Weight : ${label.weightKg} kg`, 305, 152.5, { size: 7.5, lineBreak: false });
    text(`Qty : ${label.quantity}`, 305, label.weightKg ? 162 : 157, { size: 7.5, lineBreak: false });

    // To | thank you
    pin(doc, P, 176);
    text('To (Customer Address)', P + 15, 177, { bold: true, size: 8, lineBreak: false });
    party(label.to, 188, 50, 278, true);
    doc.lineWidth(0.8).roundedRect(302, 177, R - 308, 58, 4).stroke('#000');
    text('Thank you\nfor shopping with', 302, 181, { size: 6.5, width: R - 308, align: 'center', gap: 0 });
    bag(doc, 353.5, 196, 17);
    text('Sopovi', 302, 215, { bold: true, size: 14, color: PURPLE, width: R - 308, align: 'center' });

    // Return address | handling marks
    text('Return Address :', P, 245, { bold: true, size: 8, lineBreak: false });
    block([label.from.name, label.from.address, label.from.city].filter(Boolean).join(', '), P, 256, 244, 24, 7.5);
    rule(266, 245, 266, rows[5] - 5);
    [[glass, 'Handle\nwith Care'], [umbrella, 'Keep Dry'], [arrows, 'This Side\nUp']].forEach(([draw, words], i) => {
        const bx = 273 + i * 50.5;
        doc.lineWidth(0.6).roundedRect(bx, 244, 46, 35, 3).stroke('#000');
        draw(doc, bx + 23, 246.5);
        text(words, bx, 264, { bold: true, size: 5.5, width: 46, align: 'center', gap: 0 });
    });

    doc.restore();
    doc.fillColor('#000').strokeColor('#000');
}

// ---- small drawings: sharp at any size, and black prints well on label rolls ----

/** The Sopovi shopping bag, `s` points wide. */
function bag(doc, x, y, s) {
    doc.save().translate(x, y).scale(s / 40);
    doc.lineWidth(2.6).path('M13 13 V8 A7 7 0 0 1 27 8 V13').stroke(PURPLE);
    doc.path('M5 11 H35 L39 37 Q39.3 41 35 41 H5 Q0.7 41 1 37 Z').fill(PURPLE);
    doc.font('Helvetica-Bold').fontSize(27).fillColor('#fff').text('S', 0, 15, { width: 40, align: 'center', lineBreak: false });
    doc.restore();
}

/** The built-in font has no rupee sign, so it is drawn: "[sign] 799/-", centred. */
function price(doc, value, x, y, w) {
    const words = `${value}/-`;
    let size = 17;
    doc.font('Helvetica-Bold');
    while (size > 8 && doc.fontSize(size).widthOfString(words) + size * 0.75 > w - 4) size -= 0.5;
    const sign = size * 0.75;
    const left = x + (w - sign - doc.widthOfString(words)) / 2;
    const top = y + (17 - size) / 2;
    doc.save().translate(left, top + size * 0.02).scale(size / 18.5);
    doc.lineWidth(1.7).path('M0.5 1 H9.5 M0.5 4.6 H9.5 M0.5 1 H3.2 C8.6 1 8.6 8.2 3.2 8.2 H0.8 L7.6 13').stroke('#000');
    doc.restore();
    doc.fillColor('#000').fontSize(size).text(words, left + sign, top, { lineBreak: false });
}

function shop(doc, x, y) {
    doc.save().translate(x, y);
    doc.path('M1.5 0 H9.5 L11 4 H0 Z').fill('#000');
    doc.path('M1 5 H10 V10 H1 Z M5.8 6 V10 H8.5 V6 Z').fill('#000', 'even-odd');
    doc.restore();
}

function pin(doc, x, y) {
    doc.save().translate(x + 1, y);
    doc.path('M4.5 11 C2 7.5 0.5 6 0.5 4 A4 4 0 0 1 8.5 4 C8.5 6 7 7.5 4.5 11 Z M4.5 2.5 A1.5 1.5 0 1 0 4.5 5.5 A1.5 1.5 0 1 0 4.5 2.5 Z').fill('#000', 'even-odd');
    doc.restore();
}

function glass(doc, cx, y) {
    doc.save().translate(cx - 5, y);
    doc.path('M1 0 H9 C9.6 5 8 8 5.6 8.6 V13 H8 V14.5 H2 V13 H4.4 V8.6 C2 8 0.4 5 1 0 Z').fill('#000');
    doc.lineWidth(0.8).path('M5.5 0 L4 3 L6 4.5 L4.8 7').stroke('#fff');
    doc.restore();
}

function umbrella(doc, cx, y) {
    doc.save().translate(cx - 8, y);
    doc.path('M0 8 A8 7.5 0 0 1 16 8 Q13.3 6 10.7 8 Q8 6 5.3 8 Q2.7 6 0 8 Z').fill('#000');
    doc.lineWidth(1.1).path('M8 7 V12.5 A1.7 1.7 0 0 1 4.6 12.5').stroke('#000');
    doc.restore();
}

function arrows(doc, cx, y) {
    doc.save().translate(cx - 8, y);
    for (const ax of [0, 9]) doc.path(`M${ax + 3.5} 0 L${ax + 7} 5 H${ax + 4.6} V12 H${ax + 2.4} V5 H${ax} Z`).fill('#000');
    doc.rect(0, 13.2, 16, 1.3).fill('#000');
    doc.restore();
}
