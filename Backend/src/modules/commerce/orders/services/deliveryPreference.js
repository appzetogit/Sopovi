import { ValidationError } from '../../../../core/auth/errors.js';
import { localDatePlusDays } from '../../catalog/services/deliveryEstimate.service.js';

/**
 * When a customer would like a Shop (courier) parcel. A wish the store and
 * admin see, not a promise: the courier decides the day.
 */
export const DELIVERY_SLOTS = { morning: 'Morning (9 AM - 12 PM)', afternoon: 'Afternoon (12 - 4 PM)', evening: 'Evening (4 - 8 PM)' };
const MAX_DAYS_AHEAD = 30;

export const slotLabel = (slot) => DELIVERY_SLOTS[slot] || '';

/** { date: 'YYYY-MM-DD' | '', slot } or undefined when nothing was asked for. */
export function readDeliveryPreference(raw, now = new Date()) {
    if (raw === undefined || raw === null) return undefined;
    const date = String(raw.date ?? '').trim();
    const slot = String(raw.slot ?? '').trim().toLowerCase();
    if (slot && slot !== 'any' && !DELIVERY_SLOTS[slot]) throw new ValidationError('Choose a preferred time: any, morning, afternoon or evening');
    if (date) {
        const real = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
            && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
        if (!real || date < localDatePlusDays(1, now) || date > localDatePlusDays(MAX_DAYS_AHEAD, now)) {
            throw new ValidationError(`Choose a preferred date from tomorrow up to ${MAX_DAYS_AHEAD} days ahead`);
        }
    }
    const out = { date, slot: slot === 'any' ? '' : slot };
    return out.date || out.slot ? out : undefined;
}
