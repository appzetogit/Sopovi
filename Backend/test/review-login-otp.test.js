/**
 * Demo logins (config.reviewLoginPhones) always get the fixed code 1234 and no
 * SMS, in their own panel only; everyone else keeps a random code by SMS.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startDb, stopDb, clearDb } from './helpers/db.js';

process.env.REVIEW_LOGIN_PHONES = 'seller:9000000011, delivery:+91 9000000011,user:9000000022,9000000033,admin:9000000001';
const { config } = await import('../src/config/env.js');
const { createOrUpdateOtp, verifyOtp, isReviewLoginPhone } = await import('../src/core/otp/otp.service.js');

let sent;
const ask = (phone, role, more = {}) => createOrUpdateOtp(phone, { role, deliver: async (p, code) => sent.push([p, code]), ...more });

before(startDb);
after(stopDb);
beforeEach(async () => {
    await clearDb();
    sent = [];
    config.useDefaultOtp = false;
});

test('the setting is read as panel:number; an entry without a panel is ignored', () => {
    assert.deepEqual(config.reviewLoginPhones, ['seller:9000000011', 'delivery:9000000011', 'user:9000000022']);
});

for (const [role, phone] of [['seller', '9000000011'], ['delivery', '9000000011'], ['user', '9000000022'], ['user', '+91 90000 00022']]) {
    test(`${role} ${phone} signs in with 1234, no SMS and no rate limit`, async () => {
        for (let i = 0; i < 6; i++) assert.equal(await ask(phone, role), '1234');
        assert.equal(sent.length, 0);
        assert.deepEqual(await verifyOtp(phone, '1234', { role }), { valid: true });
    });
}

test('the same number in another panel gets a real code', async () => {
    for (const [role, phone] of [['user', '9000000011'], ['seller', '9000000022'], ['delivery', '9000000022'], ['user', '9000000033']]) {
        assert.equal(isReviewLoginPhone(phone, role), false);
        const otp = await ask(phone, role);
        assert.deepEqual(sent.at(-1), [phone, otp]);
    }
});

test('a code from one panel does not open another', async () => {
    await ask('9000000011', 'seller');
    assert.equal((await verifyOtp('9000000011', '1234', { role: 'user' })).valid, false);
    assert.equal((await verifyOtp('9000000011', '1234')).valid, false);
    assert.equal((await verifyOtp('9000000011', '1234', { role: 'seller' })).valid, true);
});

test('email keys and realOnly requests never use the fixed code', async () => {
    assert.equal(isReviewLoginPhone('email:9000000022@example.com', ''), false);
    await ask('9000000022', 'user', { realOnly: true });
    assert.equal(sent.length, 1);
});
