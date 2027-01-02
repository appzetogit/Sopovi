/**
 * Draws an invoice from orderInvoice.service.buildInvoice() as an A4 PDF:
 * shipping label on the top half, "Fold here", tax invoice below. Built-in
 * Helvetica has no rupee sign, so amounts read "Rs." (as on courier labels).
 */
import PDFDocument from 'pdfkit';
import bwipjs from 'bwip-js';
import { drawParcelLabel, canPrint, LABEL_W, LABEL_H } from './parcelLabel.js';

const money = (n) => `Rs.${(Number(n) || 0).toFixed(2)}`;
const pct = (n) => `${Number(n) || 0}%`;
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');

const png = (bcid, text, opts = {}) => bwipjs.toBuffer({ bcid, text: String(text || ' '), scale: 3, includetext: false, ...opts });

/** One invoice. Returns a Buffer with the PDF. */
export const renderInvoicePdf = (inv) => renderInvoicesPdf([inv], { title: `Invoice ${inv.invoiceNumber}`, author: inv.seller.name });

/** Several invoices in one PDF, each starting on its own page. Returns a Buffer. */
export async function renderInvoicesPdf(invoices, { title = 'Invoices', author } = {}) {
    const doc = new PDFDocument({ size: 'A4', margin: 28, info: { Title: title, Author: author || 'Sopovi' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
    for (const [i, inv] of invoices.entries()) {
        if (i) doc.addPage();
        await drawInvoice(doc, inv);
    }
    doc.end();
    return done;
}

async function drawInvoice(doc, inv) {
    const [qr, barcode] = await Promise.all([
        png('qrcode', inv.label.qrValue, { scale: 4 }),
        png('code128', inv.label.barcodeValue, { height: 12 }),
    ]);

    const L = 28;
    const W = doc.page.width - 56;
    const box = (x, y, w, h) => doc.lineWidth(1).rect(x, y, w, h).stroke('#000');
    const text = (s, x, y, o = {}) => doc.font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.size || 9).fillColor(o.color || '#000').text(String(s ?? ''), x, y, { width: o.width, align: o.align || 'left', lineGap: 1 });

    /* ------------------------------- label -------------------------------- */
    const lab = inv.label;
    const top = L;
    let labelH = 196;
    if (inv.parcel && canPrint(inv.parcel)) {
        const w = 480;
        labelH = Math.ceil(w * LABEL_H / LABEL_W) + 4;
        await drawParcelLabel(doc, inv.parcel, L + (W - w) / 2, top, w);
    } else {
        const leftW = W * 0.5;
        // Customer address
        box(L, top, leftW, 110);
        text('Customer Address', L + 6, top + 5, { bold: true, size: 9 });
        text(lab.customer.name, L + 6, top + 18, { bold: true, size: 11, width: leftW - 12 });
        text([...lab.customer.addressLines, `${lab.customer.city}, ${lab.customer.state}, ${lab.customer.pincode}`].filter(Boolean).join('\n'), L + 6, top + 34, { size: 9, width: leftW - 12 });
        // Return address
        box(L, top + 110, leftW, 86);
        text('If undelivered, return to:', L + 6, top + 115, { bold: true });
        const back = [lab.returnTo.name, lab.returnTo.owner ? `Seller: ${lab.returnTo.owner}` : '', lab.returnTo.address, lab.returnTo.pincode ? `Pin code ${lab.returnTo.pincode}` : ''].filter(Boolean).join('\n');
        let size = 8.5;
        doc.font('Helvetica');
        while (size > 5 && doc.fontSize(size).heightOfString(back, { width: leftW - 12, lineGap: 1 }) > 66) size -= 0.25;
        text(back, L + 6, top + 128, { size, width: leftW - 12 });

        // Right: payment headline, carrier, codes
        const rx = L + leftW;
        const rw = W - leftW;
        doc.rect(rx, top, rw, 20).fill('#000');
        text(lab.headline, rx + 6, top + 5, { bold: true, size: 10, color: '#fff', width: rw - 12 });
        box(rx, top, rw, 196);
        text(lab.carrier, rx + 8, top + 30, { bold: true, size: 15, width: rw - 110 });
        if (lab.deliveryPartner?.name) text(`Rider: ${lab.deliveryPartner.name}`, rx + 8, top + 50, { size: 8.5, width: rw - 110 });
        text('Destination Code', rx + 8, top + 66, { size: 8 });
        text(lab.destinationCode || '-', rx + 8, top + 77, { bold: true, size: 10 });
        text('Return Code', rx + 8, top + 94, { size: 8 });
        text(lab.returnCode || '-', rx + 8, top + 105, { bold: true, size: 10 });
        doc.image(qr, rx + rw - 98, top + 26, { width: 90, height: 90 });
        text(lab.trackingNumber, rx + 6, top + 124, { bold: true, size: 13, width: rw - 12, align: 'center' });
        doc.image(barcode, rx + 18, top + 142, { width: rw - 36, height: 46 });
    }

    // Products
    const py = top + labelH;
    const rows = lab.products.slice(0, 6);
    const ph = 34 + rows.length * 13 + (lab.products.length > 6 ? 12 : 0);
    box(L, py, W, ph);
    text('Product Details', L + 6, py + 5, { bold: true });
    const pc = [L + 6, L + W * 0.42, L + W * 0.56, L + W * 0.64, L + W * 0.78];
    ['SKU / Item', 'Size', 'Qty', 'Color', 'Order No.'].forEach((h, i) => text(h, pc[i], py + 19, { bold: true, size: 8.5 }));
    rows.forEach((p, i) => {
        const y = py + 32 + i * 13;
        text(p.sku ? `${p.sku} (${p.name})` : p.name, pc[0], y, { size: 8.5, width: W * 0.36, height: 11, ellipsis: true });
        text(p.size || '-', pc[1], y, { size: 8.5 });
        text(p.quantity, pc[2], y, { size: 8.5 });
        text(p.color || '-', pc[3], y, { size: 8.5 });
        if (i === 0) text(inv.orderNumber, pc[4], y, { size: 8.5, width: W * 0.22 });
    });
    if (lab.products.length > 6) text(`+ ${lab.products.length - 6} more item(s), see invoice`, pc[0], py + 32 + rows.length * 13, { size: 8 });

    // Fold line
    const fy = py + ph + 12;
    doc.lineWidth(0.8).dash(4, { space: 3 }).moveTo(L, fy).lineTo(L + W, fy).stroke('#666').undash();
    doc.rect(L + W / 2 - 26, fy - 6, 52, 12).fill('#fff');
    text('Fold Here', L, fy - 4, { size: 7, color: '#666', width: W, align: 'center' });

    /* ------------------------------ invoice ------------------------------- */
    let y = fy + 12;
    box(L, y, W, 18);
    text('TAX INVOICE', L, y + 5, { bold: true, size: 10, width: W, align: 'center' });
    text(inv.copy, L, y + 5, { size: 8, width: W - 6, align: 'right' });
    y += 18;

    const c3 = W / 3;
    const billTo = `${inv.billTo.name}\n${inv.billTo.address}\nPlace of Supply: ${inv.placeOfSupply || '-'}`;
    const shipTo = `${inv.shipTo.name}\n${inv.shipTo.address}`;
    const s = inv.seller;
    const soldBy = [s.owner ? `Seller: ${s.owner}` : '', [s.address, s.pincode].filter(Boolean).join(' - ')].filter(Boolean).join('\n');
    const tall = (str, size, bold) => (str ? doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).heightOfString(str, { width: c3 - 10, lineGap: 1 }) : 0);
    const nameH = tall(`Sold by: ${s.name}`, 8, true);
    const gstY = 4 + nameH + tall(soldBy, 7.5) + 2; // where the GSTIN goes, under the address
    const hh = Math.ceil(Math.max(gstY + 65, 20 + tall(billTo, 8), 20 + tall(shipTo, 8)));
    box(L, y, c3, hh); box(L + c3, y, c3, hh); box(L + 2 * c3, y, c3, hh);
    text('BILL TO', L + 5, y + 4, { bold: true });
    text(billTo, L + 5, y + 16, { size: 8, width: c3 - 10 });
    text('SHIP TO', L + c3 + 5, y + 4, { bold: true });
    text(shipTo, L + c3 + 5, y + 16, { size: 8, width: c3 - 10 });
    const sx = L + 2 * c3 + 5;
    text(`Sold by: ${s.name}`, sx, y + 4, { bold: true, size: 8, width: c3 - 10 });
    text(soldBy, sx, y + 4 + nameH, { size: 7.5, width: c3 - 10 });
    text(inv.seller.gstin ? `GSTIN - ${inv.seller.gstin}` : 'GSTIN - not registered', sx, y + gstY, { bold: true, size: 8, width: c3 - 10 });
    const half = (c3 - 10) / 2;
    text('Order No.', sx, y + gstY + 13, { size: 7.5 }); text(inv.orderNumber, sx, y + gstY + 22, { bold: true, size: 7.5, width: half });
    text('Invoice No.', sx + half, y + gstY + 13, { size: 7.5 }); text(inv.invoiceNumber, sx + half, y + gstY + 22, { bold: true, size: 7.5, width: half });
    text('Order Date', sx, y + gstY + 38, { size: 7.5 }); text(fmtDate(inv.orderDate), sx, y + gstY + 47, { bold: true, size: 7.5 });
    text('Invoice Date', sx + half, y + gstY + 38, { size: 7.5 }); text(fmtDate(inv.invoiceDate), sx + half, y + gstY + 47, { bold: true, size: 7.5 });
    y += hh;

    // Lines table
    const intra = inv.supplyType === 'intra_state';
    const cols = [
        ['Description', 0.27, 'left'], ['HSN', 0.08, 'left'], ['Qty', 0.05, 'center'], ['Gross Amount', 0.12, 'right'],
        ['Discount', 0.1, 'right'], ['Taxable Value', 0.12, 'right'], ['Taxes', 0.14, 'left'], ['Total', 0.12, 'right'],
    ];
    const xs = []; let acc = L;
    for (const [, f] of cols) { xs.push(acc); acc += W * f; }
    const cell = (i, s, yy, o = {}) => text(s, xs[i] + 4, yy, { size: 7.8, width: W * cols[i][1] - 8, align: cols[i][2], ...o });
    doc.rect(L, y, W, 16).fill('#f0f0f0');
    box(L, y, W, 16);
    cols.forEach(([h], i) => cell(i, h, y + 4, { bold: true }));
    y += 16;
    const taxText = (l) => (intra
        ? `CGST @${pct(l.cgstRate)} ${money(l.cgst)}\nSGST @${pct(l.sgstRate)} ${money(l.sgst)}`
        : `IGST @${pct(l.igstRate)}\n${money(l.igst)}`);
    for (const l of [...inv.lines, ...inv.charges]) {
        doc.font('Helvetica').fontSize(7.8);
        const h = Math.max(
            24,
            doc.heightOfString(l.description, { width: W * cols[0][1] - 8, lineGap: 1 }) + 8,
            doc.heightOfString(taxText(l), { width: W * cols[6][1] - 8, lineGap: 1 }) + 8,
        );
        if (y + h > doc.page.height - 90) { doc.addPage(); y = L; }
        cell(0, l.description, y + 4);
        cell(1, l.hsn || '-', y + 4);
        cell(2, l.quantity ?? 'NA', y + 4);
        cell(3, money(l.gross), y + 4);
        cell(4, money(l.discount), y + 4);
        cell(5, money(l.taxable), y + 4);
        cell(6, taxText(l), y + 4);
        cell(7, money(l.total), y + 4);
        doc.lineWidth(0.5).moveTo(L, y + h).lineTo(L + W, y + h).stroke('#bbb');
        y += h;
    }
    box(L, y, W, 18);
    cell(0, 'Total', y + 5, { bold: true });
    cell(6, money(inv.totals.tax), y + 5, { bold: true });
    cell(7, money(inv.totals.total), y + 5, { bold: true });
    y += 18;

    // Summary
    const sum = inv.summary;
    const extra = [];
    if (sum.platformFee) extra.push(`Platform fee (charged by Sopovi): ${money(sum.platformFee)}`);
    if (sum.OfferOnline) extra.push(`Online payment offer (paid by Sopovi): -${money(sum.OfferOnline)}`);
    if (sum.coinsDiscount) extra.push(`Paid with coins: -${money(sum.coinsDiscount)}`);
    extra.push(`Order total: ${money(sum.orderTotal)}`);
    extra.push(inv.label.paymentMode === 'COD' ? `Amount to collect on delivery: ${money(sum.amountToCollect)}` : 'Prepaid: nothing to collect');
    text(extra.join('   |   '), L + 4, y + 5, { size: 8, width: W - 8 });
    y += 20;
    if (inv.note) { text(`Note: ${inv.note}`, L + 4, y, { size: 8, width: W - 8 }); y += 14; }
    box(L, y, W, 26);
    text(`${inv.footer} Other charges include delivery and packaging where applicable.`, L + 5, y + 5, { size: 7.5, width: W - 10 });
}
