import { ValidationError } from '../../../core/auth/errors.js';
import { User } from '../../../core/users/user.model.js';

/**
 * What a courier needs to deliver a Shop order. Checked when the order is
 * placed: an order without it is paid for and then can't be booked.
 * Quick orders go by map location and don't use this.
 */
const PINCODE = /^[1-9]\d{5}$/;
const text = (v) => String(v ?? '').trim();

/** The 10-digit mobile number in `value` (spaces, +91 or a leading 0 removed), else ''. */
export function indianMobile(value) {
    const digits = String(value ?? '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
    return /^[6-9]\d{9}$/.test(digits) ? digits : '';
}

/** Names of the missing or wrong parts; empty when a courier can deliver there. */
export function courierAddressProblems(address, phone) {
    const a = address || {};
    return [
        !PINCODE.test(text(a.zipCode)) && 'pincode',
        ...['street', 'city', 'state'].map((key) => !text(a[key]) && key),
        !indianMobile(phone) && !indianMobile(a.phone) && 'phone',
    ].filter(Boolean);
}

const problemMessage = (missing) =>
    `Complete your delivery address for a Shop order. Missing or wrong: ${missing.join(', ')}.`;

/**
 * Refuses an address a courier can't use. Returns the phone the courier will
 * call: the one typed at checkout, else the address's, else the account's.
 */
export async function assertCourierAddress(address, { phone = '', userId = null } = {}) {
    let usable = indianMobile(phone) || indianMobile(address?.phone);
    if (!usable && userId) {
        const user = await User.findById(userId).select('phone').lean();
        usable = indianMobile(user?.phone);
    }
    const missing = courierAddressProblems(address, usable);
    if (missing.length) throw new ValidationError(problemMessage(missing), { missing });
    return usable;
}

/**
 * For price quotes, which run while the customer is still choosing: says what
 * is wrong without refusing. null when fine, or when no real address was sent
 * (apps may send only the map position).
 */
export async function courierAddressIssue(address, { userId = null } = {}) {
    if (!text(address?.street) && !text(address?.zipCode)) return null;
    try {
        await assertCourierAddress(address, { userId });
        return null;
    } catch (err) {
        if (!err.data?.missing) throw err;
        return { message: err.message, missing: err.data.missing };
    }
}
