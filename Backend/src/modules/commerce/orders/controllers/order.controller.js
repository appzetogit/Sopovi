import { sendResponse } from '../../../../utils/response.js';
import { validateFulfilmentModeQuery } from '../../admin/validators/adminPanel.validator.js';
import { getShipmentLabelSeller } from '../services/courierBooking.service.js';
import { trackOrderShipmentSeller, trackOrderShipmentUser } from '../services/shipmentTracking.service.js';
import * as orderService from '../services/order.service.js';
import * as orderPaymentLedgerService from '../services/orderPaymentLedger.service.js';
import {
    validateCalculateOrderDto,
    validateCreateOrderDto,
    validateVerifyPaymentDto,
    validateCancelOrderDto,
    validateOrderStatusDto,
    validateAssignDeliveryDto,
    validateDispatchSettingsDto,
    validateOrderRatingsDto,
    validateCustomerRatingDto
} from '../validators/order.validator.js';

export async function calculateOrderController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const dto = validateCalculateOrderDto(req.body);
        const result = await orderService.calculateOrder(userId, { ...dto, deviceId: String(req.get('x-device-id') || '') });
        return sendResponse(res, 200, 'Pricing calculated', result);
    } catch (err) {
        next(err);
    }
}

export async function createOrderController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const dto = validateCreateOrderDto(req.body);
        const result = await orderService.createOrder(userId, { ...dto, deviceId: String(req.get('x-device-id') || '') });
        return sendResponse(res, 201, 'Order placed successfully', result);
    } catch (err) {
        next(err);
    }
}

export async function verifyPaymentController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const dto = validateVerifyPaymentDto(req.body);
        const result = await orderService.verifyPayment(userId, dto);
        return sendResponse(res, 200, 'Payment verified', result);
    } catch (err) {
        next(err);
    }
}

export async function abandonOnlinePaymentController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await orderService.abandonOnlinePaymentOrder(userId, orderId);
        return sendResponse(res, 200, 'Payment abandoned', result);
    } catch (err) {
        next(err);
    }
}

export async function listOrdersUserController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const result = await orderService.listOrdersUser(userId, req.query);
        return sendResponse(res, 200, 'Orders retrieved', result);
    } catch (err) {
        next(err);
    }
}

export async function getOrderByIdUserController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.getOrderById(orderId, { userId });
        return sendResponse(res, 200, 'Order retrieved', { order });
    } catch (err) {
        next(err);
    }
}

export async function getOrderDropOtpUserController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await orderService.getDropOtpUser(orderId, userId);
        return sendResponse(res, 200, 'Drop OTP retrieved', result);
    } catch (err) {
        next(err);
    }
}

/** Ledger rows from `order_payments` (append-only audit trail) */
export async function getOrderPaymentsUserController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await orderPaymentLedgerService.listOrderPaymentsForUser(orderId, userId);
        return sendResponse(res, 200, 'Payment history', result);
    } catch (err) {
        next(err);
    }
}

export async function cancelOrderController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const orderId = req.params.orderId;
        const dto = validateCancelOrderDto(req.body);
        const order = await orderService.cancelOrder(orderId, userId, dto.reason);
        return sendResponse(res, 200, 'Order cancelled', { order });
    } catch (err) {
        next(err);
    }
}

export async function submitOrderRatingsController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const orderId = req.params.orderId;
        const dto = validateOrderRatingsDto(req.body);
        const order = await orderService.submitOrderRatings(orderId, userId, dto);
        return sendResponse(res, 200, 'Ratings submitted successfully', { order });
    } catch (err) {
        next(err);
    }
}

export async function rateCustomerDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const dto = validateCustomerRatingDto(req.body);
        const result = await orderService.submitCustomerRating(
            req.params.orderId,
            deliveryPartnerId,
            dto
        );
        return sendResponse(res, 200, 'Customer rated successfully', result);
    } catch (err) {
        next(err);
    }
}

export async function updateOrderInstructionsController(req, res, next) {
    try {
        const userId = req.user?.userId;
        const orderId = req.params.orderId;
        const instructions = req.body.instructions;
        const order = await orderService.updateOrderInstructions(orderId, userId, instructions);
        return sendResponse(res, 200, 'Instructions updated successfully', { order });
    } catch (err) {
        next(err);
    }
}

/** Admin: Shop orders left waiting on their store for more than ?hours= (default 24). */
export async function listOrdersAwaitingStoreController(req, res, next) {
    try {
        const { listOrdersAwaitingStore } = await import('../services/shopOrderReminders.service.js');
        const result = await listOrdersAwaitingStore({ hours: req.query.hours });
        return sendResponse(res, 200, 'Orders waiting on a store', result);
    } catch (err) {
        next(err);
    }
}

export async function getDispatchSettingsController(req, res, next) {
    try {
        const result = await orderService.getDispatchSettings();
        return sendResponse(res, 200, 'Dispatch settings retrieved', result);
    } catch (err) {
        next(err);
    }
}

export async function updateDispatchSettingsController(req, res, next) {
    try {
        const adminId = req.user?.userId;
        const dto = validateDispatchSettingsDto(req.body);
        const result = await orderService.updateDispatchSettings(dto, adminId);
        return sendResponse(res, 200, 'Dispatch settings updated', result);
    } catch (err) {
        next(err);
    }
}

export async function listOrdersSellerController(req, res, next) {
    try {
        const sellerId = req.user?.userId;
        const result = await orderService.listOrdersSeller(sellerId, req.query);
        return sendResponse(res, 200, 'Orders retrieved', result);
    } catch (err) {
        next(err);
    }
}

export async function getOrderByIdSellerController(req, res, next) {
    try {
        const sellerId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.getOrderById(orderId, { sellerId });
        return sendResponse(res, 200, 'Order retrieved', { order });
    } catch (err) {
        next(err);
    }
}

export async function updateOrderStatusSellerController(req, res, next) {
    try {
        const sellerId = req.user?.userId;
        const orderId = req.params.orderId;
        const dto = validateOrderStatusDto(req.body);
        const order = await orderService.updateOrderStatusSeller(orderId, sellerId, dto.orderStatus, dto.note, { reason: dto.reason });
        return sendResponse(res, 200, 'Order status updated', { order });
    } catch (err) {
        next(err);
    }
}

export async function createOrderShipmentSellerController(req, res, next) {
    try {
        const sellerId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await orderService.createOrderShipmentSeller(orderId, sellerId, {
            weightGrams: req.body?.weightGrams,
            dimensions: req.body?.dimensions,
        });
        return sendResponse(res, 200, 'Shipment created successfully', result);
    } catch (err) {
        next(err);
    }
}

/** POST /seller/orders/:orderId/shipment/label: the label again; never books anything. */
export async function shipmentLabelSellerController(req, res, next) {
    try {
        const refresh = req.body?.refresh === true || req.body?.refresh === 'true';
        const result = await getShipmentLabelSeller(req.params.orderId, req.user?.userId, { refresh });
        return sendResponse(res, 200, 'Label ready', result);
    } catch (err) {
        next(err);
    }
}

export async function trackOrderShipmentSellerController(req, res, next) {
    try {
        const sellerId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await trackOrderShipmentSeller(orderId, sellerId);
        return sendResponse(res, 200, 'Shipment tracking retrieved', result);
    } catch (err) {
        next(err);
    }
}

/** GET /orders/:orderId/shipment/track: the customer's courier, status and scans. */
export async function trackOrderShipmentUserController(req, res, next) {
    try {
        const result = await trackOrderShipmentUser(req.params.orderId, req.user?.userId);
        return sendResponse(res, 200, 'Shipment tracking retrieved', result);
    } catch (err) {
        next(err);
    }
}

export async function listOrdersAvailableDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const result = await orderService.listOrdersAvailableDelivery(deliveryPartnerId, req.query);
        return sendResponse(res, 200, 'Orders retrieved', result);
    } catch (err) {
        next(err);
    }
}

export async function acceptOrderDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.acceptOrderDelivery(orderId, deliveryPartnerId);
        return sendResponse(res, 200, 'Order accepted', { order });
    } catch (err) {
        next(err);
    }
}

export async function rejectOrderDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.rejectOrderDelivery(orderId, deliveryPartnerId);
        return sendResponse(res, 200, 'Order rejected', { order });
    } catch (err) {
        next(err);
    }
}

export async function confirmReachedPickupDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.confirmReachedPickupDelivery(orderId, deliveryPartnerId);
        return sendResponse(res, 200, 'Reached pickup confirmed', { order });
    } catch (err) {
        next(err);
    }
}

export async function confirmPickupDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const { billImageUrl, otp } = req.body;
        const order = await orderService.confirmPickupDelivery(orderId, deliveryPartnerId, billImageUrl, otp);
        return sendResponse(res, 200, 'Pickup confirmed', { order });
    } catch (err) {
        next(err);
    }
}

export async function confirmReachedDropDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.confirmReachedDropDelivery(orderId, deliveryPartnerId);
        return sendResponse(res, 200, 'Reached drop confirmed', { order });
    } catch (err) {
        next(err);
    }
}

export async function verifyDropOtpDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const { otp } = req.body;
        const result = await orderService.verifyDropOtpDelivery(orderId, deliveryPartnerId, otp);
        return sendResponse(res, 200, 'OTP verified', { order: result.order });
    } catch (err) {
        next(err);
    }
}

export async function uploadDeliveryPhotosController(req, res, next) {
    try {
        const photos = await orderService.saveDeliveryPhotos(req.params.orderId, req.user?.userId, req.files || []);
        return sendResponse(res, 200, 'Delivery photos saved', { photos });
    } catch (err) {
        next(err);
    }
}

export async function completeDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.completeDelivery(orderId, deliveryPartnerId, req.body || {});
        return sendResponse(res, 200, 'Delivery completed', { order });
    } catch (err) {
        next(err);
    }
}

export async function updateOrderStatusDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const dto = validateOrderStatusDto(req.body);
        const order = await orderService.updateOrderStatusDelivery(orderId, deliveryPartnerId, dto.orderStatus);
        return sendResponse(res, 200, 'Order status updated', { order });
    } catch (err) {
        next(err);
    }
}

export async function getCurrentTripDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orders = await orderService.listActiveOrdersDelivery(deliveryPartnerId);
        // activeOrder stays for rider apps that show one order at a time.
        return sendResponse(res, 200, 'Current trip retrieved', { activeOrder: orders[0] || null, activeOrders: orders });
    } catch (err) {
        next(err);
    }
}

export async function createCollectQrController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const customerInfo = req.body || {};
        const result = await orderService.createCollectQr(orderId, deliveryPartnerId, customerInfo);
        return sendResponse(res, 200, 'QR created', result);
    } catch (err) {
        next(err);
    }
}

export async function getOrderByIdDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.getOrderById(orderId, { deliveryPartnerId });
        return sendResponse(res, 200, 'Order retrieved', { order });
    } catch (err) {
        next(err);
    }
}


export async function getPaymentStatusController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await orderService.getPaymentStatus(orderId, deliveryPartnerId);
        return sendResponse(res, 200, 'Payment status retrieved', result);
    } catch (err) {
        next(err);
    }
}

export async function switchToCashController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await orderService.switchToCash(orderId, deliveryPartnerId);
        return sendResponse(res, 200, 'Switched to cash collection', result);
    } catch (err) {
        next(err);
    }
}


export async function listOrdersAdminController(req, res, next) {
    try {
        const fulfilmentMode = validateFulfilmentModeQuery(req.query);
        const result = await orderService.listOrdersAdmin({ ...req.query, fulfilmentMode });
        return sendResponse(res, 200, 'Orders retrieved', result);
    } catch (err) {
        next(err);
    }
}

export async function getOrderByIdAdminController(req, res, next) {
    try {
        const orderId = req.params.orderId;
        const order = await orderService.getOrderById(orderId, { admin: true });
        return sendResponse(res, 200, 'Order retrieved', { order });
    } catch (err) {
        next(err);
    }
}

export async function assignDeliveryPartnerController(req, res, next) {
    try {
        const adminId = req.user?.userId;
        const orderId = req.params.orderId;
        const dto = validateAssignDeliveryDto(req.body);
        const order = await orderService.assignDeliveryPartnerAdmin(orderId, dto.deliveryPartnerId, adminId);
        return sendResponse(res, 200, 'Delivery partner assigned', { order });
    } catch (err) {
        next(err);
    }
}

export async function deleteOrderAdminController(req, res, next) {
    try {
        const adminId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await orderService.deleteOrderAdmin(orderId, adminId);
        return sendResponse(res, 200, 'Order deleted successfully', result);
    } catch (err) {
        next(err);
    }
}

export async function resendDeliveryNotificationSellerController(req, res, next) {
    try {
        const sellerId = req.user?.userId;
        const orderId = req.params.orderId;
        const result = await orderService.resendDeliveryNotificationSeller(orderId, sellerId);
        return sendResponse(res, 200, 'Notification resent successfully', result);
    } catch (err) {
        next(err);
    }
}

export async function resendDeliveryNotificationAdminController(req, res, next) {
    try {
        const orderId = req.params.orderId;
        const result = await orderService.resendDeliveryNotificationAdmin(orderId);
        return sendResponse(res, 200, 'Notification resent successfully', result);
    } catch (err) {
        next(err);
    }
}

export async function acceptOrderAdminController(req, res, next) {
    try {
        const adminId = req.user?.userId;
        const orderId = req.params.orderId;
        const order = await orderService.updateOrderStatusAdmin(orderId, 'confirmed', 'Order accepted by admin', adminId);
        return sendResponse(res, 200, 'Order accepted by admin', { order });
    } catch (err) {
        next(err);
    }
}

export async function rejectOrderAdminController(req, res, next) {
    try {
        const adminId = req.user?.userId;
        const orderId = req.params.orderId;
        const { reason } = req.body;
        const order = await orderService.updateOrderStatusAdmin(orderId, 'cancelled_by_admin', reason || 'Order rejected by admin', adminId);
        return sendResponse(res, 200, 'Order rejected by admin', { order });
    } catch (err) {
        next(err);
    }
}

export async function markOrderDeliveredAdminController(req, res, next) {
    try {
        const adminId = req.user?.userId;
        const orderId = req.params.orderId;
        const { note } = req.body || {};
        const order = await orderService.markOrderDeliveredAdmin(orderId, adminId, note);
        return sendResponse(res, 200, 'Order marked as delivered', { order });
    } catch (err) {
        next(err);
    }
}

export async function processRefundAdminController(req, res, next) {
    try {
        const adminId = req.user?.userId;
        const orderId = req.params.orderId;
        const amount = req.body?.amount ?? req.body?.refundAmount;
        const result = await orderService.processRefundAdmin(orderId, amount, adminId);
        return sendResponse(res, 200, 'Refund processed successfully', result);
    } catch (err) {
        next(err);
    }
}

export async function getOrderRouteDeliveryController(req, res, next) {
    try {
        const deliveryPartnerId = req.user?.userId;
        const result = await orderService.getOrderRouteForDelivery(
            req.params.orderId,
            deliveryPartnerId,
            req.query || {}
        );
        return sendResponse(res, 200, 'Route fetched', result);
    } catch (err) {
        next(err);
    }
}

export async function getOrderRouteUserController(req, res, next) {
    try {
        const result = await orderService.getOrderRouteForUser(
            req.params.orderId,
            req.user?.userId,
            req.query || {}
        );
        return sendResponse(res, 200, 'Route fetched', result);
    } catch (err) {
        next(err);
    }
}


// ----- Seller tax invoice + shipping label (services/orderInvoice.service.js) -----
export async function generateInvoiceSellerController(req, res, next) {
    try {
        const { generateSellerInvoice } = await import('../services/orderInvoice.service.js');
        const { invoice, created } = await generateSellerInvoice(req.params.orderId, req.user?.userId, req.body || {});
        return sendResponse(res, created ? 201 : 200, created ? 'Invoice generated' : 'Invoice updated', { invoice });
    } catch (err) {
        next(err);
    }
}

export async function getInvoiceSellerController(req, res, next) {
    try {
        const { getSellerInvoice } = await import('../services/orderInvoice.service.js');
        const invoice = await getSellerInvoice(req.params.orderId, req.user?.userId);
        return sendResponse(res, 200, 'Invoice retrieved', { invoice });
    } catch (err) {
        next(err);
    }
}

async function sendInvoicePdf(req, res, invoice) {
    const { renderInvoicePdf } = await import('../services/orderInvoicePdf.js');
    return sendPdf(req, res, await renderInvoicePdf(invoice), `invoice-${invoice.invoiceNumber}-${invoice.orderNumber}.pdf`);
}

function sendPdf(req, res, pdf, fileName) {
    const name = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
    const disposition = String(req.query.download || '') === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${name}"`);
    res.setHeader('Content-Length', pdf.length);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).end(pdf);
}

export async function getInvoicePdfSellerController(req, res, next) {
    try {
        const { getSellerInvoice } = await import('../services/orderInvoice.service.js');
        const invoice = await getSellerInvoice(req.params.orderId, req.user?.userId, { countDownload: true });
        return await sendInvoicePdf(req, res, invoice);
    } catch (err) {
        next(err);
    }
}

/** The Sopovi label of a booked courier parcel, as a PDF. */
const parcelLabelPdf = (sellerOf) => async (req, res, next) => {
    try {
        const { getParcelLabelPdf } = await import('../services/orderInvoice.service.js');
        const { pdf, orderNumber } = await getParcelLabelPdf(req.params.orderId, sellerOf(req));
        return sendPdf(req, res, pdf, `label-${orderNumber}.pdf`);
    } catch (err) {
        next(err);
    }
};
export const getParcelLabelPdfSellerController = parcelLabelPdf((req) => String(req.user?.userId));
export const getParcelLabelPdfAdminController = parcelLabelPdf(() => null);

/** Many labels in one PDF. What could not be printed is named in the X-Label-* headers. */
const bulkLabelsPdf = (sellerOf) => async (req, res, next) => {
    try {
        const { bulkLabelsPdf: build } = await import('../services/orderBulk.service.js');
        const { pdf, printed, skipped } = await build(req.body, sellerOf(req));
        res.setHeader('X-Label-Count', printed);
        res.setHeader('X-Label-Skipped', skipped.map((s) => `${s.orderNumber}:${s.reason}`).join(','));
        res.setHeader('Access-Control-Expose-Headers', 'X-Label-Count, X-Label-Skipped');
        return sendPdf(req, res, pdf, `labels-${printed}.pdf`);
    } catch (err) {
        next(err);
    }
};
export const bulkLabelsPdfSellerController = bulkLabelsPdf((req) => String(req.user?.userId));
export const bulkLabelsPdfAdminController = bulkLabelsPdf(() => null);

/** Chosen orders, or a date range, as an Excel file. */
const exportOrders = (sellerOf) => async (req, res, next) => {
    try {
        const { exportOrdersExcel } = await import('../services/orderBulk.service.js');
        const { file, count, truncated } = await exportOrdersExcel(req.body, sellerOf(req));
        res.setHeader('X-Order-Count', count);
        res.setHeader('X-Order-Truncated', truncated ? '1' : '0');
        res.setHeader('Access-Control-Expose-Headers', 'X-Order-Count, X-Order-Truncated');
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="orders.xlsx"');
        res.setHeader('Cache-Control', 'private, no-store');
        return res.status(200).end(file);
    } catch (err) {
        next(err);
    }
};
export const exportOrdersSellerController = exportOrders((req) => String(req.user?.userId));
export const exportOrdersAdminController = exportOrders(() => null);

// ----- Admin: the same invoice on any order -----
export async function getInvoiceAdminController(req, res, next) {
    try {
        const { getAdminInvoice } = await import('../services/orderInvoice.service.js');
        const invoice = await getAdminInvoice(req.params.orderId);
        return sendResponse(res, 200, 'Invoice retrieved', { invoice });
    } catch (err) {
        next(err);
    }
}

export async function getInvoicePdfAdminController(req, res, next) {
    try {
        const { getAdminInvoice } = await import('../services/orderInvoice.service.js');
        // Admin views are not counted as the seller's downloads.
        const invoice = await getAdminInvoice(req.params.orderId);
        return await sendInvoicePdf(req, res, invoice);
    } catch (err) {
        next(err);
    }
}

// A whole day's invoices (orders placed that day, IST).
export async function getDayInvoiceSummaryAdminController(req, res, next) {
    try {
        const { getDayInvoiceSummary } = await import('../services/orderInvoice.service.js');
        return sendResponse(res, 200, 'Invoice counts retrieved', await getDayInvoiceSummary(req.query));
    } catch (err) {
        next(err);
    }
}

export async function generateDayInvoicesAdminController(req, res, next) {
    try {
        const { generateDayInvoices } = await import('../services/orderInvoice.service.js');
        return sendResponse(res, 200, 'Invoices generated', await generateDayInvoices(req.body || {}, req.user?.userId));
    } catch (err) {
        next(err);
    }
}

export async function getDayInvoicesPdfAdminController(req, res, next) {
    try {
        const { getDayInvoices } = await import('../services/orderInvoice.service.js');
        const { renderInvoicesPdf } = await import('../services/orderInvoicePdf.js');
        const { date, part, invoices } = await getDayInvoices(req.query);
        const pdf = await renderInvoicesPdf(invoices, { title: `Invoices ${date}` });
        return sendPdf(req, res, pdf, `invoices-${date}${part > 1 ? `-part-${part}` : ''}.pdf`);
    } catch (err) {
        next(err);
    }
}

export async function generateInvoiceAdminController(req, res, next) {
    try {
        const { generateAdminInvoice } = await import('../services/orderInvoice.service.js');
        const { invoice, created } = await generateAdminInvoice(req.params.orderId, req.user?.userId);
        return sendResponse(res, created ? 201 : 200, created ? 'Invoice generated' : 'Invoice already exists', { invoice });
    } catch (err) {
        next(err);
    }
}
