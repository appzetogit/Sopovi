import mongoose from 'mongoose';
import { sendError } from '../../utils/response.js';
import { getAuditContext, restoreAuditContext } from '../audit/auditContext.js';
import { isOutOfScope, setRequestScope } from './adminScope.js';

// Opening a record outside your zone/pincode/category access by id answers 403
// (the list filter alone would only make it look missing).

const HEX = '([0-9a-fA-F]{24})';
const byId = (id) => ({ _id: new mongoose.Types.ObjectId(id) });
const orderFilter = (id) => (/^[0-9a-fA-F]{24}$/.test(id) ? byId(id) : { orderId: id });

const model = (path, name) => async () => (await import(path))[name];
const Seller = model('../../modules/commerce/seller/models/seller.model.js', 'Seller');
const Rider = model('../../modules/commerce/delivery/models/deliveryPartner.model.js', 'DeliveryPartner');
const Order = model('../../modules/commerce/orders/models/order.model.js', 'Order');
const Product = model('../../modules/commerce/admin/models/product.model.js', 'Product');
const ReturnRequest = model('../../modules/commerce/orders/models/returnRequest.model.js', 'ReturnRequest');
const SellerWithdrawal = model('../../modules/commerce/seller/models/sellerWithdrawal.model.js', 'SellerWithdrawal');
const DeliveryWithdrawal = model('../../modules/commerce/delivery/models/deliveryWithdrawal.model.js', 'DeliveryWithdrawal');

// [path pattern, model, kind, filter from the captured id]
const RULES = [
    [new RegExp(`^/(?:sellers|kyc/sellers|seller-subscriptions/sellers)/${HEX}(?:/|$)`), Seller, 'seller', byId],
    [new RegExp(`^/delivery/withdrawals/${HEX}(?:/|$)`), DeliveryWithdrawal, 'riderOwned', byId],
    [new RegExp(`^/(?:delivery|kyc/riders)/${HEX}(?:/|$)`), Rider, 'rider', byId],
    [/^\/(?:delivery\/)?(?:orders|shipments)\/([^/]+)(?:\/|$)/, Order, 'order', orderFilter],
    [new RegExp(`^/products/${HEX}(?:/|$)`), Product, 'product', byId],
    [new RegExp(`^/returns/${HEX}(?:/|$)`), ReturnRequest, 'sellerOwned', byId],
    [new RegExp(`^/withdrawals/${HEX}(?:/|$)`), SellerWithdrawal, 'sellerOwned', byId],
];

export const scopeGuard = (req, res, next) => restoreAuditContext(req, res, () => checkScope(req, res, next));

const checkScope = async (req, res, next) => {
    try {
        const ctx = getAuditContext();
        if (ctx && !('scope' in ctx) && req.adminAccess) setRequestScope(req.adminAccess);
        if (!ctx?.scope) return next();
        for (const [pattern, load, kind, filterFor] of RULES) {
            const m = pattern.exec(req.path);
            if (!m) continue;
            if (await isOutOfScope(await load(), kind, filterFor(m[1]))) {
                return sendError(res, 403, 'This record is outside your zone or category access');
            }
            break;
        }
        return next();
    } catch (error) {
        return next(error);
    }
};
