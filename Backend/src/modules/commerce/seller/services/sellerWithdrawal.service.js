import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { logger } from '../../../../utils/logger.js';
import { SellerWallet } from '../models/sellerWallet.model.js';
import { SellerWithdrawal } from '../models/sellerWithdrawal.model.js';
import { getSellerFinance } from './sellerFinance.service.js';

const rupees = (n) => `₹${n.toLocaleString('en-IN')}`;

/** The store's withdrawal counter, creating its wallet row the first time. */
async function readWithdrawalSeq(sellerId) {
    await SellerWallet.updateOne({ sellerId }, { $setOnInsert: { withdrawalSeq: 0 } }, { upsert: true })
        // Two first-ever requests can both try to create the row; one is enough.
        .catch((err) => { if (err?.code !== 11000) throw err; });
    const row = await SellerWallet.findOne({ sellerId }).select('withdrawalSeq').lean();
    return row?.withdrawalSeq ?? null;
}

/**
 * Asks for a payout of `amount` from the store's balance.
 *
 * The balance is worked out from orders and past withdrawals, so checking it and
 * saving the request are separate steps. The counter ties them together: it is
 * read BEFORE the balance and moved on only if it is still the same after the
 * request is saved. Of two requests made at once only one can move it, and the
 * other is taken back, so the same money cannot be asked for twice.
 */
export async function requestSellerWithdrawal(sellerId, { amount: rawAmount, bankDetails } = {}) {
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError('Invalid withdrawal amount');
    const id = new mongoose.Types.ObjectId(String(sellerId));

    const seq = await readWithdrawalSeq(id);

    const finance = await getSellerFinance(sellerId);
    const lockedAmount = Math.max(0, Number(finance?.subscription?.lockedAmount || 0));
    const lockedMonths = String(finance?.subscription?.lockedMonths || '');
    const netAvailable = Math.max(0, Number(finance?.wallet?.netAvailable ?? finance?.currentCycle?.netAvailable ?? 0));
    if (amount > netAvailable) {
        throw new ValidationError(
            lockedAmount > 0
                ? `Withdrawal restricted. ${rupees(lockedAmount)} is locked against subscription dues${lockedMonths ? ` for ${lockedMonths}` : ''}. Available to withdraw: ${rupees(netAvailable)}`
                : `Insufficient balance. Available to withdraw: ${rupees(netAvailable)}`,
        );
    }

    const withdrawal = await SellerWithdrawal.create({ sellerId: id, amount, bankDetails, status: 'pending' });
    const takeBack = () => SellerWithdrawal.deleteOne({ _id: withdrawal._id });

    let claimed;
    try {
        // `null` also matches a wallet row from before the counter existed.
        claimed = await SellerWallet.updateOne({ sellerId: id, withdrawalSeq: seq }, { $inc: { withdrawalSeq: 1 } });
    } catch (err) {
        await takeBack().catch((e) => logger.error(`Withdrawal ${withdrawal._id} could not be taken back: ${e?.message || e}`));
        throw err;
    }
    if (claimed.modifiedCount !== 1) {
        await takeBack();
        throw new ValidationError('Another withdrawal was made at the same time. Check your balance and try again.');
    }
    return withdrawal;
}
