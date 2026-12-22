import { sendResponse, sendError } from '../../../../utils/response.js';
import { SellerWithdrawal } from '../models/sellerWithdrawal.model.js';
import { requestSellerWithdrawal } from '../services/sellerWithdrawal.service.js';

export const createWithdrawalRequestController = async (req, res, next) => {
    try {
        const sellerId = req.user?.userId;
        if (!sellerId) return sendError(res, 401, 'Store authentication required');

        const withdrawal = await requestSellerWithdrawal(sellerId, req.body || {});

        return sendResponse(res, 201, 'Withdrawal request submitted successfully', withdrawal);
    } catch (error) {
        next(error);
    }
};

export const listMyWithdrawalsController = async (req, res, next) => {
    try {
        const sellerId = req.user?.userId;
        if (!sellerId) return sendError(res, 401, 'Store authentication required');

        const withdrawals = await SellerWithdrawal.find({ sellerId })
            .sort({ createdAt: -1 })
            .lean();

        return sendResponse(res, 200, 'Withdrawals fetched successfully', withdrawals);
    } catch (error) {
        next(error);
    }
};
