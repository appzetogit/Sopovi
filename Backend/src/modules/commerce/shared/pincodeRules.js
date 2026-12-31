import mongoose from 'mongoose';
import { ValidationError } from '../../../core/auth/errors.js';
import { User } from '../../../core/users/user.model.js';
import { SKIP } from '../../../core/scope/adminScope.js';
import { getPaymentSwitches } from '../../../core/payments/paymentSwitches.js';
import { BusinessSettings } from '../admin/models/businessSettings.model.js';
import { PincodeRule } from '../admin/models/pincodeRule.model.js';

/**
 * Pincode and customer rules set by the admin: which services run at a pincode,
 * which stores deliver there, and who may pay on delivery. Checkout, price
 * quotes, listings and the storefront's service choice all ask here.
 */

export const isPincode = (v) => /^[1-9]\d{5}$/.test(String(v ?? '').trim());

/** Paid at the door: cash, or the rider's QR. */
export const paysOnDelivery = (method) => ['cash', 'cod', 'razorpay_qr'].includes(String(method || '').toLowerCase());

export async function unlistedPincodesAllowed() {
    const doc = await BusinessSettings.findOne().select('unlistedPincodes').lean();
    return doc?.unlistedPincodes !== 'blocked';
}

/** { quick, shop, cod, sellerIds: null (all stores) | [ids] } for a pincode, listed or not. */
export async function pincodeService(pincode) {
    const pin = String(pincode ?? '').trim();
    const rule = isPincode(pin) ? await PincodeRule.findOne({ pincode: pin }).setOptions(SKIP).lean() : null;
    if (!rule) {
        const on = await unlistedPincodesAllowed();
        return { listed: false, quick: on, shop: on, cod: on, sellerIds: null };
    }
    return {
        listed: true,
        quick: rule.quick !== false,
        shop: rule.shop !== false,
        cod: rule.cod !== false,
        sellerIds: rule.sellerIds?.length ? rule.sellerIds.map(String) : null,
    };
}

/** Why these stores can't deliver to the pincode in this mode; '' when they can. */
export async function pincodeRefusal({ pincode, fulfilmentMode, sellerIds = [] }) {
    const s = await pincodeService(pincode);
    const quick = fulfilmentMode !== 'standard';
    if (!(quick ? s.quick : s.shop)) {
        if (!isPincode(pincode)) return 'Add the pincode to your delivery address.';
        return quick
            ? 'Quick delivery is not available at this pincode.'
            : 'Delivery is not available at this pincode.';
    }
    if (s.sellerIds && sellerIds.some((id) => id && !s.sellerIds.includes(String(id)))) {
        return sellerIds.length > 1
            ? 'One of the stores in your cart does not deliver to this pincode.'
            : 'This store does not deliver to this pincode.';
    }
    return '';
}

export async function assertPincodeServed(args) {
    const message = await pincodeRefusal(args);
    if (message) throw new ValidationError(message, { code: 'PINCODE_NOT_SERVED' });
}

/** Why this customer can't pay on delivery at this pincode; '' when they can. */
export async function codRefusal({ userId = null, pincode = '' } = {}) {
    if (!(await getPaymentSwitches()).cashOnDelivery) return 'Cash on Delivery is not available right now. Please pay online.';
    if (userId && mongoose.isValidObjectId(userId)) {
        const user = await User.findById(userId).select('codBlocked').lean();
        // Not told why: the reason is the admin's note.
        if (user?.codBlocked) return 'Cash on Delivery is not available for your account. Please pay online.';
    }
    if (isPincode(pincode) && !(await pincodeService(pincode)).cod) {
        return 'Cash on Delivery is not available at this pincode. Please pay online.';
    }
    return '';
}

export async function assertCodAllowed({ paymentMethod, ...who }) {
    if (!paysOnDelivery(paymentMethod)) return;
    const message = await codRefusal(who);
    if (message) throw new ValidationError(message, { code: 'COD_NOT_AVAILABLE' });
}

/** For quotes, which tell and don't refuse: { serviceIssue, cod }. */
export async function serviceNotes({ userId, pincode, fulfilmentMode, sellerIds }) {
    const [service, cod] = await Promise.all([
        isPincode(pincode) ? pincodeRefusal({ pincode, fulfilmentMode, sellerIds }) : '',
        codRefusal({ userId, pincode }),
    ]);
    return { serviceIssue: service ? { message: service } : null, cod: { available: !cod, message: cod } };
}

/** Narrows a seller filter to the stores that deliver to `pincode`. Without a pincode nothing changes. */
export async function limitSellersToPincode(filter, pincode, fulfilmentMode) {
    if (!isPincode(pincode)) return filter;
    const s = await pincodeService(pincode);
    const off = fulfilmentMode === 'standard' ? !s.shop : fulfilmentMode === 'quick' ? !s.quick : !s.shop && !s.quick;
    if (off) filter.$and = [...(filter.$and || []), { _id: { $in: [] } }];
    else if (s.sellerIds) filter.$and = [...(filter.$and || []), { _id: { $in: s.sellerIds.map((id) => new mongoose.Types.ObjectId(id)) } }];
    return filter;
}
