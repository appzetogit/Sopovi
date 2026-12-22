import mongoose from 'mongoose';
import { Order } from '../../orders/models/order.model.js';
import { OrderTransaction } from '../../orders/models/orderTransaction.model.js';
import { Offer } from '../../admin/models/offer.model.js';
import { SellerWithdrawal } from '../models/sellerWithdrawal.model.js';
import { SubscriptionTransaction } from '../models/subscriptionTransaction.model.js';
import { computeSellerOrderShare, isSellerEarnedOrder } from '../../shared/sellerPayout.util.js';
import { logger } from '../../../../utils/logger.js';

const paise = (n) => Math.round((Number(n) || 0) * 100);

/**
 * Marks which of a store's orders have been paid out.
 *
 * A withdrawal is an amount, not a list of orders, so the money paid so far
 * (approved withdrawals and dues taken from the balance) is counted against
 * delivered orders, first delivered first. An order is settled once it is
 * covered in full, on the date of the payment that covered it.
 *
 * Worked out afresh each time, so undoing a payment also undoes its orders.
 */
export async function refreshSellerSettlement(sellerId) {
    const id = new mongoose.Types.ObjectId(String(sellerId));
    const [orders, offers, withdrawals, deductions] = await Promise.all([
        Order.find({ sellerId: id, orderStatus: { $nin: ['pending_payment'] }, transactionId: { $ne: null } })
            .populate('transactionId').lean(),
        Offer.find({ $or: [{ sellerScope: { $ne: 'selected' } }, { sellerId: id }, { sellerIds: id }] }).lean(),
        SellerWithdrawal.find({ sellerId: id, status: 'approved' }).select('amount processedAt updatedAt').lean(),
        SubscriptionTransaction.find({ sellerId: id, type: 'wallet_deduction' }).select('amount createdAt').lean(),
    ]);

    const payments = [
        ...withdrawals.map((w) => ({ at: w.processedAt || w.updatedAt, amount: paise(w.amount) })),
        ...deductions.map((d) => ({ at: d.createdAt, amount: paise(d.amount) })),
    ].sort((a, b) => a.at - b.at);
    const deliveredAt = (o) => o.deliveryState?.deliveredAt
        || (o.statusHistory || []).find((h) => h.to === 'delivered')?.at
        || o.createdAt;
    const earned = orders.filter((o) => o.transactionId?._id && isSellerEarnedOrder(o))
        .sort((a, b) => deliveredAt(a) - deliveredAt(b));

    const ops = [];
    const settled = [];
    let owed = 0;
    let paid = 0;
    let next = 0;
    let lastAt = null;
    for (const order of earned) {
        const tx = order.transactionId;
        owed += paise(computeSellerOrderShare(order, tx, offers, id));
        while (paid < owed && next < payments.length) {
            paid += payments[next].amount;
            lastAt = payments[next].at;
            next += 1;
        }
        if (paid < owed || !lastAt) break;
        settled.push(tx._id);
        if (!tx.settlement?.isSellerSettled || Number(tx.settlement.sellerSettledAt) !== Number(lastAt)) {
            ops.push({ updateOne: {
                filter: { _id: tx._id },
                update: { $set: { 'settlement.isSellerSettled': true, 'settlement.sellerSettledAt': lastAt } },
            } });
        }
    }
    if (ops.length) await OrderTransaction.bulkWrite(ops);
    await OrderTransaction.updateMany(
        { sellerId: id, 'settlement.isSellerSettled': true, _id: { $nin: settled } },
        { $set: { 'settlement.isSellerSettled': false }, $unset: { 'settlement.sellerSettledAt': 1 } },
    );
    return settled.length;
}

/** The payment itself is already saved; a failure here must not make it look undone. */
export async function refreshSellerSettlementSafely(sellerId) {
    try {
        return await refreshSellerSettlement(sellerId);
    } catch (err) {
        logger.error(`Order settlement refresh failed for seller ${sellerId}: ${err?.message || err}`);
        return null;
    }
}
