/**
 * OfferOnline: rupees off the bill when paying online, set by the admin and
 * paid for by Sopovi. Cash and wallet bills, item prices, GST, the platform
 * fee, commission and the seller's payout do not change.
 */
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startApp, stopApp, tokenFor, call, ok } from './helpers/app.js';

const rz = { configured: true, orders: new Map() };
const unused = async () => { throw new Error('not in tests'); };
mock.module(new URL('../src/modules/commerce/orders/helpers/razorpay.helper.js', import.meta.url).href, {
    namedExports: {
        isRazorpayConfigured: () => rz.configured,
        getRazorpayKeyId: () => 'rzp_test_key',
        getRazorpayInstance: () => null,
        createRazorpayOrder: async (amount, currency = 'INR') => {
            const order = { id: `order_offer_${rz.orders.size + 1}`, amount, currency, status: 'created' };
            rz.orders.set(order.id, order);
            return order;
        },
        fetchRazorpayOrder: async (id) => rz.orders.get(id),
        createPaymentLink: unused,
        fetchRazorpayPaymentLink: unused,
        fetchRazorpayPayment: unused,
        verifyPaymentSignature: () => true,
        verifyWebhookSignature: () => true,
        initiateRazorpayRefund: unused,
    },
});

const AT = { lat: 12.9716, lng: 77.5946 };
const POINT = { type: 'Point', coordinates: [AT.lng, AT.lat] };
const ADDRESS = { label: 'Home', name: 'Buyer', fullName: 'Buyer', street: '1 MG Road', city: 'Bengaluru', state: 'Karnataka', zipCode: '560001', phone: '9444400012', location: POINT };
const r2 = (n) => Math.round(n * 100) / 100;
let admin; let user; let userId; let M; let split; let returns; let txs; let invoice;
const stores = [];

before(async () => {
    const db = await startApp();
    const { Seller } = await import('../src/modules/commerce/seller/models/seller.model.js');
    const { Product } = await import('../src/modules/commerce/admin/models/product.model.js');
    const { Category } = await import('../src/modules/commerce/admin/models/category.model.js');
    const { FeeSettings } = await import('../src/modules/commerce/admin/models/feeSettings.model.js');
    const { Offer } = await import('../src/modules/commerce/admin/models/offer.model.js');
    const { User } = await import('../src/core/users/user.model.js');
    const { Order } = await import('../src/modules/commerce/orders/models/order.model.js');
    const { Checkout } = await import('../src/modules/commerce/orders/models/checkout.model.js');
    const { OrderTransaction } = await import('../src/modules/commerce/orders/models/orderTransaction.model.js');
    split = await import('../src/modules/commerce/orders/services/orderSplit.service.js');
    returns = await import('../src/modules/commerce/orders/services/returnRequest.service.js');
    txs = await import('../src/modules/commerce/orders/services/orderTransaction.service.js');
    invoice = await import('../src/modules/commerce/orders/services/orderInvoice.service.js');
    M = { Order, Checkout, OrderTransaction, FeeSettings, Product };
    await FeeSettings.create({ deliveryFee: 25, platformFee: 12, quickDeliveryFee: 2, gstRate: 20, isActive: true });
    const cat = await Category.collection.insertOne({ name: 'Cat', commissionPercent: 10, isActive: true, approvalStatus: 'approved', createdAt: new Date() });
    for (const [i, price] of [[1, 1000], [2, 500]]) {
        const s = await Seller.create({
            channels: { quick: { status: 'approved' }, shop: { status: 'approved' } }, sellerName: `Offer Store ${i}`, ownerName: 'A', ownerPhone: `944440002${i}`,
            status: 'approved', isAcceptingOrders: true, location: { ...POINT, latitude: AT.lat, longitude: AT.lng, city: 'Bengaluru', state: 'Karnataka' },
        });
        const p = await Product.create({ sellerId: s._id, approvalStatus: 'approved', isAvailable: true, categoryId: cat.insertedId, categoryName: 'Cat', name: `Item ${i}`, price });
        stores.push({ s, p, line: (quantity = 1) => ({ itemId: String(p._id), sellerId: String(s._id), name: p.name, price, quantity }) });
    }
    await Offer.create({ couponCode: 'SAVE100', discountType: 'flat-price', discountValue: 100 });
    const u = await User.create({ name: 'Buyer', phone: '9444400012', isActive: true });
    userId = String(u._id);
    user = tokenFor('USER', u._id);
    const adminId = new mongoose.Types.ObjectId();
    await db.collection('admins').insertOne({ _id: adminId, email: 'offer@example.com', role: 'ADMIN', adminType: 'super_admin', isActive: true });
    admin = tokenFor('ADMIN', adminId, { adminType: 'super_admin' });
});
after(stopApp);
beforeEach(async () => {
    rz.configured = true;
    await setOffer({ onlineOfferAmount: 30, onlineOfferMinOrder: null });
});

const setOffer = async (body) => ok(await call('PUT', '/admin/fee-settings', { as: admin, body }), 'fee settings');
const body = (items, paymentMethod, more = {}) => ({ items, deliveryAddress: ADDRESS, fulfilmentMode: 'standard', paymentMethod, ...more });
const quote = async (items, method, more) => ok(await call('POST', '/orders/checkout/calculate', { as: user, body: body(items, method, more) }), 'quote');
const place = async (items, method, more) => ok(await call('POST', '/orders/checkout', { as: user, body: body(items, method, more) }), 'place', 201);
const BILL = ['subtotal', 'tax', 'platformFee', 'deliveryFee', 'discount'];
const pick = (o, keys) => keys.map((k) => o[k]);

test('the admin sets the offer without touching the other fees, and can turn it off', async () => {
    const { feeSettings } = ok(await call('GET', '/admin/fee-settings', { as: admin }), 'get');
    assert.deepEqual(pick(feeSettings, ['platformFee', 'gstRate', 'deliveryFee', 'onlineOfferAmount']), [12, 20, 25, 30]);
    assert.equal((await call('PUT', '/admin/fee-settings', { as: admin, body: { onlineOfferAmount: -5 } })).status, 400);
    await setOffer({ onlineOfferAmount: null });
    const q = await quote([stores[0].line()], 'razorpay');
    assert.deepEqual([q.OfferOnline, q.onlineOffer], [0, null]);
});

test('online is exactly 30 less than cash; every other line is the same', async () => {
    const items = [stores[0].line()];
    const [cash, online, wallet, old] = [await quote(items, 'cash'), await quote(items, 'razorpay'), await quote(items, 'wallet'), await quote(items)];
    // 1100 + GST 220 + platform 12 + delivery 25 + its GST 4.50
    assert.deepEqual([cash.OfferOnline, cash.grandTotal], [0, 1361.5]);
    assert.deepEqual([online.OfferOnline, online.grandTotal], [30, 1331.5]);
    assert.deepEqual(pick(online, BILL), pick(cash, BILL));
    assert.equal(wallet.grandTotal, 1361.5);
    assert.equal(old.grandTotal, 1361.5, 'an app that does not send the method sees the full price');
    assert.deepEqual([cash.onlineOffer.eligible, cash.onlineOffer.discount], [true, 30], 'shown while cash is picked');
});

test('placed, saved, charged and paid: one amount everywhere, and only Sopovi pays for the offer', async () => {
    const items = [stores[0].line()];
    const cash = await place(items, 'cash');
    const online = await place(items, 'razorpay', { OfferOnline: 30 });
    assert.equal(online.razorpay.amount, 133150);
    const ck = await M.Checkout.findOne({ checkoutId: online.checkout.checkoutId }).lean();
    assert.deepEqual([ck.pricing.OfferOnline, ck.pricing.grandTotal, ck.pricing.platformFee, ck.pricing.discount], [30, 1331.5, 12, 0]);
    await split.finalizeCheckoutPaid(ck._id);
    await split.finalizeCheckoutPaid(ck._id);

    const load = async (placed) => {
        const order = await M.Order.findById(placed.childOrders[0]._id).lean();
        return { order, tx: await M.OrderTransaction.findOne({ orderId: order._id }).lean() };
    };
    const c = await load(cash);
    const o = await load(online);
    assert.deepEqual([c.order.pricing.OfferOnline, c.order.pricing.total, o.order.pricing.OfferOnline, o.order.pricing.total], [0, 1361.5, 30, 1331.5]);
    assert.equal(o.order.payment.amountDue, 1331.5);
    for (const key of ['sellerShare', 'sellerCommission', 'taxAmount', 'riderShare', 'sellerDiscountShare', 'adminDiscountShare']) {
        assert.equal(o.tx.amounts[key], c.tx.amounts[key], key);
    }
    assert.equal(o.tx.amounts.sellerShare, 1000);
    assert.deepEqual([o.tx.pricing.OfferOnline, o.tx.amounts.OfferOnline, o.tx.pricing.platformFee], [30, 30, 12]);
    assert.equal(r2(c.tx.amounts.platformNetProfit - o.tx.amounts.platformNetProfit), 30);
    assert.equal(o.order.platformProfit, o.tx.amounts.platformNetProfit);

    const seen = ok(await call('GET', `/orders/${o.order._id}`, { as: user }), 'order');
    assert.equal((seen.order || seen).pricing.OfferOnline, 30);
    const report = ok(await call('GET', `/admin/checkouts/${ck.checkoutId}`, { as: admin }), 'admin checkout');
    assert.equal((report.checkout || report).split.onlineOfferShares, 30);

    const inv = (order) => invoice.buildInvoice(order, stores[0].s.toObject(), { number: 'X/1', date: new Date() });
    const [a, b] = [inv(c.order), inv(o.order)];
    assert.deepEqual(b.totals, a.totals, 'goods and GST on the invoice are the same');
    assert.deepEqual([b.summary.OfferOnline, b.summary.platformFee, b.summary.orderTotal], [30, 12, 1331.5]);
    assert.equal(r2(b.summary.invoiceTotal + b.summary.platformFee - b.summary.OfferOnline), b.summary.orderTotal);
    assert.equal(a.summary.OfferOnline, 0);
});

test('a cart from two stores gets it once, shared to the paisa', async () => {
    const items = [stores[0].line(), stores[1].line()];
    const [cash, online] = [await quote(items, 'cash'), await quote(items, 'razorpay')];
    assert.equal(r2(cash.grandTotal - online.grandTotal), 30);
    const placed = await place(items, 'razorpay');
    const shares = placed.childOrders.map((x) => x.pricing.OfferOnline);
    assert.ok(shares.every((s) => s > 0));
    assert.equal(r2(shares[0] + shares[1]), 30);
    assert.equal(r2(placed.childOrders.reduce((s, x) => s + x.pricing.total, 0)), online.grandTotal);
    assert.equal(placed.razorpay.amount, Math.round(online.grandTotal * 100));
});

test('works with a coupon and stays out of its discount', async () => {
    const items = [stores[0].line()];
    const more = { couponCode: 'SAVE100' };
    const [cash, online] = [await quote(items, 'cash', more), await quote(items, 'razorpay', more)];
    assert.deepEqual([online.discount, online.OfferOnline, r2(cash.grandTotal - online.grandTotal)], [100, 30, 30]);
});

test('coins are counted on the reduced bill and nothing is taken off twice', async () => {
    const { creditCoins } = await import('../src/modules/commerce/coins/services/coin.service.js');
    await creditCoins({ userId, amount: 100, source: 'admin', refKey: 'offer-test' }).catch(async () => {
        await creditCoins({ userId, coins: 100, source: 'admin', refKey: 'offer-test' });
    });
    const q = await quote([stores[0].line()], 'razorpay', { coins: 50 });
    assert.ok(q.coinsUsed > 0, 'coins were used');
    assert.equal(r2(q.grandTotal + q.coinsDiscount), 1331.5);
});

test('below the minimum order it says how much more to add; the coupon counts', async () => {
    await setOffer({ onlineOfferMinOrder: 1050 });
    const items = [stores[0].line()];
    assert.equal((await quote(items, 'razorpay')).OfferOnline, 30);
    const q = await quote(items, 'razorpay', { couponCode: 'SAVE100' });
    assert.deepEqual([q.OfferOnline, q.onlineOffer.eligible], [0, false]);
    assert.equal(q.onlineOffer.reason, 'Add ₹50 more to get ₹30 off when you pay online.');
});

test('a smaller offer than the customer saw is refused with 409 and places nothing', async () => {
    await setOffer({ onlineOfferAmount: 10 });
    const before = await M.Order.countDocuments();
    const res = await call('POST', '/orders/checkout', { as: user, body: body([stores[0].line()], 'razorpay', { OfferOnline: 30 }) });
    assert.equal(res.status, 409);
    assert.equal(res.body.data?.reason, 'online_offer_changed');
    assert.equal(await M.Order.countDocuments(), before);
    assert.equal((await place([stores[0].line()], 'razorpay')).checkout.pricing.OfferOnline, 10, 'an app that sends nothing still orders');
});

test('no offer is shown while online payment cannot be taken', async () => {
    rz.configured = false;
    assert.equal((await quote([stores[0].line()], 'cash')).onlineOffer, null);
});

test('the single-store order route gives the same offer', async () => {
    const items = [stores[0].line()].map(({ sellerId, ...x }) => x);
    const base = { items, sellerId: String(stores[0].s._id), fulfilmentMode: 'standard' };
    const calc = async (paymentMethod) => ok(await call('POST', '/orders/calculate', { as: user, body: { ...base, deliveryAddress: ADDRESS, paymentMethod } }), 'calc').pricing;
    const [cash, online] = [await calc('cash'), await calc('razorpay')];
    assert.deepEqual([cash.total, online.total, online.OfferOnline], [1361.5, 1331.5, 30]);
    const send = (paymentMethod, more) => call('POST', '/orders', { as: user, body: { ...base, address: ADDRESS, pricing: { subtotal: 1100, total: 1 }, paymentMethod, ...more } });
    const on = ok(await send('razorpay', { OfferOnline: 30 }), 'online', 201);
    assert.equal(on.razorpay.amount, 133150);
    const off = ok(await send('cash'), 'cash', 201);
    assert.equal((await M.Order.findById((off.order || off)._id).lean()).pricing.total, 1361.5);
    assert.equal((await send('razorpay', { OfferOnline: 50 })).status, 409);
});

test('a return gives back what was really paid, and Sopovi stops bearing that part', async () => {
    const placed = await place([stores[0].line(2)], 'razorpay');
    await split.finalizeCheckoutPaid(placed.checkout._id);
    const order = await M.Order.findById(placed.childOrders[0]._id).lean();
    const lines = (quantity) => [{ ...order.items[0], quantity }];
    const [half, full] = [returns.computeReturnAmounts(order, lines(1)), returns.computeReturnAmounts(order, lines(2))];
    // Goods 2640 of a 2681.50 bill carry 29.54 of the 30.
    assert.deepEqual([full.refundAmount, full.OfferOnline], [2610.46, 29.54]);
    assert.deepEqual([half.refundAmount, half.OfferOnline], [1305.23, 14.77]);
    const plain = { ...order, pricing: { ...order.pricing, OfferOnline: 0, total: order.pricing.total + 30 } };
    assert.equal(returns.computeReturnAmounts(plain, lines(1)).refundAmount, 1320, 'cash orders refund as before');

    const was = (await M.OrderTransaction.findOne({ orderId: order._id }).lean()).amounts;
    await txs.reverseReturnedShare(order, { _id: new mongoose.Types.ObjectId(), items: lines(1), amounts: half });
    const now = (await M.OrderTransaction.findOne({ orderId: order._id }).lean()).amounts;
    assert.equal(r2(was.OfferOnline - now.OfferOnline), 14.77);
    assert.equal(r2(now.platformNetProfit - was.platformNetProfit), r2(14.77 - 100));
    assert.equal(r2(was.sellerShare - now.sellerShare), 1000);
});
