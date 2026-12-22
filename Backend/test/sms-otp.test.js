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
    Object.assign(config, { useDefaultOtp: false, reviewLoginPhones: [], msg91AuthKey: '', smsApiKey: '', smsIndiaHubUsername: 'panel', smsIndiaHubPassword: 'p#1 &x' });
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
    assert.equal(url.searchParams.get('text'), `Welcome to the Sopovi powered by Appzeto.Your OTP for registration is ${otp}.BGADEC`);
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
