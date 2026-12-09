import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call } from './helpers/app.js';

// Seller tax invoice + shipping label: generated once the order is accepted,
// one number per seller per financial year that never changes, GST split by
// state, HSN codes editable until delivery, PDF printable.

let db;
const ids = {};
const tokens = {};
const base = process.env.__INV_BASE;

const order = async (extra = {}) => {
    const _id = new mongoose.Types.ObjectId();
    const productA = new mongoose.Types.ObjectId();
    const productB = new mongoose.Types.ObjectId();
    await db.collection('products').insertMany([
        { _id: productA, name: 'Zarna Kurti', sellerId: ids.seller, hsnCode: '6211' },
        { _id: productB, name: 'Dupatta', sellerId: ids.seller },
    ]);
    await db.collection('orders').insertOne({
        _id, order_id: `ORD-${String(_id).slice(-6)}`, userId: ids.user, sellerId: ids.seller,
        orderStatus: 'ready_for_pickup', fulfilmentMode: 'quick', createdAt: new Date('2026-12-08T10:00:00Z'),
        customerName: 'Punam Hajong', customerPhone: '9000000099',
        items: [
            { itemId: String(productA), variantId: 'v1', name: 'Zarna Kurti', variantName: 'S / Peach', sku: 'zarna_black', price: 480, quantity: 1, gstRate: 5,
                variantAttributes: [{ name: 'Size', value: 'S' }, { name: 'Color', value: 'Peach' }] },
            { itemId: String(productB), name: 'Dupatta', price: 200, quantity: 2, gstRate: null },
        ],
        deliveryAddress: { name: 'Punam Hajong', street: '29, Madhupur 2', city: 'Diyun', state: 'Arunachal Pradesh', zipCode: '792123', phone: '9000000099' },
        // 880 goods; 10% coupon (88) → 792 taxable; tax: kurti 432*5% = 21.6, dupatta 360*12% = 43.2 → 64.8 ≈ 65
        pricing: { subtotal: 880, discount: 88, tax: 65, deliveryFee: 30, deliveryFeeGst: 5.4, platformFee: 5, total: 917.4 },
        payment: { method: 'cash', status: 'cod_pending', amountDue: 917.4 },
        ...extra,
    });
    return { _id, productA, productB };
};

before(async () => {
    db = await startApp();
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const make = (name, phone, state) => Seller.create({
        channels: { quick: { status: 'approved' } }, sellerName: name, ownerName: 'Shiv', ownerPhone: phone, status: 'approved',
        gstNumber: '24fdgps3370p1zw',
        location: { type: 'Point', coordinates: [72.83, 21.17], latitude: 21.17, longitude: 72.83, addressLine1: 'Ambika Nagar', city: 'Surat', state, pincode: '395006' },
    });
    ids.seller = (await make('Shiv Shakti Creation', '9111111131', 'Gujarat'))._id;
    ids.other = (await make('Other Store', '9111111132', 'Gujarat'))._id;
    ids.user = new mongoose.Types.ObjectId();
    tokens.seller = tokenFor('SELLER', ids.seller);
    tokens.other = tokenFor('SELLER', ids.other);
});

after(() => stopApp());

const as = (who = 'seller') => ({ as: tokens[who] });

test('generates a numbered GST invoice with the label once the order is accepted', async () => {
    const o = await order();
    const none = await call('GET', `/seller/orders/${o._id}/invoice`, as());
    assert.equal(none.status, 404);
    assert.equal(none.body.data.code, 'INVOICE_NOT_GENERATED');

    const res = await call('POST', `/seller/orders/${o._id}/invoice`, as());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const inv = res.body.data.invoice;
    assert.match(inv.invoiceNumber, /^INV2627-\d{5}$/);
    assert.ok(inv.invoiceNumber.length <= 16);
    assert.equal(inv.supplyType, 'inter_state', 'Gujarat → Arunachal Pradesh');
    assert.equal(inv.seller.gstin, '24FDGPS3370P1ZW');

    const [kurti, dupatta] = inv.lines;
    assert.equal(kurti.size, 'S');
    assert.equal(kurti.color, 'Peach');
    assert.equal(kurti.hsn, '6211', 'from the product');
    assert.deepEqual([kurti.gross, kurti.discount, kurti.taxable, kurti.igstRate, kurti.igst, kurti.total], [480, 48, 432, 5, 21.6, 453.6]);
    assert.equal(dupatta.gstRate, 12, 'order-wide rate recovered from what was charged');
    assert.deepEqual([dupatta.taxable, dupatta.igst], [360, 43.2]);
    assert.equal(inv.charges[0].description, 'Delivery charges');
    assert.equal(inv.charges[0].gstRate, 18);
    assert.equal(inv.totals.total, r(453.6 + 403.2 + 35.4));
    assert.equal(inv.label.paymentMode, 'COD');
    assert.equal(inv.label.codAmount, 917.4);
    assert.equal(inv.label.destinationCode, '792123');
    assert.equal(inv.label.returnTo.pincode, '395006');
    assert.equal(inv.label.carrier, 'Sopovi Delivery');
    assert.equal(inv.label.customer.phone, undefined, 'phone not printed on the label');

    const again = await call('POST', `/seller/orders/${o._id}/invoice`, as());
    assert.equal(again.status, 200);
    assert.equal(again.body.data.invoice.invoiceNumber, inv.invoiceNumber, 'number never changes');

    const o2 = await order();
    const next = (await call('POST', `/seller/orders/${o2._id}/invoice`, as())).body.data.invoice;
    assert.equal(Number(next.invoiceNumber.slice(-5)), Number(inv.invoiceNumber.slice(-5)) + 1, 'sequence per seller');
});

const r = (n) => Math.round(n * 100) / 100;

test('same state is split into CGST and SGST', async () => {
    const o = await order({ deliveryAddress: { name: 'Ravi', street: 'Ring Road', city: 'Surat', state: 'gujarat', zipCode: '395002' } });
    const inv = (await call('POST', `/seller/orders/${o._id}/invoice`, as())).body.data.invoice;
    assert.equal(inv.supplyType, 'intra_state');
    const [kurti] = inv.lines;
    assert.deepEqual([kurti.cgstRate, kurti.cgst, kurti.sgstRate, kurti.sgst, kurti.igst], [2.5, 10.8, 2.5, 10.8, 0]);
});

test('HSN codes and the note can be updated until delivery and are remembered on the product', async () => {
    const o = await order();
    const created = (await call('POST', `/seller/orders/${o._id}/invoice`, as())).body.data.invoice;
    const dupKey = created.lines[1].key;

    const bad = await call('POST', `/seller/orders/${o._id}/invoice`, { ...as(), body: { hsn: { [dupKey]: '12ab' } } });
    assert.equal(bad.status, 400);
    assert.equal((await call('POST', `/seller/orders/${o._id}/invoice`, { ...as(), body: { hsn: { nope: '6211' } } })).status, 400);

    const upd = await call('POST', `/seller/orders/${o._id}/invoice`, { ...as(), body: { hsn: { [dupKey]: '6214' }, note: 'Fragile' } });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.equal(upd.body.data.invoice.lines[1].hsn, '6214');
    assert.equal(upd.body.data.invoice.note, 'Fragile');
    assert.equal(upd.body.data.invoice.invoiceNumber, created.invoiceNumber);
    assert.equal((await db.collection('products').findOne({ _id: o.productB })).hsnCode, '6214');

    await db.collection('orders').updateOne({ _id: o._id }, { $set: { orderStatus: 'delivered' } });
    const locked = await call('POST', `/seller/orders/${o._id}/invoice`, { ...as(), body: { note: 'late' } });
    assert.equal(locked.status, 400);
    assert.equal(locked.body.data.code, 'INVOICE_LOCKED');
    assert.equal((await call('POST', `/seller/orders/${o._id}/invoice`, as())).status, 200, 'reprint still works');
});

test('refused before acceptance, for a cancelled order, and for another seller', async () => {
    const pending = await order({ orderStatus: 'created' });
    const a = await call('POST', `/seller/orders/${pending._id}/invoice`, as());
    assert.equal(a.status, 400);
    assert.equal(a.body.data.code, 'ORDER_NOT_ACCEPTED');
    const cancelled = await order({ orderStatus: 'cancelled_by_user' });
    assert.equal((await call('POST', `/seller/orders/${cancelled._id}/invoice`, as())).body.data.code, 'ORDER_CANCELLED');
    const mine = await order();
    assert.equal((await call('POST', `/seller/orders/${mine._id}/invoice`, as('other'))).status, 403);
    assert.equal((await call('POST', `/seller/orders/${mine._id}/invoice`)).status, 401);
});

test('the PDF is a printable A4 with the invoice number', async () => {
    const o = await order({ payment: { method: 'razorpay', status: 'paid' } });
    const inv = (await call('POST', `/seller/orders/${o._id}/invoice`, as())).body.data.invoice;
    assert.equal(inv.label.paymentMode, 'PREPAID');
    assert.equal(inv.label.codAmount, 0);

    const { renderInvoicePdf } = await import('../src/modules/commerce/orders/services/orderInvoicePdf.js');
    const pdf = await renderInvoicePdf(inv);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.length > 5000);

    const { getSellerInvoice } = await import('../src/modules/commerce/orders/services/orderInvoice.service.js');
    await getSellerInvoice(String(o._id), String(ids.seller), { countDownload: true });
    assert.equal((await db.collection('orders').findOne({ _id: o._id })).invoice.downloads, 1);
});
