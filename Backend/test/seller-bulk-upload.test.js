/**
 * Excel upload: the counts are what was really saved, a re-upload changes only
 * what the sheet says, and every catalogue column reaches the product.
 */
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';

const { startApp, stopApp } = await import('./helpers/app.js');

let db;
let upload;
let template;
let Product;
let sellerId;
let headers;

before(async () => {
    db = await startApp();
    ({ processBulkMenuUpload: upload, generateBulkMenuTemplate: template } =
        await import('../src/modules/commerce/seller/services/bulkUpload.service.js'));
    ({ Product } = await import('../src/modules/commerce/admin/models/product.model.js'));
    headers = (await template()).getWorksheet(1).getRow(1).values.slice(1);
});
after(stopApp);

async function newStore() {
    sellerId = new mongoose.Types.ObjectId();
    await db.collection('sellers').insertOne({
        _id: sellerId, sellerName: 'Bulk', status: 'approved',
        channels: { quick: { status: 'approved' }, shop: { status: 'approved' } },
    });
}

/** A filled template: each row is { header: value }. */
async function sheet(rows, { cols = headers, format } = {}) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Menu Template');
    ws.addRow(cols);
    for (const r of rows) {
        for (const k of Object.keys(r)) assert.ok(cols.includes(k), `template has ${k}`);
        const row = ws.addRow(cols.map((h) => r[h] ?? null));
        for (const [h, f] of Object.entries(format || {})) row.getCell(cols.indexOf(h) + 1).numFmt = f;
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
}
const send = async (rows, opts) => upload(sellerId, await sheet(rows, opts));
const find = (name) => db.collection('products').findOne({ sellerId, name });
const row = (name, extra = {}) => ({ 'Category*': 'Tops', 'Item Name*': name, 'Base Price*': 500, ...extra });

/** An approved product with counted, photographed variants. */
async function kurti(sizes = ['S', 'M', 'L', 'XL']) {
    await newStore();
    const categoryId = new mongoose.Types.ObjectId();
    await db.collection('categories').insertOne({ _id: categoryId, name: 'Tops', sellerId, approvalStatus: 'approved', isActive: true });
    await Product.create({
        sellerId, categoryId, categoryName: 'Tops', name: 'Kurti', description: 'Soft cotton', price: 500, brand: 'Loom',
        image: 'https://sopovi.com/uploads/k.jpg', images: ['https://sopovi.com/uploads/k.jpg', 'https://sopovi.com/uploads/k2.jpg'],
        approvalStatus: 'approved', preparationTime: '5-10 mins', stock: { quick: 9, shop: 9 },
        variants: sizes.map((s, i) => ({
            name: s, price: 500 + i * 10, mrp: 900, sku: `K-${s}`, attributes: [{ name: 'Size', value: s }],
            stock: { quick: 5, shop: 7 }, images: [`https://sopovi.com/uploads/${s}.jpg`],
        })),
    });
    return find('Kurti');
}
const plain = (v) => JSON.parse(JSON.stringify(v));

test('a row that cannot be saved counts as failed, the rest still save', async () => {
    await newStore();
    const real = Product.create.bind(Product);
    const m = mock.method(Product, 'create', (doc) => (doc.name === 'B' ? Promise.reject(new Error('db down')) : real(doc)));
    const res = await send([row('A'), row('B'), row('C')]);
    m.mock.restore();
    assert.equal(res.success, 2);
    assert.equal(res.failed, 1);
    assert.equal(res.details[0].item, 'B');
    assert.match(res.details[0].error, /could not be saved/i);
    assert.equal(await db.collection('products').countDocuments({ sellerId }), 2);
});

test('rows past the limit are reported, not dropped quietly', async () => {
    await newStore();
    const res = await send(Array.from({ length: 503 }, (_, i) => row(`P${i}`)));
    assert.deepEqual([res.success, res.failed], [500, 3]);
    assert.match(JSON.stringify(res.details), /Only 500 items/);
});

test('re-upload changes the price of named variants and nothing else', async () => {
    const before = await kurti();
    const res = await send([row('Kurti', { 'Base Price*': null, 'Variant 1 Name': 's', 'Variant 1 Price': 450, 'Variant 2 Name': 'M', 'Variant 2 Price': 510 })]);
    assert.equal(res.success, 1, JSON.stringify(res));
    const now = await find('Kurti');
    assert.equal(now.variants.length, 4);
    const expected = plain(before.variants);
    expected[0].price = 450;
    expected[0].name = 's';
    assert.deepEqual(plain(now.variants), expected);
    assert.equal(now.price, 450);
    for (const k of ['description', 'image', 'images', 'brand', 'preparationTime', 'stock']) assert.deepEqual(plain(now[k]), plain(before[k]), k);
    assert.equal(now.approvalStatus, 'pending', 'a new price goes for approval, as in the app');
});

test('the same details, or only stock and codes, keep the approval', async () => {
    const before = await kurti();
    const same = { 'Base Price*': null, 'Variant 1 Name': 'S', 'Variant 1 Price': 500 };
    assert.equal((await send([row('Kurti', same)])).success, 1);
    assert.equal((await find('Kurti')).approvalStatus, 'approved');
    const res = await send([row('Kurti', { ...same, 'Quick stock': 3, Brand: 'New', 'GST %': 12, SKU: 'KU', 'Variant 1 SKU': 'K-S2' })]);
    assert.equal(res.success, 1, JSON.stringify(res));
    const now = await find('Kurti');
    assert.equal(now.approvalStatus, 'approved');
    assert.deepEqual([now.stock.quick, now.stock.shop, now.brand, now.gstRate, now.sku, now.variants[0].sku], [3, 9, 'New', 12, 'KU', 'K-S2']);
    assert.deepEqual(plain(now.variants[0].stock), plain(before.variants[0].stock));
});

test('variants are matched by size or SKU, and new ones are added', async () => {
    const before = await kurti(['S', 'M']);
    const res = await send([row('Kurti', {
        'Base Price*': null,
        'Variant 1 Size': 'm', 'Variant 1 Price': 520,
        'Variant 2 SKU': 'K-S', 'Variant 2 Price': 505,
        'Variant 3 Name': 'XXL', 'Variant 3 Size': 'XXL', 'Variant 3 Price': 600, 'Variant 3 MRP': 950,
    })]);
    assert.equal(res.success, 1, JSON.stringify(res));
    const { variants } = await find('Kurti');
    assert.deepEqual(variants.map((v) => [v.name, v.price]), [['S', 505], ['M', 520], ['XXL', 600]]);
    assert.deepEqual(variants.slice(0, 2).map((v) => String(v._id)), before.variants.map((v) => String(v._id)));
    assert.equal(variants[2].stock.quick, null);
    assert.equal(variants[2].mrp, 950);
});

test('an order taking stock during the upload is not undone', async () => {
    await kurti();
    const real = Product.findOne.bind(Product);
    let first = true;
    const m = mock.method(Product, 'findOne', (...args) => {
        const q = real(...args);
        const lean = q.lean.bind(q);
        q.lean = () => ({ then: (res, rej) => lean().then(async (doc) => {
            if (first && doc) {
                first = false;
                await new Promise((r) => setTimeout(r, 5));
                await Product.updateOne({ _id: doc._id, 'variants.name': 'S' }, { $inc: { 'variants.$.stock.quick': -2 } });
            }
            return doc;
        }).then(res, rej) });
        return q;
    });
    const res = await send([row('Kurti', { 'Base Price*': null, 'Variant 1 Name': 'S', 'Variant 1 Price': 490 })]);
    m.mock.restore();
    assert.equal(res.success, 1, JSON.stringify(res));
    const { variants } = await find('Kurti');
    assert.equal(first, false);
    assert.deepEqual([variants[0].price, variants[0].stock.quick], [490, 3]);
});

test('brand, MRP, GST, SKU, size, colour and 10 variants are read', async () => {
    await newStore();
    const variants = {};
    for (let i = 1; i <= 10; i += 1) {
        Object.assign(variants, { [`Variant ${i} Size`]: `S${i}`, [`Variant ${i} Colour`]: 'Red', [`Variant ${i} Price`]: 100 + i, [`Variant ${i} MRP`]: 200, [`Variant ${i} SKU`]: `T${i}` });
    }
    const res = await send([row('Tee', { Brand: 'Loom', MRP: 999, 'GST %': 5, SKU: 'TEE', ...variants })]);
    assert.equal(res.success, 1, JSON.stringify(res));
    const p = await find('Tee');
    assert.deepEqual([p.brand, p.mrp, p.gstRate, p.sku, p.price, p.variants.length], ['Loom', 999, 5, 'TEE', 101, 10]);
    assert.equal(p.variants[9].name, 'S10 / Red');
    assert.deepEqual(plain(p.variants[9].attributes), [{ name: 'Size', value: 'S10' }, { name: 'Color', value: 'Red' }]);
    assert.equal(p.isAvailable, true);
    assert.equal(p.approvalStatus, 'pending');
});

test('GST typed as 5% in Excel is 5, not 0.05', async () => {
    await newStore();
    assert.equal((await send([row('Soap', { 'GST %': 0.05 })], { format: { 'GST %': '0%' } })).success, 1);
    assert.equal((await find('Soap')).gstRate, 5);
});

test('mistakes are named instead of saved', async () => {
    await kurti();
    const res = await send([
        row('Above', { MRP: 400 }),
        row('NoPrice', { 'Base Price*': null }),
        row('Words', { 'Base Price*': 'abc' }),
        row('Gst', { 'GST %': 150 }),
        row('VarNoPrice', { 'Variant 1 Name': 'S' }),
        row('VarTwice', { 'Variant 1 Name': 'S', 'Variant 1 Price': 5, 'Variant 2 Name': 's', 'Variant 2 Price': 6 }),
        row('Dup'), row('Dup'),
        row('Kurti', { 'Base Price*': 300 }),
    ]);
    const errors = Object.fromEntries(res.details.map((d) => [d.item, d.error]));
    assert.match(errors.Above, /MRP of 400/);
    assert.match(errors.NoPrice, /more than 0/);
    assert.match(errors.Words, /must be a number/);
    assert.match(errors.Gst, /0 to 100/);
    assert.match(errors.VarNoPrice, /needs a price/);
    assert.match(errors.VarTwice, /Two variants/);
    assert.match(errors.Dup, /Same item name as row/);
    assert.match(errors.Kurti, /has variants/);
    assert.deepEqual([res.success, res.failed], [1, 8]);
});

test('the old template still works', async () => {
    await newStore();
    const cols = ['Category*', 'Item Name*', 'Description', 'Base Price*', 'Veg/Non-Veg (optional)', 'Recommended (Yes/No)', 'Preparation Time*', 'Image URL',
        'Variant 1 Name', 'Variant 1 Price', 'Variant 2 Name', 'Variant 2 Price', 'Variant 3 Name', 'Variant 3 Price', 'Sell in Quick (Yes/No)', 'Sell in Shop (Yes/No)', 'Quick stock', 'Shop stock'];
    const res = await send([row('Cake', { 'Variant 1 Name': 'Half', 'Variant 1 Price': 200, 'Variant 2 Name': 'Full', 'Variant 2 Price': 380, 'Quick stock': 4 })], { cols });
    assert.equal(res.success, 1, JSON.stringify(res));
    const p = await find('Cake');
    assert.deepEqual([p.price, p.variants.length, p.stock.quick], [200, 2, 4]);
});
