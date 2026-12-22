import { ValidationError } from '../../../../../core/auth/errors.js';

/**
 * Checks shared by the real couriers before a parcel is booked. A courier sent
 * a made-up phone or pincode goes to the wrong place, so a missing one is an
 * error the store can act on, never a default.
 */
export const phone10 = (v) => {
    const digits = String(v || '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : '';
};
const validPhone = (v) => /^[6-9]\d{9}$/.test(phone10(v));
const validPin = (v) => /^[1-9]\d{5}$/.test(String(v || '').trim());
const text = (v) => String(v || '').trim();

const missingFrom = (a) => [
    !a.address && 'address',
    !a.city && 'city',
    !a.state && 'state',
    !validPin(a.pincode) && 'pincode',
    !validPhone(a.phone) && 'phone number',
].filter(Boolean);

/**
 * Where the parcel is collected: the order's own store. `fallback` (the pickup
 * address in the courier settings) is used only when the caller names no store.
 */
export function resolvePickup(o, fallback = {}) {
    const s = o.sellerAddress;
    const pickup = s
        ? {
            name: text(o.sellerName),
            phone: phone10(o.sellerPhone),
            address: [s.addressLine1, s.addressLine2].map(text).filter(Boolean).join(', '),
            city: text(s.city),
            state: text(s.state),
            pincode: text(o.originPincode || o.sellerPincode),
        }
        : {
            name: text(fallback.name),
            phone: phone10(fallback.phone),
            address: text(fallback.address),
            city: text(fallback.city),
            state: text(fallback.state),
            pincode: text(o.originPincode || fallback.pincode),
        };
    const missing = missingFrom(pickup);
    if (missing.length) {
        throw new ValidationError(`Complete the store's pickup details before booking a courier. Missing or wrong: ${missing.join(', ')}.`);
    }
    return pickup;
}

/** Where the parcel goes: the customer's delivery address. */
export function resolveDestination(o) {
    const a = o.deliveryAddress || {};
    const dest = {
        name: text(o.customerName || a.fullName || a.name) || 'Customer',
        phone: phone10(o.customerPhone) || phone10(a.phone),
        address: [a.street, a.additionalDetails].map(text).filter(Boolean).join(', '),
        city: text(a.city),
        state: text(a.state),
        pincode: text(a.zipCode || o.destPincode),
    };
    const missing = missingFrom(dest);
    if (missing.length) {
        throw new ValidationError(`The customer's delivery details are not complete. Missing or wrong: ${missing.join(', ')}.`);
    }
    return dest;
}

/**
 * What the courier must collect and what the parcel is worth. `codAmount` is
 * the order's amount due (tax, delivery and coupon included), not the item
 * subtotal.
 */
export function resolveAmounts(o, itemsValue) {
    const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const total = round2(o.orderTotal ?? (Number(o.subTotal) || itemsValue));
    const isCash = String(o.paymentMethod || '').toLowerCase() === 'cash';
    const cod = round2(o.codAmount ?? (isCash ? total : 0));
    return { total, cod, isCod: cod > 0 };
}
