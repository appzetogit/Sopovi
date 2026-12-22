import { BusinessSettings, SHIPPING_SELECT } from '../models/businessSettings.model.js';
import { clearPaymentSwitchCache, getPaymentSwitches } from '../../../../core/payments/paymentSwitches.js';
import { getRazorpayKeyId, isRazorpayConfigured } from '../../orders/helpers/razorpay.helper.js';
import { config } from '../../../../config/env.js';
import {
    getShippingProvider,
    refreshShippingConfig,
    resolveShiprocketConfig,
    resolveShadowfaxConfig,
    resolveShadowfaxFlashConfig,
    resolveSelectedProvider,
} from '../../delivery/services/shipping/index.js';
import { ShiprocketProvider } from '../../delivery/services/shipping/shiprocket.provider.js';
import { ShadowfaxProvider } from '../../delivery/services/shipping/shadowfax.provider.js';
import { ShadowfaxFlashProvider } from '../../delivery/services/shipping/shadowfaxFlash.provider.js';
import { sendResponse } from '../../../../utils/response.js';
import { uploadImageBufferDetailed } from '../../../../services/cloudinary.service.js';

/** The web-config keys the admin panel may write. Anything else is ignored. */
const FIREBASE_WEB_FIELDS = [
    'apiKey', 'authDomain', 'projectId', 'storageBucket',
    'messagingSenderId', 'appId', 'measurementId', 'databaseURL', 'vapidKey'
];

/**
 * What the panel is told about the stored service account.
 *
 * Deliberately never the credential itself -- only enough to answer "is one
 * saved, and is it the project I think it is". Returning the private key so the
 * form could pre-fill it would put a push-and-database credential into every
 * admin's browser and every proxy log in between, to save retyping something
 * that is only ever replaced wholesale.
 */
const describeServiceAccount = (raw) => {
    const value = String(raw || '').trim();
    if (!value) return { configured: false };

    try {
        const parsed = JSON.parse(value);
        return {
            configured: true,
            projectId: parsed.project_id || '',
            clientEmail: parsed.client_email || '',
            privateKeyId: parsed.private_key_id ? `…${String(parsed.private_key_id).slice(-6)}` : ''
        };
    } catch {
        // Stored but unparseable: say so rather than reporting it as working,
        // because push will fail at send time and the admin needs to know why.
        return { configured: true, invalid: true };
    }
};

export const SOCIAL_LINK_KEYS = ['facebook', 'instagram', 'x', 'youtube', 'linkedin', 'whatsapp'];

/**
 * Checks the posted social links: each is empty (remove) or an https URL.
 * Returns { links } with only the keys sent, or { error }.
 */
export const parseSocialLinks = (input) => {
    if (input === undefined) return { links: undefined };
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { error: 'Social links must be an object' };
    }
    const links = {};
    for (const key of SOCIAL_LINK_KEYS) {
        if (input[key] === undefined) continue;
        const raw = String(input[key] ?? '').trim();
        if (!raw) {
            links[key] = '';
            continue;
        }
        let url;
        try {
            url = new URL(raw);
        } catch {
            url = null;
        }
        if (!url || url.protocol !== 'https:' || !url.hostname.includes('.') || raw.length > 300) {
            return { error: `${key} link must be a valid https:// URL` };
        }
        links[key] = url.toString();
    }
    return { links };
};

/** Validates { min, max } standard delivery days (1-30, min <= max). */
export const parseStandardDeliveryDays = (input) => {
    if (input === undefined) return { days: undefined };
    const min = Number(input?.min);
    const max = Number(input?.max);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 30 || min > max) {
        return { error: 'Standard delivery days must be whole numbers from 1 to 30, with min no more than max' };
    }
    return { days: { min, max } };
};

const POWER_SCANNING_DEFAULT = {
    user: { themeColor: '#FA0272', fontFamily: 'Poppins' },
    seller: { themeColor: '#2563EB', fontFamily: 'Poppins' },
    delivery: { themeColor: '#00B761', fontFamily: 'Poppins' }
};

const POWER_SCANNING_FONT_OPTIONS = [
    'Poppins', 'Outfit', 'Inter', 'Roboto', 'Montserrat',
    'Nunito', 'Open Sans', 'Lato', 'Manrope', 'Raleway',
    'Merriweather', 'Playfair Display', 'Ubuntu', 'Rubik', 'Work Sans'
];

const normalizeHexColor = (value, fallback) => {
    const raw = String(value || '').trim();
    if (!raw) return fallback;
    const normalized = raw.startsWith('#') ? raw : `#${raw}`;
    return /^#[0-9A-Fa-f]{6}$/.test(normalized) ? normalized.toUpperCase() : fallback;
};

const normalizeFontFamily = (value, fallback) => {
    const raw = String(value || '').trim();
    if (!raw) return fallback;
    return POWER_SCANNING_FONT_OPTIONS.includes(raw) ? raw : fallback;
};

const normalizeOrderAcceptanceMinutes = (value, fallback = 4) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.max(1, Math.min(20, Math.round(numeric)));
};

const buildPowerScanningPayload = (payload = {}, existing = POWER_SCANNING_DEFAULT) => ({
    user: {
        themeColor: normalizeHexColor(payload?.user?.themeColor, existing?.user?.themeColor || POWER_SCANNING_DEFAULT.user.themeColor),
        fontFamily: normalizeFontFamily(payload?.user?.fontFamily, existing?.user?.fontFamily || POWER_SCANNING_DEFAULT.user.fontFamily)
    },
    seller: {
        themeColor: normalizeHexColor(payload?.seller?.themeColor, existing?.seller?.themeColor || POWER_SCANNING_DEFAULT.seller.themeColor),
        fontFamily: normalizeFontFamily(payload?.seller?.fontFamily, existing?.seller?.fontFamily || POWER_SCANNING_DEFAULT.seller.fontFamily)
    },
    delivery: {
        themeColor: normalizeHexColor(payload?.delivery?.themeColor, existing?.delivery?.themeColor || POWER_SCANNING_DEFAULT.delivery.themeColor),
        fontFamily: normalizeFontFamily(payload?.delivery?.fontFamily, existing?.delivery?.fontFamily || POWER_SCANNING_DEFAULT.delivery.fontFamily)
    }
});

const ensurePowerScanningOnSettings = (settingsDocOrPlain = null) => {
    const current = settingsDocOrPlain || {};
    const normalized = buildPowerScanningPayload(
        current?.powerScanning || {},
        current?.powerScanning || POWER_SCANNING_DEFAULT
    );
    return {
        ...current,
        powerScanning: normalized
    };
};

export async function getBusinessSettings(req, res, next) {
    try {
        let settings = await BusinessSettings.findOne();
        if (!settings) {
            // Create default settings if none exist
            settings = await BusinessSettings.create({});
        }

        // Backend-side safety: always expose normalized powerScanning in public payload.
        const normalizedPowerScanning = buildPowerScanningPayload(
            settings?.powerScanning || {},
            settings?.powerScanning || POWER_SCANNING_DEFAULT
        );

        // Backfill old docs that might not have powerScanning persisted yet.
        const persistedPowerScanning = settings?.powerScanning || {};
        const wasMissingAnyModule =
            !persistedPowerScanning?.user ||
            !persistedPowerScanning?.seller ||
            !persistedPowerScanning?.delivery;
        if (wasMissingAnyModule) {
            settings.powerScanning = normalizedPowerScanning;
            await settings.save();
        }

        const payload = ensurePowerScanningOnSettings(settings.toObject());

        // Admins only. This same handler also serves /business-settings/public,
        // which is unauthenticated -- and while the description holds no secret,
        // the service account's client email names our admin-SDK identity and is
        // nobody's business but the operator's. The public route runs before the
        // admin middleware, so an absent req.user is what distinguishes them.
        //
        // The credential itself is never in `settings`: the schema's
        // `select: false` keeps it out, so this reads it separately and returns
        // only a description. Two steps rather than one is what makes it
        // impossible to accidentally spread the key into the response.
        if (req.user) {
            const withSecret = await BusinessSettings.findById(settings._id)
                .select('+firebaseServiceAccount')
                .lean();
            payload.firebaseServiceAccount = describeServiceAccount(withSecret?.firebaseServiceAccount);
        }

        // Which ways to pay checkout offers, as checkout applies them.
        payload.payments = await getPaymentSwitches();
        return sendResponse(res, 200, 'Business settings fetched successfully', payload);
    } catch (error) {
        next(error);
    }
}

export async function getPowerScanningSettings(req, res, next) {
    try {
        let settings = await BusinessSettings.findOne().lean();
        if (!settings) {
            settings = await BusinessSettings.create({});
        }
        const payload = buildPowerScanningPayload(settings?.powerScanning || {}, settings?.powerScanning || POWER_SCANNING_DEFAULT);
        return sendResponse(res, 200, 'Power scanning settings fetched successfully', payload);
    } catch (error) {
        next(error);
    }
}

export async function updatePowerScanningSettings(req, res, next) {
    try {
        const payload = req.body || {};
        let settings = await BusinessSettings.findOne();
        if (!settings) {
            settings = new BusinessSettings({});
        }

        settings.powerScanning = buildPowerScanningPayload(payload, settings.powerScanning || POWER_SCANNING_DEFAULT);
        await settings.save();

        return sendResponse(res, 200, 'Power scanning settings updated successfully', settings.powerScanning);
    } catch (error) {
        next(error);
    }
}

export async function getOrderAcceptanceSettings(req, res, next) {
    try {
        let settings = await BusinessSettings.findOne();
        if (!settings) {
            settings = await BusinessSettings.create({});
        }

        const minutes = normalizeOrderAcceptanceMinutes(settings.orderAcceptanceTimeMinutes);
        if (settings.orderAcceptanceTimeMinutes !== minutes) {
            settings.orderAcceptanceTimeMinutes = minutes;
            await settings.save();
        }

        return sendResponse(res, 200, 'Order acceptance settings fetched successfully', {
            orderAcceptanceTimeMinutes: minutes,
            acceptanceWindowSeconds: minutes * 60
        });
    } catch (error) {
        next(error);
    }
}

export async function updateOrderAcceptanceSettings(req, res, next) {
    try {
        const rawMinutes = req.body?.orderAcceptanceTimeMinutes;
        const numeric = Number(rawMinutes);
        if (!Number.isFinite(numeric)) {
            return res.status(400).json({ success: false, message: 'Order acceptance time is required' });
        }

        const minutes = Math.round(numeric);
        if (minutes < 1 || minutes > 20) {
            return res.status(400).json({ success: false, message: 'Order acceptance time must be between 1 and 20 minutes' });
        }

        let settings = await BusinessSettings.findOne();
        if (!settings) {
            settings = new BusinessSettings();
        }

        settings.orderAcceptanceTimeMinutes = minutes;
        await settings.save();

        return sendResponse(res, 200, 'Order acceptance settings updated successfully', {
            orderAcceptanceTimeMinutes: minutes,
            acceptanceWindowSeconds: minutes * 60
        });
    } catch (error) {
        next(error);
    }
}

/**
 * The payment switches plus what the panel needs to warn about: whether the
 * gateway keys are live or test, and whether the webhook secret is set. Never
 * the keys themselves.
 */
const paymentSettingsView = async () => {
    const keyId = getRazorpayKeyId();
    return {
        ...(await getPaymentSwitches()),
        gateway: {
            configured: isRazorpayConfigured(),
            mode: keyId.startsWith('rzp_live_') ? 'live' : keyId.startsWith('rzp_test_') ? 'test' : 'unknown',
            webhookConfigured: Boolean(config.razorpayWebhookSecret || process.env.RAZORPAY_WEBHOOK_SECRET),
        },
    };
};

export async function getPaymentSettings(req, res, next) {
    try {
        return sendResponse(res, 200, 'Payment settings fetched successfully', await paymentSettingsView());
    } catch (error) {
        next(error);
    }
}

export async function updatePaymentSettings(req, res, next) {
    try {
        const body = req.body || {};
        const update = {};
        for (const key of ['online', 'cashOnDelivery']) {
            if (body[key] === undefined) continue;
            if (typeof body[key] !== 'boolean') {
                return res.status(400).json({ success: false, message: `${key} must be true or false` });
            }
            update[key] = body[key];
        }

        const current = await getPaymentSwitches();
        const wanted = { ...current, ...update };
        if (!wanted.online && !wanted.cashOnDelivery) {
            return res.status(400).json({ success: false, message: 'Keep at least one way to pay switched on' });
        }
        if (update.online === true && !isRazorpayConfigured()) {
            return res.status(400).json({ success: false, message: 'Razorpay keys are not configured on the server, so online payment cannot be switched on' });
        }

        const set = Object.fromEntries(Object.entries(update).map(([k, v]) => [`paymentSwitches.${k}`, v]));
        if (Object.keys(set).length) {
            await BusinessSettings.findOneAndUpdate({}, { $set: set }, { upsert: true, setDefaultsOnInsert: true });
            clearPaymentSwitchCache();
        }
        return sendResponse(res, 200, 'Payment settings updated successfully', await paymentSettingsView());
    } catch (error) {
        next(error);
    }
}

/**
 * What the panel is told about shipping providers: saved logins minus secrets
 * (only whether tokens/passwords are saved), and which provider is active.
 */
const shippingSettingsView = async () => {
    const doc = await BusinessSettings.findOne().select(SHIPPING_SELECT).lean();
    const s = doc?.shiprocket || {};
    const fx = doc?.shadowfax || {};
    const srResolved = resolveShiprocketConfig();
    const sfxResolved = resolveShadowfaxConfig();
    const flashResolved = resolveShadowfaxFlashConfig();
    const provider = getShippingProvider();
    const active = provider?.name || 'mock';
    const source = active === 'shiprocket'
        ? srResolved.source
        : active === 'shadowfax'
            ? sfxResolved.source
            : 'none';
    return {
        active,
        source,
        selectedProvider: resolveSelectedProvider(),
        savedProvider: doc?.shippingProvider || 'auto',
        shiprocket: {
            enabled: s.enabled !== false,
            email: s.email || '',
            passwordSet: Boolean(s.password),
            pickupLocation: s.pickupLocation || '',
            pickupPincode: s.pickupPincode || '',
        },
        shadowfax: {
            enabled: fx.enabled !== false,
            apiTokenSet: Boolean(fx.apiToken),
            baseUrl: fx.baseUrl || '',
            pickupLocation: fx.pickupLocation || '',
            pickupPincode: fx.pickupPincode || '',
            pickupPhone: fx.pickupPhone || '',
            pickupAddress: fx.pickupAddress || '',
            pickupCity: fx.pickupCity || '',
            pickupState: fx.pickupState || '',
            flashEnabled: Boolean(fx.flashEnabled),
            flashActive: Boolean(flashResolved.config?.enabled && flashResolved.config?.apiToken),
            flashSource: flashResolved.source,
            flashApiTokenSet: Boolean(fx.flashApiToken),
            flashBaseUrl: fx.flashBaseUrl || '',
            flashClientCode: fx.flashClientCode || '',
            flashWebhookSecretSet: Boolean(fx.flashWebhookSecret),
        },
        forcedMock: String(process.env.SHIPPING_PROVIDER || '').toLowerCase() === 'mock',
    };
};

export async function getShippingSettings(req, res, next) {
    try {
        await refreshShippingConfig();
        return sendResponse(res, 200, 'Shipping settings fetched successfully', await shippingSettingsView());
    } catch (error) {
        next(error);
    }
}

const parseShiprocketInput = (body = {}) => {
    const out = {};
    if (body.enabled !== undefined) {
        if (typeof body.enabled !== 'boolean') return { error: 'enabled must be true or false' };
        out.enabled = body.enabled;
    }
    if (body.email !== undefined) {
        const email = String(body.email || '').trim();
        if (email && (email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return { error: 'Enter a valid Shiprocket API email' };
        out.email = email;
    }
    // Undefined keeps the saved password (the panel never receives it); empty removes it.
    if (body.password !== undefined) {
        const password = String(body.password ?? '');
        if (password.length > 200) return { error: 'Password is too long' };
        out.password = password;
    }
    if (body.pickupLocation !== undefined) {
        const nick = String(body.pickupLocation || '').trim();
        if (nick.length > 100) return { error: 'Pickup location nickname is too long' };
        out.pickupLocation = nick;
    }
    if (body.pickupPincode !== undefined) {
        const pin = String(body.pickupPincode || '').trim();
        if (pin && !/^\d{6}$/.test(pin)) return { error: 'Pickup pincode must be 6 digits' };
        out.pickupPincode = pin;
    }
    return { values: out };
};

const parseShadowfaxInput = (body = {}) => {
    const out = {};
    for (const flag of ['enabled', 'flashEnabled']) {
        if (body[flag] !== undefined) {
            if (typeof body[flag] !== 'boolean') return { error: `${flag} must be true or false` };
            out[flag] = body[flag];
        }
    }
    for (const secretField of ['apiToken', 'flashApiToken', 'flashWebhookSecret']) {
        if (body[secretField] !== undefined) {
            const val = String(body[secretField] ?? '').trim();
            if (val.length > 500) return { error: `${secretField} is too long` };
            out[secretField] = val;
        }
    }
    for (const urlField of ['baseUrl', 'flashBaseUrl']) {
        if (body[urlField] !== undefined) {
            const val = String(body[urlField] || '').trim();
            if (val && !/^https?:\/\/.+/i.test(val)) return { error: `${urlField} must be an http(s) URL` };
            out[urlField] = val;
        }
    }
    if (body.pickupPincode !== undefined) {
        const pin = String(body.pickupPincode || '').trim();
        if (pin && !/^\d{6}$/.test(pin)) return { error: 'Shadowfax pickup pincode must be 6 digits' };
        out.pickupPincode = pin;
    }
    if (body.pickupPhone !== undefined) {
        const phone = String(body.pickupPhone || '').trim();
        if (phone && !/^\d{10,13}$/.test(phone.replace(/\D/g, ''))) return { error: 'Enter a valid Shadowfax pickup phone' };
        out.pickupPhone = phone;
    }
    for (const textField of ['pickupLocation', 'pickupAddress', 'pickupCity', 'pickupState', 'flashClientCode']) {
        if (body[textField] !== undefined) {
            const val = String(body[textField] || '').trim();
            if (val.length > 200) return { error: `${textField} is too long` };
            out[textField] = val;
        }
    }
    return { values: out };
};

export async function updateShippingSettings(req, res, next) {
    try {
        const body = req.body || {};
        const set = {};

        const providerInput = body.provider ?? body.shippingProvider;
        if (providerInput !== undefined) {
            const pref = String(providerInput || '').trim().toLowerCase();
            if (!['auto', 'shiprocket', 'shadowfax', 'mock'].includes(pref)) {
                return res.status(400).json({ success: false, message: 'provider must be auto, shiprocket, shadowfax, or mock' });
            }
            set.shippingProvider = pref;
        }

        // Preserve flat Shiprocket fields at top-level for existing callers/tests.
        const srInput = body.shiprocket && typeof body.shiprocket === 'object' ? body.shiprocket : body;
        const parsedSr = parseShiprocketInput(srInput);
        if (parsedSr.error) return res.status(400).json({ success: false, message: parsedSr.error });
        for (const [k, v] of Object.entries(parsedSr.values)) {
            set[`shiprocket.${k}`] = v;
        }

        if (body.shadowfax && typeof body.shadowfax === 'object') {
            const parsedSfx = parseShadowfaxInput(body.shadowfax);
            if (parsedSfx.error) return res.status(400).json({ success: false, message: parsedSfx.error });
            for (const [k, v] of Object.entries(parsedSfx.values)) {
                set[`shadowfax.${k}`] = v;
            }
        }

        if (Object.keys(set).length) {
            await BusinessSettings.findOneAndUpdate({}, { $set: set }, { upsert: true, setDefaultsOnInsert: true });
        }
        await refreshShippingConfig();
        return sendResponse(res, 200, 'Shipping settings updated successfully', await shippingSettingsView());
    } catch (error) {
        next(error);
    }
}

/**
 * Tests courier credentials (Shiprocket by default, or Shadowfax Express / Flash
 * when provider === 'shadowfax' or shadowfax object is sent) without saving.
 */
export async function testShippingSettings(req, res, next) {
    try {
        const body = req.body || {};
        const requestedProvider = String(body.provider || body.shippingProvider || '').trim().toLowerCase();
        const isShadowfax = requestedProvider === 'shadowfax' || Boolean(body.shadowfax);

        if (isShadowfax) {
            const sfxInput = body.shadowfax && typeof body.shadowfax === 'object' ? body.shadowfax : body;
            const parsed = parseShadowfaxInput(sfxInput);
            if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
            const saved = await BusinessSettings.findOne().select(SHIPPING_SELECT).lean();
            const fx = saved?.shadowfax || {};

            if (String(body.mode || '').toLowerCase() === 'flash') {
                const apiToken = parsed.values.flashApiToken || fx.flashApiToken || process.env.SHADOWFAX_FLASH_API_TOKEN || '';
                const baseUrl = parsed.values.flashBaseUrl ?? fx.flashBaseUrl ?? process.env.SHADOWFAX_FLASH_BASE_URL ?? '';
                if (!apiToken) {
                    return res.status(400).json({ success: false, message: 'Enter the Shadowfax Flash API token first' });
                }
                const probe = new ShadowfaxFlashProvider({ apiToken, baseUrl });
                try {
                    const result = await probe.testConnection();
                    return sendResponse(res, 200, 'Connected to Shadowfax Flash', result);
                } catch (err) {
                    return res.status(400).json({ success: false, message: String(err.message || 'Could not connect to Shadowfax Flash').slice(0, 300) });
                }
            }

            const apiToken = parsed.values.apiToken || fx.apiToken || process.env.SHADOWFAX_API_TOKEN || '';
            const baseUrl = parsed.values.baseUrl ?? fx.baseUrl ?? process.env.SHADOWFAX_BASE_URL ?? '';
            const pickupPincode = parsed.values.pickupPincode ?? fx.pickupPincode ?? process.env.SHADOWFAX_PICKUP_PINCODE ?? '';
            if (!apiToken) {
                return res.status(400).json({ success: false, message: 'Enter the Shadowfax API token first' });
            }
            const probe = new ShadowfaxProvider({ apiToken, baseUrl, pickupPincode });
            try {
                const result = await probe.testConnection();
                return sendResponse(res, 200, 'Connected to Shadowfax', result);
            } catch (err) {
                return res.status(400).json({ success: false, message: String(err.message || 'Could not connect to Shadowfax').slice(0, 300) });
            }
        }

        const srInput = body.shiprocket && typeof body.shiprocket === 'object' ? body.shiprocket : body;
        const parsed = parseShiprocketInput(srInput);
        if (parsed.error) return res.status(400).json({ success: false, message: parsed.error });
        const saved = await BusinessSettings.findOne().select(SHIPPING_SELECT).lean();
        const email = parsed.values.email ?? saved?.shiprocket?.email ?? '';
        const password = parsed.values.password || saved?.shiprocket?.password || '';
        if (!email || !password) {
            return res.status(400).json({ success: false, message: 'Enter the Shiprocket API email and password first' });
        }
        const probe = new ShiprocketProvider({ email, password });
        try {
            const result = await probe.testConnection();
            return sendResponse(res, 200, 'Connected to Shiprocket', result);
        } catch (err) {
            return res.status(400).json({ success: false, message: String(err.message || 'Could not connect to Shiprocket').slice(0, 300) });
        }
    } catch (error) {
        next(error);
    }
}

export async function updateBusinessSettings(req, res, next) {
    try {
        const data = req.body.data ? JSON.parse(req.body.data) : {};
        const {
            companyName, email, phoneCountryCode, phoneNumber, address, state, pincode, region,
            googleMapsApiKey, firebase, firebaseServiceAccount, socialLinks, standardDeliveryDays
        } = data;

        const social = parseSocialLinks(socialLinks);
        if (social.error) {
            return res.status(400).json({ success: false, message: social.error });
        }
        const deliveryDays = parseStandardDeliveryDays(standardDeliveryDays);
        if (deliveryDays.error) {
            return res.status(400).json({ success: false, message: deliveryDays.error });
        }

        // Validation
        if (!companyName || companyName.trim().length < 2 || companyName.trim().length > 50) {
            return res.status(400).json({ success: false, message: 'Company name must be between 2 and 50 characters' });
        }
        if (!email || email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
            return res.status(400).json({ success: false, message: 'Invalid email address (max 100 characters)' });
        }
        if (!phoneNumber || !/^\d{7,15}$/.test(phoneNumber.trim())) {
            return res.status(400).json({ success: false, message: 'Invalid phone number (7-15 digits required)' });
        }
        if (address && address.length > 250) {
            return res.status(400).json({ success: false, message: 'Address is too long (max 250 characters)' });
        }
        if (state && state.length > 50) {
            return res.status(400).json({ success: false, message: 'State name is too long (max 50 characters)' });
        }
        if (pincode && !/^\d{4,10}$/.test(pincode.trim())) {
            return res.status(400).json({ success: false, message: 'Invalid pincode (4-10 digits required)' });
        }

        let settings = await BusinessSettings.findOne();
        if (!settings) {
            settings = new BusinessSettings();
        }

        if (companyName) settings.companyName = companyName;
        if (email) settings.email = email;
        if (phoneCountryCode || phoneNumber) {
            settings.phone = {
                countryCode: phoneCountryCode || settings.phone?.countryCode || '+91',
                number: phoneNumber || settings.phone?.number || ''
            };
        }
        if (address !== undefined) settings.address = address;
        if (state !== undefined) settings.state = state;
        if (pincode !== undefined) settings.pincode = pincode;
        if (region) settings.region = region;
        if (social.links) {
            for (const [key, value] of Object.entries(social.links)) {
                settings.set(`socialLinks.${key}`, value);
            }
        }
        if (deliveryDays.days) settings.standardDeliveryDays = deliveryDays.days;
        // Sent empty on purpose means "remove the key", which has to be
        // possible: a leaked key needs revoking here as well as in Google.
        if (googleMapsApiKey !== undefined) {
            settings.googleMapsApiKey = String(googleMapsApiKey || '').trim();
        }

        // Field by field off an allowlist, not a wholesale assign: the panel
        // posts a plain object, and letting it set arbitrary keys on a
        // subdocument is how `firebaseServiceAccount` would end up smuggled into
        // the public half.
        if (firebase && typeof firebase === 'object') {
            for (const key of FIREBASE_WEB_FIELDS) {
                if (firebase[key] !== undefined) {
                    settings.firebase[key] = String(firebase[key] || '').trim();
                }
            }
        }

        // Undefined means the form did not send one, which must leave the stored
        // credential alone -- the panel never receives it, so every ordinary save
        // would otherwise wipe it. Empty string is the explicit "remove it".
        if (firebaseServiceAccount !== undefined) {
            const raw = String(firebaseServiceAccount || '').trim();
            if (raw) {
                let parsed;
                try {
                    parsed = JSON.parse(raw);
                } catch {
                    return res.status(400).json({ success: false, message: 'Service account must be valid JSON' });
                }
                // Checked now rather than at 3am when push silently stops: these
                // three are what the FCM signing path actually reads.
                for (const field of ['project_id', 'client_email', 'private_key']) {
                    if (!parsed[field]) {
                        return res.status(400).json({ success: false, message: `Service account JSON is missing "${field}"` });
                    }
                }
                settings.firebaseServiceAccount = JSON.stringify(parsed);
            } else {
                settings.firebaseServiceAccount = '';
            }
        }

        // Handle file uploads
        if (req.files) {
            if (req.files.logo) {
                const logoResult = await uploadImageBufferDetailed(req.files.logo[0].buffer, 'business/logos');
                settings.logo = {
                    url: logoResult.secure_url,
                    publicId: logoResult.public_id
                };
            }
            if (req.files.favicon) {
                const faviconResult = await uploadImageBufferDetailed(req.files.favicon[0].buffer, 'business/favicons');
                settings.favicon = {
                    url: faviconResult.secure_url,
                    publicId: faviconResult.public_id
                };
            }
            if (req.files.sellerLogo) {
                const sellerLogoResult = await uploadImageBufferDetailed(req.files.sellerLogo[0].buffer, 'business/seller/logos');
                settings.sellerLogo = {
                    url: sellerLogoResult.secure_url,
                    publicId: sellerLogoResult.public_id
                };
            }
            if (req.files.sellerFavicon) {
                const sellerFaviconResult = await uploadImageBufferDetailed(req.files.sellerFavicon[0].buffer, 'business/seller/favicons');
                settings.sellerFavicon = {
                    url: sellerFaviconResult.secure_url,
                    publicId: sellerFaviconResult.public_id
                };
            }
            if (req.files.deliveryLogo) {
                const deliveryLogoResult = await uploadImageBufferDetailed(req.files.deliveryLogo[0].buffer, 'business/delivery/logos');
                settings.deliveryLogo = {
                    url: deliveryLogoResult.secure_url,
                    publicId: deliveryLogoResult.public_id
                };
            }
            if (req.files.deliveryFavicon) {
                const deliveryFaviconResult = await uploadImageBufferDetailed(req.files.deliveryFavicon[0].buffer, 'business/delivery/favicons');
                settings.deliveryFavicon = {
                    url: deliveryFaviconResult.secure_url,
                    publicId: deliveryFaviconResult.public_id
                };
            }
        }

        await settings.save();

        // A saved service account has to reach the running process, or push
        // keeps using the old project until someone restarts and nobody
        // connects the two.
        if (firebaseServiceAccount !== undefined) {
            const { clearCachedServiceAccount } = await import('../../../../core/notifications/firebase.service.js');
            clearCachedServiceAccount();
        }

        // The in-memory doc is now holding the credential we just set, and
        // returning it would hand the key straight back to the browser -- the
        // exact thing `select: false` exists to prevent. Swap it for the same
        // description the GET returns.
        const payload = settings.toObject();
        payload.firebaseServiceAccount = describeServiceAccount(settings.firebaseServiceAccount);

        return sendResponse(res, 200, 'Business settings updated successfully', payload);
    } catch (error) {
        next(error);
    }
}
