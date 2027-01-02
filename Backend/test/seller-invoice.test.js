import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call, callText } from './helpers/app.js';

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
    ids.admin = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('admins').insertOne({
        _id: ids.admin, name: 'Owner', email: 'owner-invoice@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true, isDeleted: false,
    });
    tokens.admin = tokenFor('ADMIN', ids.admin, { adminType: 'super_admin', sessionEpoch: 0 });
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

test('admin sees the seller invoice on any order, gets the PDF, and can generate it', async () => {
    const o = await order();
    const none = await call('GET', `/admin/orders/${o._id}/invoice`, as('admin'));
    assert.equal(none.status, 404);
    assert.equal(none.body.data.code, 'INVOICE_NOT_GENERATED');
    assert.equal(none.body.data.canGenerate, true);

    const made = await call('POST', `/admin/orders/${o._id}/invoice`, as('admin'));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const number = made.body.data.invoice.invoiceNumber;
    assert.match(number, /^INV2627-\d{5}$/);
    const saved = (await db.collection('orders').findOne({ _id: o._id })).invoice;
    assert.equal(saved.generatedByRole, 'admin');
    assert.equal(String(saved.generatedBy), String(ids.admin));

    // The seller sees the same number; generating again keeps it.
    assert.equal((await call('GET', `/seller/orders/${o._id}/invoice`, as())).body.data.invoice.invoiceNumber, number);
    const again = await call('POST', `/admin/orders/${o._id}/invoice`, as('admin'));
    assert.equal(again.status, 200);
    assert.equal(again.body.data.invoice.invoiceNumber, number);

    const pdf = await callText('GET', `/admin/orders/${o._id}/invoice/pdf?download=1`, as('admin'));
    assert.equal(pdf.status, 200);
    assert.ok(pdf.text.startsWith('%PDF-'));
    assert.equal((await db.collection('orders').findOne({ _id: o._id })).invoice.downloads, 0, 'admin views are not seller downloads');

    const pending = await order({ orderStatus: 'created' });
    const early = await call('GET', `/admin/orders/${pending._id}/invoice`, as('admin'));
    assert.equal(early.body.data.canGenerate, false);
    assert.equal((await call('POST', `/admin/orders/${pending._id}/invoice`, as('admin'))).body.data.code, 'ORDER_NOT_ACCEPTED');
    assert.equal((await call('GET', `/admin/orders/${o._id}/invoice`, as('seller'))).status, 403);
});

test('concurrent invoice generation allocates one number without sequence gaps', async () => {
    const first = await order();
    const res1 = await call('POST', `/seller/orders/${first._id}/invoice`, as());
    assert.equal(res1.status, 201);
    const seq1 = Number(res1.body.data.invoice.invoiceNumber.slice(-5));

    const raced = await order({ invoice: null });
    const [rSeller, rAdmin] = await Promise.all([
        call('POST', `/seller/orders/${raced._id}/invoice`, as()),
        call('POST', `/admin/orders/${raced._id}/invoice`, as('admin')),
    ]);
    assert.deepEqual([rSeller.status, rAdmin.status].sort(), [200, 201]);
    const racedNum = rSeller.body.data.invoice.invoiceNumber;
    assert.equal(rAdmin.body.data.invoice.invoiceNumber, racedNum);
    assert.equal(Number(racedNum.slice(-5)), seq1 + 1);

    const third = await order();
    const res3 = await call('POST', `/admin/orders/${third._id}/invoice`, as('admin'));
    assert.equal(res3.status, 201);
    assert.equal(Number(res3.body.data.invoice.invoiceNumber.slice(-5)), seq1 + 2, 'counter stayed contiguous');
});

test('sub-admin invoice access matches order_management view vs edit permissions', async () => {
    const { AdminRole } = await import('../src/core/admin/adminRole.model.js');
    const makeRoleAdmin = async (slug, permissions) => {
        const role = await AdminRole.create({
            slug,
            name: slug,
            level: 50,
            permissions,
            isBuiltIn: false,
        });
        const adminId = new mongoose.Types.ObjectId();
        await db.collection('admins').insertOne({
            _id: adminId,
            name: slug,
            email: `${slug}@example.com`,
            role: 'ADMIN',
            adminType: 'sub_admin',
            roleId: role._id,
            isActive: true,
            isDeleted: false,
        });
        return tokenFor('ADMIN', adminId, { adminType: 'sub_admin', sessionEpoch: 0 });
    };

    const viewTok = await makeRoleAdmin(`inv-view-${Date.now()}`, { order_management: ['view'] });
    const editTok = await makeRoleAdmin(`inv-edit-${Date.now()}`, { order_management: ['view', 'edit'] });
    const noneTok = await makeRoleAdmin(`inv-none-${Date.now()}`, { product_management: ['view'] });

    const o = await order();
    assert.equal((await call('GET', `/admin/orders/${o._id}/invoice`, { as: noneTok })).status, 403);
    assert.equal((await call('GET', `/admin/orders/${o._id}/invoice/pdf`, { as: noneTok })).status, 403);
    assert.equal((await call('POST', `/admin/orders/${o._id}/invoice`, { as: noneTok })).status, 403);

    // View-only can inspect state (404 INVOICE_NOT_GENERATED) but cannot generate (403).
    assert.equal((await call('GET', `/admin/orders/${o._id}/invoice`, { as: viewTok })).status, 404);
    assert.equal((await call('POST', `/admin/orders/${o._id}/invoice`, { as: viewTok })).status, 403);

    // Edit permission can generate, and view-only can read the generated invoice & PDF.
    const made = await call('POST', `/admin/orders/${o._id}/invoice`, { as: editTok });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await call('GET', `/admin/orders/${o._id}/invoice`, { as: viewTok })).status, 200);
    assert.equal((await callText('GET', `/admin/orders/${o._id}/invoice/pdf`, { as: viewTok })).status, 200);
});

test('admin takes a whole day of invoices in one PDF, making the missing ones', async () => {
    // Orders placed on 21 Nov 2026 IST; the day starts at 18:30 UTC on the 20th.
    const at = (iso, extra = {}) => order({ createdAt: new Date(iso), ...extra });
    const first = await at('2026-11-20T18:30:00Z');
    const last = await at('2026-11-21T18:29:59Z', { orderStatus: 'delivered', fulfilmentMode: 'standard' });
    await at('2026-11-20T18:29:59Z'); // 20 Nov, 23:59:59 IST
    await at('2026-11-21T18:30:00Z'); // 22 Nov, 00:00 IST
    await at('2026-11-21T06:00:00Z', { orderStatus: 'created' });
    await at('2026-11-21T06:00:00Z', { orderStatus: 'cancelled_by_user', invoice: { number: 'INV2627-90001', date: new Date() } });
    const day = (q = '') => call('GET', `/admin/orders/invoices/day?date=2026-11-21${q}`, as('admin'));
    const counts = async (q) => { const d = (await day(q)).body.data; return [d.orders, d.ready, d.missing, d.notEligible]; };

    assert.deepEqual(await counts(), [4, 0, 2, 2]);
    assert.deepEqual(await counts('&fulfilmentMode=standard'), [1, 0, 1, 0]);
    assert.equal((await call('GET', '/admin/orders/invoices/day/pdf?date=2026-11-21', as('admin'))).status, 404, 'nothing made yet');

    const made = await call('POST', '/admin/orders/invoices/day/generate', { ...as('admin'), body: { date: '2026-11-21' } });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.deepEqual([made.body.data.generated, made.body.data.remaining, made.body.data.failed.length], [2, 0, 0]);
    assert.deepEqual(await counts(), [4, 2, 0, 2]);
    const number = async (o) => (await db.collection('orders').findOne({ _id: o._id })).invoice.number;
    assert.ok((await number(first)) < (await number(last)), 'numbers follow the order of the orders');

    // Doing it again makes nothing new.
    const before = await number(first);
    assert.equal((await call('POST', '/admin/orders/invoices/day/generate', { ...as('admin'), body: { date: '2026-11-21' } })).body.data.generated, 0);
    assert.equal(await number(first), before);

    const pages = (pdf) => (pdf.match(/\/Type \/Page\b(?!s)/g) || []).length;
    const pdf = await callText('GET', '/admin/orders/invoices/day/pdf?date=2026-11-21', as('admin'));
    assert.equal(pdf.status, 200);
    assert.ok(pdf.text.startsWith('%PDF-'));
    assert.equal(pages(pdf.text), 2, 'one page per order, the cancelled one left out');
    assert.equal(pages((await callText('GET', '/admin/orders/invoices/day/pdf?date=2026-11-21&fulfilmentMode=quick', as('admin'))).text), 1);

    for (const bad of ['', '2026-02-31', '21-12-2026']) {
        assert.equal((await call('GET', `/admin/orders/invoices/day?date=${bad}`, as('admin'))).status, 400, bad);
    }
    assert.equal((await call('GET', '/admin/orders/invoices/day?date=2026-11-21', as('seller'))).status, 403);
});

test('a booked courier parcel gets the Sopovi label, alone and on top of the invoice', async () => {
    const shipment = { provider: 'shiprocket', awb: '26874512369012', courierName: 'Delhivery Surface', weightGrams: 500 };
    const o = await order({ fulfilmentMode: 'standard', shipment });
    const url = (id, who = 'seller') => `/${who}/orders/${id}/shipment/label/pdf`;
    const pages = (pdf) => (pdf.match(/\/Type \/Page\b(?!s)/g) || []).length;

    // No invoice is needed for the label.
    const pdf = await callText('GET', url(o._id), as());
    assert.equal(pdf.status, 200, pdf.text.slice(0, 200));
    assert.ok(pdf.text.startsWith('%PDF-'));
    assert.match(pdf.text, /MediaBox \[0 0 432 288\]/);
    assert.equal(pages(pdf.text), 1);
    assert.equal((await callText('GET', url(o._id, 'admin'), as('admin'))).status, 200);
    assert.equal((await call('GET', url(o._id), as('other'))).status, 403);
    assert.equal((await call('GET', url(o._id))).status, 401);

    const { parcel } = (await call('POST', `/seller/orders/${o._id}/invoice`, as())).body.data.invoice;
    assert.deepEqual([parcel.awb, parcel.deliveredBy, parcel.cod, parcel.amount, parcel.weightKg, parcel.quantity],
        ['26874512369012', 'Shiprocket', true, 917.4, 0.5, 3]);
    assert.equal(parcel.to.phone, '9000000099');
    assert.equal(parcel.to.city, 'Diyun, Arunachal Pradesh - 792123');
    assert.equal(parcel.from.city, 'Surat, Gujarat - 395006');
    assert.equal(pages((await callText('GET', `/seller/orders/${o._id}/invoice/pdf`, as())).text), 1, 'label and invoice fit one A4');

    // Paid online: the courier must not ask for money.
    const paid = await order({ fulfilmentMode: 'standard', shipment, payment: { method: 'razorpay', status: 'paid' } });
    const p = (await call('POST', `/seller/orders/${paid._id}/invoice`, as())).body.data.invoice.parcel;
    assert.deepEqual([p.cod, p.amount], [false, 0]);

    // Not booked, or booked and cancelled: no label.
    for (const s of [null, { ...shipment, awb: null, cancelledAwb: '26874512369012', status: 'cancelled' }]) {
        const none = await order({ fulfilmentMode: 'standard', shipment: s });
        const res = await call('GET', url(none._id), as());
        assert.equal(res.status, 400);
        assert.equal(res.body.data.code, 'NOT_BOOKED');
    }
    // Letters the PDF font does not have must not print as rubbish.
    const hindi = await order({ fulfilmentMode: 'standard', shipment, deliveryAddress: { name: 'Ravi', street: 'गांधी नगर', city: 'Indore', state: 'Madhya Pradesh', zipCode: '452001', phone: '9000000099' } });
    assert.equal((await call('GET', url(hindi._id), as())).body.data.code, 'LABEL_TEXT_UNSUPPORTED');
});

test('label and invoice name the store, the seller and the full address, also after the store is deleted', async () => {
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const store = await Seller.create({
        channels: { quick: { status: 'approved' } }, sellerName: 'Test Garments', ownerName: 'Ramesh', ownerPhone: '9111111139', status: 'approved',
        gstNumber: '23fdgps3370p1zw',
        location: {
            type: 'Point', coordinates: [75.88, 22.72], latitude: 22.72, longitude: 75.88,
            addressLine1: '21, Lake Road, Indore, Madhya Pradesh, 452001', addressLine2: 'Shop 4', area: 'Indore', landmark: 'Near Hotel', city: 'Indore', state: 'Madhya Pradesh', pincode: '452001',
        },
    });
    const shipment = { provider: 'shiprocket', awb: '26874512369013', courierName: 'Delhivery Air', weightGrams: 250 };
    const o = await order({ sellerId: store._id, fulfilmentMode: 'standard', shipment });
    await call('POST', `/admin/orders/${o._id}/invoice`, as('admin'));
    await Seller.updateOne({ _id: store._id }, { $set: { isDeleted: true } });
    assert.equal(await Seller.findById(store._id), null, 'hidden everywhere else');

    const res = await call('GET', `/admin/orders/${o._id}/invoice`, as('admin'));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { parcel, seller, label } = res.body.data.invoice || res.body.data;
    assert.deepEqual(parcel.from, { name: 'Test Garments', owner: 'Ramesh', address: '21, Lake Road, Shop 4, Near Hotel', city: 'Indore, Madhya Pradesh - 452001' });
    assert.equal(seller.name, 'Test Garments');
    assert.equal(seller.owner, 'Ramesh');
    assert.equal(seller.address, '21, Lake Road, Shop 4, Near Hotel, Indore, Madhya Pradesh');
    assert.equal(seller.gstin, '23FDGPS3370P1ZW');
    assert.equal(label.returnTo.name, 'Test Garments');
    assert.equal(label.returnTo.owner, 'Ramesh');

    const { bulkLabelsPdf } = await import('../src/modules/commerce/orders/services/orderBulk.service.js');
    const { buildParcelLabel } = await import('../src/modules/commerce/orders/services/parcelLabel.js');
    assert.equal((await bulkLabelsPdf({ orderIds: [String(o._id)] }, null)).printed, 1);
    // A Hindi landmark is left out instead of stopping the label.
    const hindi = buildParcelLabel({ _id: o._id, shipment, items: [] }, { sellerName: 'A', ownerName: 'अजय', location: { addressLine1: '1 MG Road', landmark: 'स्कूल', city: 'Mau' } });
    assert.deepEqual(hindi.from, { name: 'A', owner: '', address: '1 MG Road', city: 'Mau' });
});
