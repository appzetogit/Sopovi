import { MockShippingProvider } from './mockShipping.provider.js';
import { ShiprocketProvider } from './shiprocket.provider.js';
import { ShadowfaxProvider } from './shadowfax.provider.js';
import { ShadowfaxFlashProvider } from './shadowfaxFlash.provider.js';
import { BusinessSettings, SHIPPING_SELECT } from '../../../admin/models/businessSettings.model.js';
import { logger } from '../../../../../utils/logger.js';

let provider = null;
let overridden = false;
let flashProvider = null;
let flashOverridden = false;
let mock = null;
/** The courier credentials the current provider was built from (to spot changes). */
let builtFrom = '';
let flashBuiltFrom = '';
/** Credentials saved in the admin panel, as last read from the database. */
let adminShiprocket = null;
let adminShadowfax = null;
let adminProviderPref = 'auto';
let refreshTimer = null;
const REFRESH_MS = 60 * 1000;

const envShiprocket = () => ({
    enabled: true,
    email: process.env.SHIPROCKET_EMAIL || '',
    password: process.env.SHIPROCKET_PASSWORD || '',
    pickupLocation: process.env.SHIPROCKET_PICKUP_LOCATION || '',
    pickupPincode: process.env.SHIPROCKET_DEFAULT_PICKUP_PINCODE || '',
});

const envShadowfax = () => ({
    enabled: String(process.env.SHADOWFAX_ENABLED || 'true').toLowerCase() !== 'false',
    apiToken: process.env.SHADOWFAX_API_TOKEN || '',
    baseUrl: process.env.SHADOWFAX_BASE_URL || '',
    pickupLocation: process.env.SHADOWFAX_PICKUP_LOCATION || '',
    pickupPincode: process.env.SHADOWFAX_PICKUP_PINCODE || '',
    pickupPhone: process.env.SHADOWFAX_PICKUP_PHONE || '',
    pickupAddress: process.env.SHADOWFAX_PICKUP_ADDRESS || '',
    pickupCity: process.env.SHADOWFAX_PICKUP_CITY || '',
    pickupState: process.env.SHADOWFAX_PICKUP_STATE || '',
});

const envShadowfaxFlash = () => ({
    enabled: String(process.env.SHADOWFAX_FLASH_ENABLED || 'false').toLowerCase() === 'true',
    apiToken: process.env.SHADOWFAX_FLASH_API_TOKEN || '',
    baseUrl: process.env.SHADOWFAX_FLASH_BASE_URL || '',
    clientCode: process.env.SHADOWFAX_FLASH_CLIENT_CODE || '',
    webhookSecret: process.env.SHADOWFAX_FLASH_WEBHOOK_SECRET || '',
});

/**
 * Which Shiprocket account to use, and where it came from: the admin panel's
 * saved credentials win; the .env ones apply until an admin has saved some.
 * { source: 'admin' | 'env' | 'none', config }.
 */
export function resolveShiprocketConfig() {
    if (adminShiprocket?.email && adminShiprocket?.password) {
        return { source: 'admin', config: adminShiprocket };
    }
    const env = envShiprocket();
    if (env.email && env.password) return { source: 'env', config: env };
    return { source: 'none', config: null };
}

/**
 * Which Shadowfax Express account to use (admin panel wins over .env).
 * { source: 'admin' | 'env' | 'none', config }.
 */
export function resolveShadowfaxConfig() {
    if (adminShadowfax?.apiToken) {
        return { source: 'admin', config: adminShadowfax };
    }
    const env = envShadowfax();
    if (env.apiToken) return { source: 'env', config: env };
    return { source: 'none', config: null };
}

/**
 * Which Shadowfax Flash (Quick hyperlocal) config to use (admin panel wins over .env).
 * { source: 'admin' | 'env' | 'none', config }.
 */
export function resolveShadowfaxFlashConfig() {
    if (adminShadowfax?.flashApiToken) {
        return {
            source: 'admin',
            config: {
                enabled: Boolean(adminShadowfax.flashEnabled),
                apiToken: adminShadowfax.flashApiToken,
                baseUrl: adminShadowfax.flashBaseUrl,
                clientCode: adminShadowfax.flashClientCode,
                webhookSecret: adminShadowfax.flashWebhookSecret,
            },
        };
    }
    const env = envShadowfaxFlash();
    if (env.apiToken) return { source: 'env', config: env };
    return { source: 'none', config: null };
}

export function resolveSelectedProvider() {
    const forced = String(process.env.SHIPPING_PROVIDER || '').trim().toLowerCase();
    if (['mock', 'shiprocket', 'shadowfax'].includes(forced)) return forced;
    if (['mock', 'shiprocket', 'shadowfax'].includes(adminProviderPref)) return adminProviderPref;
    return 'auto';
}

function build() {
    const preference = resolveSelectedProvider();
    if (preference === 'mock') {
        if (provider && builtFrom === 'mock') return provider;
        builtFrom = 'mock';
        mock ||= new MockShippingProvider();
        provider = mock;
        return provider;
    }

    const sr = resolveShiprocketConfig();
    const srReady = sr.config && sr.config.enabled !== false;
    const sfx = resolveShadowfaxConfig();
    const sfxReady = sfx.config && sfx.config.enabled !== false;

    let chosen = 'mock';
    if (preference === 'shadowfax') {
        chosen = sfxReady ? 'shadowfax' : 'mock';
    } else if (preference === 'shiprocket') {
        chosen = srReady ? 'shiprocket' : 'mock';
    } else {
        chosen = srReady ? 'shiprocket' : sfxReady ? 'shadowfax' : 'mock';
    }

    if (chosen === 'shiprocket') {
        const key = JSON.stringify(['shiprocket', sr.config.email, sr.config.password, sr.config.pickupLocation, sr.config.pickupPincode]);
        if (provider && key === builtFrom) return provider;
        builtFrom = key;
        provider = new ShiprocketProvider({
            email: sr.config.email,
            password: sr.config.password,
            pickupLocation: sr.config.pickupLocation,
            pickupPincode: sr.config.pickupPincode,
        });
        return provider;
    }

    if (chosen === 'shadowfax') {
        const key = JSON.stringify([
            'shadowfax',
            sfx.config.apiToken,
            sfx.config.baseUrl,
            sfx.config.pickupLocation,
            sfx.config.pickupPincode,
            sfx.config.pickupPhone,
            sfx.config.pickupAddress,
            sfx.config.pickupCity,
            sfx.config.pickupState,
        ]);
        if (provider && key === builtFrom) return provider;
        builtFrom = key;
        provider = new ShadowfaxProvider({
            apiToken: sfx.config.apiToken,
            baseUrl: sfx.config.baseUrl,
            pickupLocation: sfx.config.pickupLocation,
            pickupPincode: sfx.config.pickupPincode,
            pickupPhone: sfx.config.pickupPhone,
            pickupAddress: sfx.config.pickupAddress,
            pickupCity: sfx.config.pickupCity,
            pickupState: sfx.config.pickupState,
        });
        return provider;
    }

    if (provider && builtFrom === 'mock') return provider;
    builtFrom = 'mock';
    mock ||= new MockShippingProvider();
    provider = mock;
    return provider;
}

function buildFlash() {
    const forced = String(process.env.SHIPPING_PROVIDER || '').trim().toLowerCase();
    if (forced === 'mock') {
        flashBuiltFrom = 'disabled';
        flashProvider = null;
        return null;
    }
    const { config } = resolveShadowfaxFlashConfig();
    if (!config || !config.enabled || !config.apiToken) {
        flashBuiltFrom = 'disabled';
        flashProvider = null;
        return null;
    }
    const key = JSON.stringify([config.apiToken, config.baseUrl, config.clientCode]);
    if (flashProvider && key === flashBuiltFrom) return flashProvider;
    flashBuiltFrom = key;
    flashProvider = new ShadowfaxFlashProvider({
        apiToken: config.apiToken,
        baseUrl: config.baseUrl,
        clientCode: config.clientCode,
    });
    return flashProvider;
}

/**
 * Active standard courier provider: Shiprocket or Shadowfax (by preference and
 * credentials), else MockShippingProvider. SHIPPING_PROVIDER=mock forces mock.
 */
export function getShippingProvider() {
    if (overridden) return provider;
    return build();
}

/**
 * Active Quick Commerce hyperlocal provider (Shadowfax Flash when enabled and
 * configured, else null so orders dispatch to internal riders).
 */
export function getQuickHyperlocalProvider() {
    if (flashOverridden) return flashProvider;
    return buildFlash();
}

/**
 * Reads the admin panel's shipping settings and rebuilds the providers when
 * they changed. Called at startup, after an admin saves, and every minute.
 */
export async function refreshShippingConfig() {
    try {
        const doc = await BusinessSettings.findOne().select(SHIPPING_SELECT).lean();
        const s = doc?.shiprocket || {};
        const fx = doc?.shadowfax || {};
        adminProviderPref = ['auto', 'shiprocket', 'shadowfax', 'mock'].includes(String(doc?.shippingProvider || ''))
            ? String(doc.shippingProvider)
            : 'auto';
        adminShiprocket = {
            enabled: s.enabled !== false,
            email: String(s.email || '').trim(),
            password: String(s.password || ''),
            pickupLocation: String(s.pickupLocation || '').trim(),
            pickupPincode: String(s.pickupPincode || '').trim(),
        };
        adminShadowfax = {
            enabled: fx.enabled !== false,
            apiToken: String(fx.apiToken || '').trim(),
            baseUrl: String(fx.baseUrl || '').trim(),
            pickupLocation: String(fx.pickupLocation || '').trim(),
            pickupPincode: String(fx.pickupPincode || '').trim(),
            pickupPhone: String(fx.pickupPhone || '').trim(),
            pickupAddress: String(fx.pickupAddress || '').trim(),
            pickupCity: String(fx.pickupCity || '').trim(),
            pickupState: String(fx.pickupState || '').trim(),
            flashEnabled: Boolean(fx.flashEnabled),
            flashApiToken: String(fx.flashApiToken || '').trim(),
            flashBaseUrl: String(fx.flashBaseUrl || '').trim(),
            flashClientCode: String(fx.flashClientCode || '').trim(),
            flashWebhookSecret: String(fx.flashWebhookSecret || ''),
        };
    } catch (err) {
        // Keep the last good settings: a database blip must not drop live shipping to the mock.
        logger.warn(`Shipping settings could not be read: ${err.message}`);
        return getShippingProvider();
    }
    buildFlash();
    return getShippingProvider();
}

/** Starts the once-a-minute refresh (no-op if already running). */
export function startShippingConfigRefresh() {
    if (refreshTimer) return;
    refreshTimer = setInterval(() => { refreshShippingConfig(); }, REFRESH_MS);
    refreshTimer.unref?.();
}

/** Tests swap providers with this; pass nothing to go back to the configured one. */
export function setShippingProvider(p) {
    overridden = Boolean(p);
    provider = p || null;
    builtFrom = '';
}

/** Tests swap the Quick hyperlocal provider with this; pass nothing to restore config. */
export function setQuickHyperlocalProvider(p) {
    flashOverridden = Boolean(p);
    flashProvider = p || null;
    flashBuiltFrom = '';
}
