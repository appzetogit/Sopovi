import { getDeliveryEstimate } from '../services/deliveryEstimate.service.js';
import { sendResponse, sendError } from '../../../../utils/response.js';

/** GET /catalog/delivery-estimate?pincode=560001&fulfilmentMode=standard[&cod=1][&sellerId=...] */
export async function deliveryEstimateController(req, res, next) {
    try {
        const mode = String(req.query.fulfilmentMode || 'standard').trim();
        if (mode !== 'standard') {
            return sendError(res, 400, 'Only fulfilmentMode=standard has a delivery date; Quick uses the zone ETA');
        }
        const pincode = String(req.query.pincode || '').trim();
        if (pincode && !/^\d{6}$/.test(pincode)) {
            return sendError(res, 400, 'pincode must be 6 digits');
        }
        const codParam = String(req.query?.cod ?? '').trim().toLowerCase();
        const cod = codParam === '1' || codParam === 'true';
        const data = await getDeliveryEstimate({ pincode, cod, sellerId: String(req.query.sellerId || '').trim() });
        return sendResponse(res, 200, 'Delivery estimate', data);
    } catch (error) {
        next(error);
    }
}
