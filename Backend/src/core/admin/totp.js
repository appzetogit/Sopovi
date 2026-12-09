import crypto from 'crypto';
import { config } from '../../config/env.js';

// Authenticator-app codes (RFC 6238 TOTP: SHA-1, 6 digits, 30 seconds), built on
// Node's crypto so the server needs no extra package. Works with Google
// Authenticator, Microsoft Authenticator, Authy, 1Password and the like.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;
const DIGITS = 6;

export const base32Encode = (buf) => {
    let bits = 0;
    let value = 0;
    let out = '';
    for (const byte of buf) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
    return out;
};

export const base32Decode = (str) => {
    const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0;
    let value = 0;
    const out = [];
    for (const ch of clean) {
        value = (value << 5) | ALPHABET.indexOf(ch);
        bits += 5;
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }
    return Buffer.from(out);
};

export const generateTotpSecret = () => base32Encode(crypto.randomBytes(20));

const hotp = (secretBuf, counter) => {
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(counter));
    const h = crypto.createHmac('sha1', secretBuf).update(msg).digest();
    const off = h[h.length - 1] & 15;
    const code = ((h[off] & 127) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
    return String(code % 10 ** DIGITS).padStart(DIGITS, '0');
};

export const totpAt = (secret, time = Date.now()) => hotp(base32Decode(secret), Math.floor(time / 1000 / STEP));

/**
 * Checks a code against the secret, allowing one step of clock drift either way.
 * Returns the time step it matched (so a code can't be used twice), or null.
 */
export const verifyTotp = (secret, code, { time = Date.now(), lastStep = null } = {}) => {
    const clean = String(code || '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(clean) || !secret) return null;
    const key = base32Decode(secret);
    const now = Math.floor(time / 1000 / STEP);
    for (const step of [now, now - 1, now + 1]) {
        if (lastStep !== null && step <= lastStep) continue;
        const expected = hotp(key, step);
        if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(clean))) return step;
    }
    return null;
};

export const otpauthUrl = ({ secret, account, issuer = 'Sopovi Admin' }) =>
    `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}`;

// Secrets are stored encrypted (AES-256-GCM) with a key derived from the JWT secret.
const key = () => crypto.createHash('sha256').update(`totp:${config.jwtAccessSecret || 'dev'}`).digest();

export const sealSecret = (plain) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
};

export const openSecret = (sealed) => {
    if (!sealed) return null;
    try {
        const [iv, tag, enc] = String(sealed).split('.').map((s) => Buffer.from(s, 'base64'));
        const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
        d.setAuthTag(tag);
        return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
    } catch {
        return null;
    }
};

export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** Ten one-time backup codes like "7KQ2-M9XD"; store only their hashes. */
export const generateBackupCodes = (n = 10) =>
    Array.from({ length: n }, () => {
        const raw = base32Encode(crypto.randomBytes(5)).slice(0, 8);
        return `${raw.slice(0, 4)}-${raw.slice(4)}`;
    });

export const normalizeBackupCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
