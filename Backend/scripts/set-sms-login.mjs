/**
 * Puts the SMS India Hub panel login into Backend/.env without showing it.
 *   node scripts/set-sms-login.mjs          ask for the login, check it, save it
 *   node scripts/set-sms-login.mjs --test   send one real OTP SMS to a number you type
 * The login is saved only if SMS India Hub accepts it. Restart the app afterwards.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ENV = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');

const ask = (question, { hidden = false } = {}) => new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(question);
    if (hidden) rl._writeToOutput = () => {};
    rl.question('', (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer.trim()); });
});

/** Replaces KEY=... or adds it. Quoted, so # and spaces survive. */
export const setEnvValues = (text, values) => {
    let out = text;
    for (const [key, value] of Object.entries(values)) {
        const quote = ["'", '"', '`'].find((q) => !value.includes(q));
        if (!quote || /[\r\n]/.test(value)) throw new Error(`${key} has characters that cannot be saved`);
        const line = `${key}=${quote}${value}${quote}`;
        const rx = new RegExp(`^${key}=.*$`, 'm');
        out = rx.test(out) ? out.replace(rx, () => line) : `${out.replace(/\n*$/, '\n')}${line}\n`;
    }
    return out;
};

async function saveLogin() {
    const user = await ask('SMS India Hub username: ');
    const password = await ask('SMS India Hub password (nothing shows while you type): ', { hidden: true });
    if (!user || !password) throw new Error('Username and password are both needed');
    const url = new URL('https://cloud.smsindiahub.in/api/mt/GetBalance');
    url.searchParams.set('User', user);
    url.searchParams.set('Password', password);
    const res = await (await fetch(url, { signal: AbortSignal.timeout(15000) })).json();
    if (Number(res.ErrorCode) !== 0) throw new Error(`Not saved. SMS India Hub said: ${res.ErrorMessage}`);
    console.log(`Login accepted. Balance: ${res.Balance}`);
    const text = fs.readFileSync(ENV, 'utf8');
    fs.writeFileSync(ENV, setEnvValues(text, { SMS_INDIA_HUB_USERNAME: user, SMS_INDIA_HUB_PASSWORD: password }), { mode: 0o600 });
    console.log('Saved. Now restart the app.');
}

async function sendTest() {
    const phone = await ask('Send a test OTP to (10-digit mobile): ');
    if (!/^[6-9]\d{9}$/.test(phone)) throw new Error('Type a 10-digit Indian mobile number');
    const { sendSmsOtp } = await import('../src/core/otp/otp.service.js');
    const ok = await sendSmsOtp(phone, String(1000 + Math.floor(Math.random() * 9000)));
    console.log(ok ? 'Accepted by the SMS company. Check that the phone gets it.' : 'NOT sent. See the error above.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    (process.argv.includes('--test') ? sendTest() : saveLogin())
        .then(() => process.exit(0))
        .catch((err) => { console.error(err.message); process.exit(1); });
}
