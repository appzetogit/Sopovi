import { getDeliveryEstimate } from '../services/deliveryEstimate.service.js';
import { getServiceOptions } from '../services/serviceOptions.service.js';
import { isPincode } from '../../shared/pincodeRules.js';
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

/** GET /catalog/service-options?pincode=452001[&lat=&lng=]: Quick and Shop at a place, with their timing. */
export async function serviceOptionsController(req, res, next) {
    try {
        const pincode = String(req.query.pincode || '').trim();
        if (pincode && !isPincode(pincode)) return sendError(res, 400, 'pincode must be 6 digits');
        const { lat, lng } = req.query;
        const data = await getServiceOptions({ pincode, lat, lng, userId: req.user?.userId || null });
        res.setHeader('Cache-Control', 'private, no-store');
        return sendResponse(res, 200, 'Services at this place', data);
    } catch (error) {
        next(error);
    }
}
