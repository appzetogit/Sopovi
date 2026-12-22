/**
 * The final price on product cards is what one unit costs at checkout: price +
 * GST + platform fee. Every storefront endpoint sends the same one, `price`
 * stays the seller's, and the cart's bill is unchanged.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call, ok } from './helpers/app.js';

const AT = { lat: 12.9716, lng: 77.5946 };
const ids = {};
let user;
let models;
let db;

before(async () => {
    db = await startApp();
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const { Product } = await import('../src/modules/commerce/admin/models/product.model.js');
    const { FeeSettings } = await import('../src/modules/commerce/admin/models/feeSettings.model.js');
    const { User } = await import('../src/core/users/user.model.js');
    models = { Seller, Product, FeeSettings, User };
    await Promise.all([Product.init(), Seller.init()]);
    await FeeSettings.create({ deliveryFee: 0, platformFee: 120, quickDeliveryFee: 20, gstRate: 20, isActive: true });
    const seller = await Seller.create({
        channels: { quick: { status: 'approved' }, shop: { status: 'approved' } }, sellerName: 'Ak Gents', ownerName: 'A', ownerPhone: '9333300001',
        status: 'approved', isAcceptingOrders: true,
        location: { type: 'Point', coordinates: [AT.lng, AT.lat], latitude: AT.lat, longitude: AT.lng, city: 'Bengaluru', state: 'Karnataka' },
    });
    ids.seller = seller._id;
    const mk = (doc) => Product.create({ sellerId: seller._id, approvalStatus: 'approved', isAvailable: true, categoryName: 'Clothes', ...doc });
    ids.jeans = (await mk({ name: 'Jeans', price: 599, mrp: 9999 }))._id;
    ids.book = (await mk({ name: 'Book', price: 700, mrp: 800, gstRate: 0 }))._id;
    ids.kurta = (await mk({
        name: 'Kurta', price: 499.5, gstRate: 5,
        variants: [{ name: 'M', price: 499.5 }, { name: 'L', price: 650 }, { name: 'XL', price: 10, isActive: false }],
    }))._id;
    const u = await User.create({ name: 'Buyer', phone: '9333300002', isActive: true });
    user = { id: u._id, as: tokenFor('USER', u._id) };
});
after(stopApp);

const bill = async (items) => ok(await call('POST', '/orders/calculate', {
    as: user.as,
    body: { sellerId: String(ids.seller), items, fulfilmentMode: 'standard', deliveryAddress: { location: { coordinates: [AT.lng, AT.lat] } } },
}), 'calculate').pricing;
const one = (id, variantId, quantity = 1) => [{ itemId: String(id), name: 'x', price: 1, quantity, ...(variantId ? { variantId: String(variantId) } : {}) }];
const get = async (path) => ok(await call('GET', path, { as: user.as }), path);
const search = (q) => get(`/catalog/search/products?fulfilmentMode=standard&${q}`);

test('Rs 599 shows as 839 and the bill still breaks it down', async () => {
    const { product } = await get(`/catalog/products/${ids.jeans}`);
    assert.equal(product.price, 599, 'the seller price is untouched');
    assert.equal(product.finalPrice, 839);
    const b = await bill(one(ids.jeans));
    assert.deepEqual([b.subtotal, b.platformFee, b.tax, b.total], [599, 120, 120, 839]);
});

test('every storefront endpoint sends the price the cart will charge for one', async () => {
    const byName = (list) => new Map(list.map((p) => [p.name, p]));
    const menu = await get(`/catalog/stores/${ids.seller}/products?fulfilmentMode=standard`);
    await call('POST', `/user/favorites/products/${ids.kurta}`, { as: user.as });
    const lists = {
        products: (await get('/catalog/products?fulfilmentMode=standard')).products,
        search: (await search('limit=50')).products,
        menu: (menu.menu?.sections || menu.sections).flatMap((s) => s.items),
        detail: await Promise.all([ids.jeans, ids.book, ids.kurta].map(async (id) => (await get(`/catalog/products/${id}`)).product)),
    };
    const kurtaVariants = (await models.Product.findById(ids.kurta).lean()).variants;
    const expected = {
        Jeans: (await bill(one(ids.jeans))).total,
        Book: (await bill(one(ids.book))).total,
        Kurta: (await bill(one(ids.kurta, kurtaVariants[0]._id))).total,
        L: (await bill(one(ids.kurta, kurtaVariants[1]._id))).total,
    };
    assert.equal(expected.Book, 820, 'a 0% product pays only the fee');
    for (const [where, list] of Object.entries(lists)) {
        const m = byName(list);
        for (const name of ['Jeans', 'Book']) assert.equal(m.get(name).finalPrice, expected[name], `${where} ${name}`);
        const kurta = m.get('Kurta');
        assert.equal(kurta.variants.find((v) => v.name === 'M').finalPrice, expected.Kurta, `${where} M`);
        assert.equal(kurta.variants.find((v) => v.name === 'L').finalPrice, expected.L, `${where} L`);
    }
    const saved = (await get('/user/favorites')).products.find((p) => p.name === 'Kurta');
    assert.equal(saved.variants.find((v) => v.name === 'L').finalPrice, expected.L, 'wishlist');
    const similar = (await get(`/catalog/products/${ids.jeans}/recommendations?type=similar`)).products;
    for (const p of similar) if (expected[p.name] && p.name !== 'Kurta') assert.equal(p.finalPrice, expected[p.name], `similar ${p.name}`);
});

test('two of a product cost less than two final prices, never more', async () => {
    const b = await bill(one(ids.jeans, null, 2));
    assert.equal(b.total, 1558);
    assert.ok(b.total <= 2 * 839);
});

test('price filters, sorting and the price range follow the final price only when asked', async () => {
    const names = async (q) => (await search(q)).products.map((p) => p.name);
    // Finals: Kurta 644.5 (M), Book 820, Jeans 839. Own prices: Kurta 499.5, Jeans 599, Book 700.
    assert.deepEqual(await names('sort=price_asc'), ['Kurta', 'Jeans', 'Book']);
    assert.deepEqual(await names('sort=price_asc&finalPrices=1'), ['Kurta', 'Book', 'Jeans']);
    assert.deepEqual(await names('sort=price_asc&maxPrice=700'), ['Kurta', 'Jeans', 'Book']);
    assert.deepEqual(await names('sort=price_asc&maxPrice=700&finalPrices=1'), ['Kurta']);
    assert.deepEqual(await names('maxPrice=839&minPrice=839&finalPrices=1'), ['Jeans'], 'both ends count');
    assert.deepEqual(await names('maxPrice=150&finalPrices=1'), [], 'an inactive variant is not a match');
    const { facets } = await search('facets=1&finalPrices=1');
    const kurta = (await search('q=kurta')).products[0];
    assert.deepEqual([facets.priceRange.min, facets.priceRange.max], [Math.min(...kurta.variants.filter((v) => v.isActive).map((v) => v.finalPrice)), 839]);
    assert.ok((await names('minDiscount=10')).includes('Book'), 'Rs 700 is 12% off');
    assert.ok(!(await names('minDiscount=10&finalPrices=1')).includes('Book'), 'Rs 820 is not 10% off an MRP of 800');
});

test('a product with only an "other price" counts as on offer, in deals and suggestions', async () => {
    const watch = await models.Product.create({ sellerId: ids.seller, approvalStatus: 'approved', isAvailable: true, categoryName: 'Clothes', name: 'Watch', price: 599, otherPrice: 1000 });
    const names = async (q) => (await search(q)).products.map((p) => p.name);
    // 40% off the seller's price, 16% off what the customer pays (839).
    assert.ok((await names('minDiscount=40')).includes('Watch'));
    assert.ok((await names('minDiscount=16&finalPrices=1')).includes('Watch'));
    assert.ok(!(await names('minDiscount=17&finalPrices=1')).includes('Watch'));
    assert.ok(!(await names('minDiscount=1')).includes('Kurta'), 'no compare price, no deal');
    const similar = (await get(`/catalog/products/${ids.jeans}/recommendations?type=similar`)).products;
    const card = similar.find((p) => p.name === 'Watch');
    if (card) assert.equal(card.mrp, 1000);
    await models.Product.deleteOne({ _id: watch._id });
});

test('changing the platform fee or GST changes the shown price, not the seller price', async () => {
    await models.FeeSettings.updateOne({}, { $set: { platformFee: 10, gstRate: 5 } });
    const { product } = await get(`/catalog/products/${ids.jeans}`);
    assert.deepEqual([product.price, product.finalPrice], [599, 639]);
    assert.equal((await bill(one(ids.jeans))).total, 639);
});
