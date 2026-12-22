/**
 * A seller withdrawal can never use the same balance twice, however many
 * requests arrive together, and a refused request leaves nothing behind.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { startApp, stopApp, tokenFor, call, ok } = await import('./helpers/app.js');

let db;
let seq = 0;
before(async () => { db = await startApp(); });
after(stopApp);

/** An approved store that has earned `balance` from one delivered order. */
async function store(balance) {
    const n = ++seq;
    const _id = new mongoose.Types.ObjectId();
    await db.collection('sellers').insertOne({ _id, sellerName: `Store ${n}`, status: 'approved', isActive: true });
    await db.collection('orders').insertOne({
        order_id: `ORD-W${n}`, orderId: `ORD-W${n}`, sellerId: _id, userId: new mongoose.Types.ObjectId(),
        orderStatus: 'delivered', fulfilmentMode: 'standard', createdAt: new Date(),
        items: [{ itemId: 'a', name: 'Kurti', price: balance, quantity: 1 }],
        pricing: { subtotal: balance, total: balance }, payment: { method: 'cash', status: 'paid' },
    });
    return { _id, as: tokenFor('SELLER', _id) };
}
const withdraw = (s, amount) => call('POST', '/seller/withdraw', { as: s.as, body: { amount } });
const net = async (s) => ok(await call('GET', '/seller/finance', { as: s.as }), 'finance').wallet.netAvailable;
const asked = (s) => db.collection('seller_withdrawals').find({ sellerId: s._id }).toArray();

test('requests made together never take out more than the balance', async () => {
    for (let round = 0; round < 12; round += 1) {
        const s = await store(500);
        const results = await Promise.all(Array.from({ length: 6 }, () => withdraw(s, 500)));
        assert.equal(results.filter((r) => r.status === 201).length, 1, `round ${round}`);
        assert.ok(results.every((r) => r.status === 201 || r.status === 400));
        assert.equal((await asked(s)).length, 1, 'refused requests are not kept');
        assert.equal(await net(s), 0);
    }
});

test('one after another works until the balance is used up', async () => {
    const s = await store(500);
    ok(await withdraw(s, 200), 'first', 201);
    assert.equal(await net(s), 300);
    ok(await withdraw(s, 300), 'second', 201);
    const third = await withdraw(s, 1);
    assert.equal(third.status, 400);
    assert.match(third.body.message, /Insufficient balance/);
});

test('a rejected withdrawal gives the money back', async () => {
    const s = await store(500);
    const w = ok(await withdraw(s, 500), 'withdraw', 201);
    await db.collection('seller_withdrawals').updateOne({ _id: new mongoose.Types.ObjectId(w._id) }, { $set: { status: 'rejected' } });
    ok(await withdraw(s, 500), 'again', 201);
});

test('a wallet row from before the counter existed still works', async () => {
    const s = await store(500);
    await db.collection('seller_wallets').insertOne({ sellerId: s._id, balance: 0, lockedAmount: 0 });
    const results = await Promise.all([withdraw(s, 500), withdraw(s, 500)]);
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    ok(await withdraw(await store(100), 100), 'other store', 201);
});

test('stores do not block each other', async () => {
    const stores = await Promise.all([1, 2, 3, 4].map(() => store(500)));
    const results = await Promise.all(stores.map((s) => withdraw(s, 500)));
    assert.deepEqual(results.map((r) => r.status), [201, 201, 201, 201]);
});

test('amounts that are not a positive number are refused', async () => {
    const s = await store(500);
    for (const bad of [0, -5, 'abc', null, undefined, {}]) assert.equal((await withdraw(s, bad)).status, 400, String(bad));
    assert.equal((await asked(s)).length, 0);
});
