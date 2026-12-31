/**
 * The code a store tells its rider when handing over a Quick order. The store
 * (and admin) sees it on the order once a rider is assigned; the rider enters
 * it to confirm the pickup. Off until an admin turns on `requirePickupOtp`.
 */
import crypto from 'node:crypto';
import { ValidationError } from '../../../../core/auth/errors.js';
import { BusinessSettings } from '../../admin/models/businessSettings.model.js';
import { Order } from '../models/order.model.js';

const MAX_WRONG = 5;
const NO_CODE = { pickupOtp: { $in: [null, ''] } };
const BEFORE_PICKUP = ['created', 'confirmed', 'preparing', 'ready_for_pickup', 'reached_pickup'];

export async function pickupOtpRequired() {
    const doc = await BusinessSettings.findOne().select('requirePickupOtp').lean();
    return doc?.requirePickupOtp === true;
}

export const pickupOtpAppliesTo = async (order) => order?.fulfilmentMode !== 'standard' && (await pickupOtpRequired());

/** For the store and admin: { required, code }; the code is null until a rider is assigned and after the pickup. */
export async function pickupOtpForStore(order) {
    if (!(await pickupOtpAppliesTo(order))) return { required: false, code: null };
    if (!order.dispatch?.deliveryPartnerId || !BEFORE_PICKUP.includes(order.orderStatus)) return { required: true, code: null };
    await Order.updateOne(
        { _id: order._id, ...NO_CODE },
        { $set: { pickupOtp: String(crypto.randomInt(1000, 10000)), pickupOtpWrong: 0 } },
        { timestamps: false },
    );
    const saved = await Order.findById(order._id).select('+pickupOtp').lean();
    return { required: true, code: saved?.pickupOtp || null };
}

/** Refuses a pickup without the store's code. Five wrong tries end the code; the store then sees a new one. */
export async function assertPickupOtp(order, otp) {
    if (!(await pickupOtpAppliesTo(order))) return;
    const given = String(otp ?? '').trim();
    if (!given) throw new ValidationError('Enter the pickup code shown on the store\'s order screen.', { code: 'PICKUP_OTP_REQUIRED' });
    // Counted before it is compared, so tries sent together can't pass the limit.
    const saved = await Order.findOneAndUpdate(
        { _id: order._id, pickupOtp: { $nin: [null, ''] } },
        { $inc: { pickupOtpWrong: 1 } },
        { new: true, timestamps: false },
    ).select('+pickupOtp +pickupOtpWrong').lean();
    if (!saved) throw new ValidationError('Ask the store to open this order again to see the pickup code.', { code: 'PICKUP_OTP_NOT_READY' });
    if (saved.pickupOtpWrong <= MAX_WRONG && saved.pickupOtp === given) return;
    if (saved.pickupOtpWrong >= MAX_WRONG) {
        await Order.updateOne({ _id: order._id, pickupOtp: saved.pickupOtp }, { $set: { pickupOtp: '', pickupOtpWrong: 0 } }, { timestamps: false });
        throw new ValidationError('Too many wrong codes. Ask the store to open this order again for a new code.', { code: 'PICKUP_OTP_NOT_READY' });
    }
    throw new ValidationError('Wrong pickup code. Please check it with the store.', { code: 'PICKUP_OTP_WRONG' });
}
