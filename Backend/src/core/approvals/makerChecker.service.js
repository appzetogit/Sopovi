import mongoose from 'mongoose';
import { ForbiddenError, ValidationError } from '../auth/errors.js';
import { recordAudit } from '../audit/audit.service.js';

// Maker-checker: whoever prepared an ID (the maker) may not also approve it.
// The owner chooses per ID type whether the rule is on, and the review SLA.

export const MAKER_CHECKER_TYPES = ['seller', 'staff', 'rider', 'reseller'];
const DEFAULTS = { seller: true, staff: true, rider: false, reseller: false, slaHours: 24 };

const settingsSchema = new mongoose.Schema(
    {
        key: { type: String, default: 'default', unique: true },
        seller: { type: Boolean, default: DEFAULTS.seller },
        staff: { type: Boolean, default: DEFAULTS.staff },
        rider: { type: Boolean, default: DEFAULTS.rider },
        reseller: { type: Boolean, default: DEFAULTS.reseller },
        slaHours: { type: Number, default: DEFAULTS.slaHours, min: 1, max: 720 },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    },
    { collection: 'maker_checker_settings', timestamps: true }
);
export const MakerCheckerSettings =
    mongoose.models.MakerCheckerSettings || mongoose.model('MakerCheckerSettings', settingsSchema);

let cache = null;
let cachedAt = 0;
const TTL_MS = 30 * 1000;

export async function getMakerCheckerSettings() {
    if (cache && Date.now() - cachedAt < TTL_MS) return cache;
    const doc = await MakerCheckerSettings.findOne({ key: 'default' }).lean();
    cache = {
        seller: doc?.seller ?? DEFAULTS.seller,
        staff: doc?.staff ?? DEFAULTS.staff,
        rider: doc?.rider ?? DEFAULTS.rider,
        reseller: doc?.reseller ?? DEFAULTS.reseller,
        slaHours: doc?.slaHours ?? DEFAULTS.slaHours,
        updatedAt: doc?.updatedAt || null,
    };
    cachedAt = Date.now();
    return cache;
}

export const clearMakerCheckerCache = () => {
    cache = null;
};

export async function updateMakerCheckerSettings(actor, payload = {}) {
    if (!actor?.isOwner) throw new ForbiddenError('Only the owner can change the maker-checker rules');
    const before = await getMakerCheckerSettings();
    const $set = { updatedBy: actor._id };
    for (const t of MAKER_CHECKER_TYPES) {
        if (payload[t] !== undefined) $set[t] = payload[t] === true || payload[t] === 'true';
    }
    if (payload.slaHours !== undefined) {
        const h = Number(payload.slaHours);
        if (!Number.isFinite(h) || h < 1 || h > 720) throw new ValidationError('SLA must be between 1 and 720 hours');
        $set.slaHours = Math.round(h);
    }
    await MakerCheckerSettings.updateOne({ key: 'default' }, { $set }, { upsert: true });
    clearMakerCheckerCache();
    const after = await getMakerCheckerSettings();
    await recordAudit({
        action: 'settings.maker_checker_update',
        section: 'system_settings',
        targetType: 'settings',
        targetId: 'maker_checker',
        targetLabel: 'Maker-checker rules',
        before: { seller: before.seller, staff: before.staff, rider: before.rider, reseller: before.reseller, slaHours: before.slaHours },
        after: { seller: after.seller, staff: after.staff, rider: after.rider, reseller: after.reseller, slaHours: after.slaHours },
    });
    return after;
}

/** The reason `actor` may not approve this, or null if they may. */
export async function ownWorkBlock(type, preparedById, actor) {
    if (!preparedById || !actor || actor.isOwner) return null;
    const settings = await getMakerCheckerSettings();
    if (!settings[type]) return null;
    if (String(preparedById) !== String(actor._id)) return null;
    return 'You prepared this ID, so someone else must approve it (maker-checker)';
}

export async function assertNotOwnWork(type, preparedById, actor) {
    const why = await ownWorkBlock(type, preparedById, actor);
    if (why) throw new ForbiddenError(why);
}
