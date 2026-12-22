/**
 * Admin forgot password. The code is always random and only ever emailed: the
 * test mode for phone OTPs (USE_DEFAULT_OTP) must not open the admin panel.
 */
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

let mailerSends = true;
const sent = [];
mock.module(new URL('../src/utils/email.js', import.meta.url).href, {
    namedExports: {
        isEmailConfigured: () => true,
        sendUserLoginOtpEmail: async () => true,
        sendAdminResetOtpEmail: async (to, otp) => {
            if (!mailerSends) return false;
            sent.push({ to, otp });
            return true;
        },
    },
});

const { startApp, stopApp, call } = await import('./helpers/app.js');
const EMAIL = 'owner@example.com';
let db;
let bcrypt;

before(async () => {
    db = await startApp();
    bcrypt = (await import('bcryptjs')).default;
    const { config } = await import('../src/config/env.js');
    config.useDefaultOtp = true; // as on a site still using test OTPs
    await db.collection('admins').insertOne({
        _id: new mongoose.Types.ObjectId(), name: 'Owner', email: EMAIL, password: await bcrypt.hash('Old@Pass123', 4),
        role: 'ADMIN', adminType: 'super_admin', isActive: true, isDeleted: false,
    });
});
after(stopApp);

const request = () => call('POST', '/auth/admin/forgot-password/request-otp', { body: { email: EMAIL } });
const reset = (otp) => call('POST', '/auth/admin/forgot-password/reset', { body: { email: EMAIL, otp, newPassword: 'New@Pass123' } });
const passwordIs = async (pw) => bcrypt.compare(pw, (await db.collection('admins').findOne({ email: EMAIL })).password);

test('test OTP mode never applies: the fixed codes are refused, the emailed one works', async () => {
    const res = await request();
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { otp } = sent.at(-1);
    assert.match(otp, /^\d{6}$/);
    assert.notEqual(otp, '123456');
    assert.ok(!JSON.stringify(res.body).includes(otp), 'the code is not in the response');

    for (const fixed of ['123456', '1234']) {
        const r = await reset(fixed);
        assert.ok(r.status >= 400 && r.status < 500, `${fixed}: ${r.status}`);
    }
    assert.ok(await passwordIs('Old@Pass123'));

    const good = await reset(otp);
    assert.equal(good.status, 200, JSON.stringify(good.body));
    assert.ok(await passwordIs('New@Pass123'));
});

test('when the email cannot be sent it says so and leaves no code open', async () => {
    mailerSends = false;
    const res = await request();
    assert.equal(res.status, 400);
    assert.match(res.body.message, /could not be emailed/);
    assert.equal(await db.collection('admin_reset_otps').countDocuments(), 0);
    assert.ok((await reset('123456')).status >= 400);
});
