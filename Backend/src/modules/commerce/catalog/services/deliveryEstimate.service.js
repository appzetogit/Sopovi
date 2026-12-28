import mongoose from 'mongoose';
import { BusinessSettings } from '../../admin/models/businessSettings.model.js';
import { getShippingProvider } from '../../delivery/services/shipping/index.js';
import { Seller } from '../../seller/models/seller.model.js';
import { ValidationError } from '../../../../core/auth/errors.js';
import { getSellerTimezone } from '../../../../utils/timezone.js';
import { logger } from '../../../../utils/logger.js';

/**
 * When a Shop (courier) order would arrive: "Delivery by Thu, 24 Sep".
 *
 * The admin's standard window (Business Settings, default 2-4 days) is the
 * answer unless a real courier is configured and knows the pincode, in which
 * case its estimate wins. The mock provider (dev/tests without credentials)
 * always says 3 days, which is not information, so it is ignored.
 *
 * Calendar days in the store's timezone, counted from today; no Sunday or
 * holiday skipping.
 */

const DEFAULT_DAYS = { min: 2, max: 4 };
const COURIER_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const courierCache = new Map(); // `${origin}:${pincode}:${cod?1:0}` -> { at, days: number | null, serviceable }

export const clearDeliveryEstimateCache = () => courierCache.clear();

const settingDays = async () => {
    const settings = await BusinessSettings.findOne().select('standardDeliveryDays').lean();
    const min = Number(settings?.standardDeliveryDays?.min);
    const max = Number(settings?.standardDeliveryDays?.max);
    if (Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max >= min) return { min, max };
    return { ...DEFAULT_DAYS };
};

const courierEstimate = async (pincode, { cod = false, origin = '' } = {}) => {
    const provider = getShippingProvider();
    if (!provider || provider.name === 'mock' || !pincode) return null;
    // Shiprocket needs to know where the parcel starts; without that it is no answer at all.
    if (provider.name === 'shiprocket' && !origin && !provider.pickupPincode) return null;
    const key = `${provider.name}:${origin}:${pincode}:${cod ? 1 : 0}`;
    const hit = courierCache.get(key);
    if (hit && Date.now() - hit.at < COURIER_CACHE_TTL_MS) return hit;
    try {
        const result = await provider.checkServiceability(pincode, 500, origin || undefined, { cod });
        const days = Math.round(Number(result?.estimatedDays));
        const entry = {
            at: Date.now(),
            serviceable: result?.serviceable !== false,
            days: Number.isFinite(days) && days > 0 && days < 60 ? days : null,
        };
        courierCache.set(key, entry);
        return entry;
    } catch (error) {
        // A courier outage must not take the product page down with it; the
        // admin's standard window is still a fair promise. Not cached, so the
        // next request tries again.
        logger?.warn?.(`delivery estimate: courier lookup failed for ${pincode}: ${error.message}`);
        return null;
    }
};

/** The longest a customer placing an order waits for the courier's answer. */
const CHECKOUT_WAIT_MS = 5000;

const storePincodes = async (sellerIds) => {
    const ids = sellerIds.map(String).filter((id) => mongoose.isValidObjectId(id));
    const sellers = ids.length ? await Seller.find({ _id: { $in: ids } }).select('pincode location.pincode').lean() : [];
    // The same order of preference as the booking itself.
    return sellers.map((s) => String(s.location?.pincode || s.pincode || '').trim()).filter((p) => /^\d{6}$/.test(p));
};

/**
 * Refuses a Shop order no courier would carry from its stores to `pincode`.
 * Only a clear "no" refuses: without a real courier, a store pincode or an
 * answer in time, the order goes through.
 */
export async function assertCourierDelivers({ sellerIds, pincode, cod = false }) {
    const ask = async (origin, withCod) => {
        let timer;
        const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), CHECKOUT_WAIT_MS); });
        const answer = await Promise.race([courierEstimate(pincode, { cod: withCod, origin }), late]);
        clearTimeout(timer);
        return answer?.serviceable !== false;
    };
    const provider = getShippingProvider();
    if (!provider || provider.name === 'mock') return;
    await Promise.all([...new Set(await storePincodes(sellerIds))].map(async (origin) => {
        if (await ask(origin, cod)) return;
        if (cod && (await ask(origin, false))) {
            throw new ValidationError('Cash on Delivery is not available at this pincode. Please pay online.');
        }
        throw new ValidationError('Delivery is not available at this pincode.');
    }));
}

/** YYYY-MM-DD of today + n days in the store's timezone. */
export const localDatePlusDays = (days, now = new Date(), timeZone = getSellerTimezone()) => {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
        .format(now)
        .split('-')
        .map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

export async function getDeliveryEstimate({ pincode = '', cod = false, sellerId = '', now = new Date() } = {}) {
    const fallback = await settingDays();
    const [origin = ''] = sellerId ? await storePincodes([sellerId]) : [];
    const courier = await courierEstimate(pincode, { cod, origin });
    let minDays = fallback.min;
    let maxDays = fallback.max;
    let source = 'default';
    if (courier?.days) {
        minDays = courier.days;
        maxDays = courier.days;
        source = 'courier';
    }
    return {
        pincode: pincode || null,
        serviceable: courier ? courier.serviceable : true,
        minDays,
        maxDays,
        fromDate: localDatePlusDays(minDays, now),
        toDate: localDatePlusDays(maxDays, now),
        source,
    };
}
