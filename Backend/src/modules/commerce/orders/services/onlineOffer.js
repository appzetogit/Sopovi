import { onlinePaymentsEnabled } from '../../../../core/payments/paymentSwitches.js';
import { isRazorpayConfigured } from '../helpers/razorpay.helper.js';

/**
 * OfferOnline: rupees off the bill when the customer pays online.
 *
 * The admin sets the amount and minimum order in the fee settings. It comes off
 * the final amount to pay, once per checkout, and Sopovi pays for it: item
 * prices, GST, the platform fee, commission and the seller's payout stay as
 * they are. Cash and wallet orders never get it.
 */

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Razorpay needs something to charge, so the offer always leaves this much to pay. */
const MIN_PAYABLE = 1;

export const isOnlineMethod = (method) => ['razorpay', 'card', 'upi'].includes(String(method || '').toLowerCase());

/**
 * `goods` is the items total after the coupon (what the minimum order is
 * checked against); `payable` is the bill before the offer and before coins.
 *
 * `OfferOnline` is what comes off this bill with this payment method.
 * `onlineOffer` describes the offer whatever the method, so checkout can show
 * it before the customer picks one; null when there is none to show.
 */
export async function quoteOnlineOffer(feeSettings, { paymentMethod, goods = 0, payable = 0 } = {}) {
    const amount = round2(feeSettings?.onlineOfferAmount);
    if (!(amount > 0) || !isRazorpayConfigured() || !(await onlinePaymentsEnabled())) {
        return { OfferOnline: 0, onlineOffer: null };
    }
    const minOrderValue = round2(feeSettings?.onlineOfferMinOrder);
    const short = round2(minOrderValue - goods);
    const discount = short > 0 ? 0 : round2(Math.max(0, Math.min(amount, payable - MIN_PAYABLE)));
    const eligible = discount > 0;
    return {
        OfferOnline: eligible && isOnlineMethod(paymentMethod) ? discount : 0,
        onlineOffer: {
            title: `₹${amount} off when you pay online`,
            amount,
            minOrderValue,
            paymentMethods: ['razorpay'],
            eligible,
            reason: short > 0 ? `Add ₹${short} more to get ₹${amount} off when you pay online.` : '',
            discount,
        },
    };
}

/** Refuses to charge more than the customer was shown: the offer they saw ended or got smaller. */
export function assertOnlineOfferUnchanged(shown, actual) {
    const seen = Number(shown);
    if (!Number.isFinite(seen) || seen <= round2(actual) + 0.001) return;
    throw Object.assign(new Error('The online payment offer has changed. Please check the new total and try again.'), {
        name: 'ConflictError',
        statusCode: 409,
        data: { reason: 'online_offer_changed', OfferOnline: round2(actual) },
    });
}
