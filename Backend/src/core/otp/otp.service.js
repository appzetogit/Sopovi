import crypto from 'crypto';
import ms from 'ms';
import { Otp } from './otp.model.js';
import { config } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { ServiceUnavailableError, ValidationError } from '../auth/errors.js';

const SMS_TIMEOUT_MS = 15000;
const SMS_SEND_FAILED = 'We could not send the OTP right now. Please try again in a few minutes.';

/**
 * 91 + the 10-digit number. Decided by length: a 10-digit number can itself
 * start with 91 (91234 56789), so a "91" at the front proves nothing.
 */
export const toIndianMsisdn = (phone) => {
    const digits = String(phone || '').replace(/\D/g, '').replace(/^0+/, '');
    return digits.length === 10 ? `91${digits}` : digits;
};

const generateOtpCode = () => {
    const code = crypto.randomInt(1000, 9999);
    return String(code);
};

/**
 * Sends SMS via MSG91 Flow API
 * @param {string} phone - 10-digit mobile number (will be prefixed with 91)
 * @param {string} otp
 * @returns {Promise<boolean>} true when the provider accepted the message
 */
export const sendSmsViaMsg91 = async (phone, otp) => {
    try {
        const msisdn = toIndianMsisdn(phone);

        const payload = {
            template_id: config.msg91OtpTemplateId,
            sender: config.msg91SenderId || 'BJTWKS',
            short_url: '0',
            recipients: [
                {
                    mobiles: msisdn,
                    var: String(otp),
                },
            ],
        };

        logger.info(`[MSG91] Sending OTP to ${msisdn}...`);

        const response = await fetch('https://control.msg91.com/api/v5/flow', {
            method: 'POST',
            headers: {
                authkey: config.msg91AuthKey,
                'content-type': 'application/json',
                accept: 'application/json',
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(SMS_TIMEOUT_MS),
        });

        const data = await response.json().catch(() => null);

        if (!response.ok || (data && data.type === 'error')) {
            const errMsg = data?.message || JSON.stringify(data) || response.statusText;
            logger.error(`❌ [MSG91 ERROR] Failed for ${msisdn}: ${errMsg}`);
            return false;
        }
        logger.info(`✅ [MSG91] OTP sent successfully to ${msisdn}. ID: ${data?.message || 'OK'}`);
        return true;
    } catch (error) {
        logger.error(`Error sending MSG91 OTP to ${phone}: ${error.message}`);
        return false;
    }
};

/**
 * Sends SMS via SMS India Hub API
 * @param {string} phone - 10-digit mobile number (will be prefixed with 91)
 * @param {string} otp
 * @returns {Promise<boolean>} true when the provider accepted the message
 */
export const sendSmsViaIndiaHub = async (phone, otp) => {
    const hasPanelLogin = Boolean(config.smsIndiaHubUsername && config.smsIndiaHubPassword);
    if (!hasPanelLogin && !config.smsApiKey) {
        logger.error('OTP SMS not sent: SMS India Hub is not configured (SMS_INDIA_HUB_USERNAME and SMS_INDIA_HUB_PASSWORD, or SMS_INDIA_HUB_API_KEY)');
        return false;
    }
    try {
        const msisdn = toIndianMsisdn(phone);

        // Must match the DLT-registered template exactly; see config.otpSmsTemplate.
        const message = config.otpSmsTemplate.replace('{otp}', otp);

        // SMS India Hub HTTP GET API — query param names are case-sensitive per SOP.
        // With a panel username + password use /api/mt/SendSMS; otherwise the legacy APIKey endpoint.
        let url;
        if (hasPanelLogin) {
            url = new URL('https://cloud.smsindiahub.in/api/mt/SendSMS');
            url.searchParams.append('user', config.smsIndiaHubUsername);
            url.searchParams.append('password', config.smsIndiaHubPassword);
            url.searchParams.append('senderid', config.smsSenderId);
            url.searchParams.append('channel', 'Trans');
            url.searchParams.append('DCS', '0');
            url.searchParams.append('flashsms', '0');
            url.searchParams.append('number', msisdn);
            url.searchParams.append('text', message);
            url.searchParams.append('DLTTemplateId', config.smsDltTemplateId);
            url.searchParams.append('PEId', config.smsPeId);
            url.searchParams.append('route', '0');
        } else {
            url = new URL('https://cloud.smsindiahub.in/vendorsms/pushsms.aspx');
            url.searchParams.append('APIKey', config.smsApiKey);
            url.searchParams.append('sid', config.smsSenderId);
            url.searchParams.append('msisdn', msisdn);
            url.searchParams.append('msg', message);
            url.searchParams.append('gwid', '2');
            url.searchParams.append('fl', '0');
            if (config.smsIndiaHubUsername) {
                url.searchParams.append('uname', config.smsIndiaHubUsername);
            }
            if (config.smsDltTemplateId) {
                url.searchParams.append('DLT_TE_ID', config.smsDltTemplateId);
            }
        }

        logger.info(`[SMS] Sending OTP to ${msisdn} via SMS India Hub...`);
        const response = await fetch(url.toString(), { signal: AbortSignal.timeout(SMS_TIMEOUT_MS) });
        const resultText = await response.text();
        logger.info(`[SMS] Raw response for ${msisdn}: ${resultText}`);

        // SMS India Hub often returns HTTP 200 OK even for errors — check response body
        let parsed = null;
        try { parsed = JSON.parse(resultText); } catch (_) { /* plain text response is OK */ }

        if (parsed && parsed.ErrorCode && parsed.ErrorCode !== '000') {
            const errMsg = `SMS India Hub ERROR for ${phone}: [${parsed.ErrorCode}] ${parsed.ErrorMessage || resultText}`;
            logger.error(errMsg);
            // eslint-disable-next-line no-console
            console.error(`❌ [SMS ERROR] ${errMsg}`);
            if (parsed.ErrorCode === '006') {
                // eslint-disable-next-line no-console
                console.error('❌ [SMS ERROR] ErrorCode 006 = DLT Template mismatch. The message text must EXACTLY match your registered TRAI DLT template. Login to https://cloud.smsindiahub.in and verify the approved template text.');
            }
            return false;
        } else if (/^\s*failed/i.test(resultText)) {
            // Plain-text failures such as "Failed#Invalid Login" (wrong API key / username).
            logger.error(`SMS India Hub ERROR for ${phone}: ${resultText}`);
            return false;
        } else if (!response.ok) {
            logger.error(`SMS API HTTP error for ${phone}: ${response.status} – ${resultText}`);
            return false;
        }
        logger.info(`✅ SMS sent successfully to ${msisdn}`);
        return true;
    } catch (error) {
        logger.error(`Error sending SMS to ${phone}: ${error.message}`);
        return false;
    }
};

/**
 * Sends SMS using the configured provider:
 * MSG91 if configured, otherwise falls back to SMS India Hub.
 */
export const sendSmsOtp = async (phone, otp) => {
    if (config.msg91AuthKey && config.msg91OtpTemplateId) {
        return sendSmsViaMsg91(phone, otp);
    }
    return sendSmsViaIndiaHub(phone, otp);
};

/**
 * Stores a fresh code for `phone` (an OTP key: a phone number, or `email:<address>`
 * for email sign-in) and delivers it. `deliver(key, otp)` replaces the SMS sender;
 * it may throw to report that the code could not be sent.
 */
/** True for a store-review demo number (config.reviewLoginPhones), never for email keys. */
export const isReviewLoginPhone = (key) => {
    const raw = String(key || '');
    if (!raw || raw.startsWith('email:')) return false;
    const last10 = raw.replace(/\D/g, '').slice(-10);
    return last10.length === 10 && (config.reviewLoginPhones || []).includes(last10);
};

export const createOrUpdateOtp = async (phone, { deliver, realOnly = false } = {}) => {
    // realOnly: never the fixed test code (email sign-in must always send a real one).
    const reviewLogin = !realOnly && isReviewLoginPhone(phone);
    const useTestCode = (config.useDefaultOtp && !realOnly) || reviewLogin;
    const existing = await Otp.findOne({ phone });
    const now = new Date();

    // Rate Limiting Logic
    if (existing) {
        const windowMs = (config.otpRateWindow || 600) * 1000;
        const isInWindow = now - existing.lastRequestAt < windowMs;

        if (isInWindow) {
            if (!reviewLogin && existing.requestCount >= (config.otpRateLimit || 3)) {
                logger.warn(`Rate limit exceeded for phone ${phone}`);
                throw new ValidationError(`Too many OTP requests. Please try again after ${Math.ceil(windowMs / 60000)} minutes.`);
            }
            existing.requestCount += 1;
        } else {
            // Reset count if window has passed
            existing.requestCount = 1;
        }
    }

    let otp;
    if (useTestCode) {
        otp = '1234';
        logger.info(reviewLogin
            ? `Store-review login – fixed OTP for phone ${phone}`
            : `Default OTP mode enabled – OTP is ${otp} for phone ${phone}`);
    } else {
        otp = generateOtpCode();
    }

    // Expiry calculation: prioritize seconds, then minutes, then fallback to MS string
    let ttlMs;
    if (config.otpExpirySeconds) {
        ttlMs = config.otpExpirySeconds * 1000;
    } else if (config.otpExpiryMinutes) {
        ttlMs = config.otpExpiryMinutes * 60 * 1000;
    } else {
        ttlMs = ms(config.otpExpiry || '5m');
    }
    const expiresAt = new Date(now.getTime() + ttlMs);

    if (existing) {
        existing.otp = otp;
        existing.expiresAt = expiresAt;
        existing.attempts = 0;
        existing.lastRequestAt = now;
        await existing.save();
    } else {
        await Otp.create({ 
            phone, 
            otp, 
            expiresAt,
            requestCount: 1,
            lastRequestAt: now
        });
    }

    // Only send the code if not in default OTP mode
    if (!useTestCode) {
        // A failed send must be said, not shown as "OTP sent": nobody can type a code they never got.
        const sent = await (deliver || sendSmsOtp)(phone, otp);
        if (sent === false) throw new ServiceUnavailableError(SMS_SEND_FAILED);
    }

    return otp;
};

export const verifyOtp = async (phone, otp) => {
    const record = await Otp.findOne({ phone });
    if (!record) {
        return { valid: false, reason: 'OTP not found' };
    }

    if (record.expiresAt < new Date()) {
        return { valid: false, reason: 'OTP expired' };
    }

    if (record.attempts >= config.otpMaxAttempts) {
        return { valid: false, reason: 'Max attempts exceeded' };
    }

    record.attempts += 1;

    if (record.otp !== otp) {
        await record.save();
        return { valid: false, reason: 'Invalid OTP' };
    }

    await record.deleteOne();
    return { valid: true };
};
