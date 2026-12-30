/** OTP SMS through SMS India Hub: number format, message text, and failures being reported. No SMS is sent. */
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'dotenv';
import { startDb, stopDb, clearDb } from './helpers/db.js';

const { config } = await import('../src/config/env.js');
const { createOrUpdateOtp, sendSmsOtp, toIndianMsisdn } = await import('../src/core/otp/otp.service.js');
const { setEnvValues } = await import('../scripts/set-sms-login.mjs');

const realFetch = globalThis.fetch;
let calls;
let reply;
before(startDb);
after(stopDb);
beforeEach(async () => {
    await clearDb();
    calls = [];
    reply = () => new Response(JSON.stringify({ ErrorCode: '000', ErrorMessage: 'Done' }));
    globalThis.fetch = async (url) => { calls.push(new URL(url)); return reply(); };
    Object.assign(config, { useDefaultOtp: false, reviewLoginPhones: [], smsGatewayUrl: '', smsGatewayKey: '', msg91AuthKey: '', smsApiKey: '', smsIndiaHubUsername: 'panel', smsIndiaHubPassword: 'p#1 &x' });
});
afterEach(() => { globalThis.fetch = realFetch; });

test('91 is added by length, so numbers that start with 91 are right too', () => {
    assert.equal(toIndianMsisdn('9876543210'), '919876543210');
    assert.equal(toIndianMsisdn('9123456789'), '919123456789');
    assert.equal(toIndianMsisdn('+91 91234 56789'), '919123456789');
    assert.equal(toIndianMsisdn('09123456789'), '919123456789');
});

test('sends over https with the approved template text', async () => {
    const otp = await createOrUpdateOtp('9123456789');
    assert.equal(calls.length, 1);
    const [url] = calls;
    assert.equal(url.protocol, 'https:');
    assert.equal(url.searchParams.get('number'), '919123456789');
    assert.equal(url.searchParams.get('password'), 'p#1 &x');
    assert.equal(url.searchParams.get('text'), `Welcome to Sopovi, powered by Appzeto. Your OTP for registration ${otp}. This OTP is valid for 10 minutes. Please do not share it with anyone.BGADPL`);
});

test('an API key alone is enough: approved sender, template and text; the code lasts the 10 minutes the SMS says', async () => {
    Object.assign(config, { smsIndiaHubUsername: '', smsIndiaHubPassword: '', smsApiKey: 'test-key' });
    const otp = await createOrUpdateOtp('9123456789');
    const q = calls[0].searchParams;
    assert.equal(calls[0].pathname, '/api/mt/SendSMS');
    assert.deepEqual([q.get('APIKey'), q.get('user'), q.get('senderid'), q.get('number'), q.get('DLTTemplateId'), q.get('PEId')], ['test-key', null, 'BGADPL', '919123456789', '1077104580057767222', '1001164203633432409']);
    assert.ok(q.get('text').includes(` ${otp}. This OTP is valid for 10 minutes.`));
    const { Otp } = await import('../src/core/otp/otp.model.js');
    const left = (await Otp.findOne({ phone: '9123456789' }).lean()).expiresAt - Date.now();
    assert.ok(left > 595_000 && left <= 600_000);
});

test('a failed SMS is reported, never shown as sent', async () => {
    const failures = [
        () => new Response(JSON.stringify({ ErrorCode: '7', ErrorMessage: 'username or password is invalid' })),
        () => new Response('Failed#Parameter Missing'),
        () => new Response('down', { status: 500 }),
        () => { throw new Error('network'); },
    ];
    for (const [i, f] of failures.entries()) {
        reply = f;
        await assert.rejects(createOrUpdateOtp(`987650001${i}`), (e) => e.name === 'ServiceUnavailableError' || e.statusCode === 503);
    }
});

test('the shared SMS service is used first, once, and its refusal is reported', async () => {
    Object.assign(config, { smsGatewayUrl: 'https://sms.example/sms', smsGatewayKey: 'gw-key', reviewLoginPhones: ['seller:9999900000'] });
    const sent = [];
    let answer = () => new Response(JSON.stringify({ success: true }));
    globalThis.fetch = async (url, init) => { sent.push([String(url), init]); return answer(); };

    const otp = await createOrUpdateOtp('+919123456789');
    const [url, init] = sent[0];
    assert.equal(url, 'https://sms.example/sms/v1/send-otp');
    assert.equal(init.headers.Authorization, 'Bearer gw-key');
    assert.deepEqual(JSON.parse(init.body), { phone: '9123456789', otp, type: 'login' });

    // A demo login sends nothing.
    assert.equal(await createOrUpdateOtp('9999900000', { role: 'seller' }), '1234');
    assert.equal(sent.length, 1);

    // Refused, or no answer: one try only, no second sender, and the person is told.
    const failures = [
        () => new Response(JSON.stringify({ success: false, message: 'limit' }), { status: 429 }),
        () => new Response('bad gateway', { status: 502 }),
        () => { throw new Error('timeout'); },
    ];
    for (const [i, f] of failures.entries()) {
        answer = f;
        await assert.rejects(createOrUpdateOtp(`987650002${i}`), (e) => e.statusCode === 503);
        assert.equal(sent.length, i + 2);
    }
});

test('no login configured: fails without calling the provider', async () => {
    Object.assign(config, { smsIndiaHubUsername: '', smsIndiaHubPassword: '' });
    assert.equal(await sendSmsOtp('9876500011', '1111'), false);
    assert.equal(calls.length, 0);
});

test('the setup script saves values the app reads back unchanged', () => {
    const before = 'A=1\nSMS_INDIA_HUB_USERNAME=\nUSE_DEFAULT_OTP=true\n';
    const out = parse(setEnvValues(before, { SMS_INDIA_HUB_USERNAME: 'me', SMS_INDIA_HUB_PASSWORD: 'a#b $& "c' }));
    assert.deepEqual(out, { A: '1', SMS_INDIA_HUB_USERNAME: 'me', USE_DEFAULT_OTP: 'true', SMS_INDIA_HUB_PASSWORD: 'a#b $& "c' });
});
