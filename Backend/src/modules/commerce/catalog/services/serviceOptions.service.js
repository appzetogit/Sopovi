import { Zone } from '../../admin/models/zone.model.js';
import { findZoneForPoint, toFiniteNumber, zoneEtaMinutes } from '../../shared/zoneServiceability.js';
import { codRefusal, isPincode, pincodeRefusal } from '../../shared/pincodeRules.js';
import { getDeliveryEstimate, localDatePlusDays } from './deliveryEstimate.service.js';

/** Days after the expected delivery a customer may still ask for. */
const PREFERENCE_EXTRA_DAYS = 7;

async function quickOption({ pincode, lat, lng }) {
    const no = (reason, extra = {}) => ({ available: false, etaMinutes: null, reason, ...extra });
    const refusal = isPincode(pincode) ? await pincodeRefusal({ pincode, fulfilmentMode: 'quick' }) : '';
    if (refusal) return no(refusal);
    const y = toFiniteNumber(lat);
    const x = toFiniteNumber(lng);
    const zone = y !== null && x !== null
        ? await findZoneForPoint(y, x)
        : isPincode(pincode) && await Zone.findOne({ isActive: true, pincodes: pincode }).select('etaMinutes').lean();
    if (zone) return { available: true, etaMinutes: zoneEtaMinutes(zone), reason: '' };
    return y !== null && x !== null
        ? no('Quick delivery has not reached this area yet.')
        : no('Set your location on the map to check Quick delivery.', { needsLocation: true });
}

async function shopOption({ pincode }) {
    const refusal = isPincode(pincode) ? await pincodeRefusal({ pincode, fulfilmentMode: 'standard' }) : '';
    const e = await getDeliveryEstimate({ pincode });
    const reason = refusal || (e.serviceable ? '' : 'Delivery is not available at this pincode.');
    if (reason) return { available: false, reason, minDays: null, maxDays: null, fromDate: null, toDate: null, preference: null };
    const { minDays, maxDays, fromDate, toDate } = e;
    return {
        available: true, reason: '', minDays, maxDays, fromDate, toDate,
        preference: { from: fromDate, to: localDatePlusDays(maxDays + PREFERENCE_EXTRA_DAYS) },
    };
}

/** What a customer can use at a place, and when each would arrive. */
export async function getServiceOptions({ pincode = '', lat, lng, userId = null } = {}) {
    const [quick, shop, cod] = await Promise.all([
        quickOption({ pincode, lat, lng }),
        shopOption({ pincode }),
        codRefusal({ userId, pincode }),
    ]);
    return { pincode: pincode || null, quick, shop, cod: { available: !cod, message: cod } };
}
