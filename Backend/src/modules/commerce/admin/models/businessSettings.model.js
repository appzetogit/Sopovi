import mongoose from 'mongoose';
import { config } from '../../../../config/env.js';

const businessSettingsSchema = new mongoose.Schema(
    {
        companyName: { type: String, required: true, default: () => config.brand.name },
        // A placeholder until the admin sets a real address in business settings.
        email: { type: String, required: true, default: () => config.brand.supportEmail || 'admin@example.com' },
        phone: {
            countryCode: { type: String, default: '+91' },
            number: { type: String, default: '' }
        },
        address: { type: String, default: '' },
        state: { type: String, default: '' },
        pincode: { type: String, default: '' },
        region: { type: String, default: 'India' },
        logo: {
            url: { type: String, default: '' },
            publicId: { type: String, default: '' }
        },
        favicon: {
            url: { type: String, default: '' },
            publicId: { type: String, default: '' }
        },
        sellerLogo: {
            url: { type: String, default: '' },
            publicId: { type: String, default: '' }
        },
        sellerFavicon: {
            url: { type: String, default: '' },
            publicId: { type: String, default: '' }
        },
        deliveryLogo: {
            url: { type: String, default: '' },
            publicId: { type: String, default: '' }
        },
        deliveryFavicon: {
            url: { type: String, default: '' },
            publicId: { type: String, default: '' }
        },
        powerScanning: {
            user: {
                themeColor: { type: String, default: '#FA0272' },
                fontFamily: { type: String, default: 'Poppins' }
            },
            seller: {
                themeColor: { type: String, default: '#2563EB' },
                fontFamily: { type: String, default: 'Poppins' }
            },
            delivery: {
                themeColor: { type: String, default: '#00B761' },
                fontFamily: { type: String, default: 'Poppins' }
            }
        },
        orderAcceptanceTimeMinutes: { type: Number, default: 4, min: 1, max: 20 },
        /**
         * Shop (courier) delivery window shown to customers, in calendar days,
         * when the courier has no estimate for their pincode.
         */
        standardDeliveryDays: {
            min: { type: Number, default: 2, min: 1, max: 30 },
            max: { type: Number, default: 4, min: 1, max: 30 }
        },
        /**
         * Which ways to pay checkout offers, switched in the admin panel. null means
         * not set yet: the server's ONLINE_PAYMENTS_ENABLED / COD_ENABLED decide.
         */
        paymentSwitches: {
            online: { type: Boolean, default: null },
            cashOnDelivery: { type: Boolean, default: null }
        },
        /** Pincodes without a rule of their own (pincode_rules): served, or not. */
        unlistedPincodes: { type: String, enum: ['allowed', 'blocked'], default: 'allowed' },
        /** Riders enter the store's code to confirm a Quick pickup. */
        requirePickupOtp: { type: Boolean, default: false },
        /** Public social profile links shown in the storefront footer (https only). */
        socialLinks: {
            facebook: { type: String, default: '', trim: true },
            instagram: { type: String, default: '', trim: true },
            x: { type: String, default: '', trim: true },
            youtube: { type: String, default: '', trim: true },
            linkedin: { type: String, default: '', trim: true },
            whatsapp: { type: String, default: '', trim: true }
        },
        /** Days after delivery a customer may ask to return a courier-shipped order. */
        returnWindowDays: { type: Number, default: 7, min: 0, max: 90 },
        /**
         * Google Maps browser key, set once here instead of baked into each
         * build's environment.
         *
         * It is served publicly and that is correct — a Maps browser key is
         * read by the browser and cannot be hidden. What protects it is an
         * HTTP-referrer restriction in the Google Cloud console, not secrecy,
         * so a key pasted here must be restricted to your domains or anyone can
         * spend your quota.
         */
        googleMapsApiKey: { type: String, default: '', trim: true },
        /**
         * Firebase *web* config, set here rather than baked into each build.
         *
         * Every value in this block is public by design: Firebase ships them in
         * the client bundle of every web and mobile app, and they identify the
         * project rather than authorise anything. What guards a Firebase project
         * is its security rules and the API key's referrer/app restrictions, not
         * keeping these strings secret.
         *
         * The service account is emphatically not in here -- see below.
         */
        firebase: {
            apiKey: { type: String, default: '', trim: true },
            authDomain: { type: String, default: '', trim: true },
            projectId: { type: String, default: '', trim: true },
            storageBucket: { type: String, default: '', trim: true },
            messagingSenderId: { type: String, default: '', trim: true },
            appId: { type: String, default: '', trim: true },
            measurementId: { type: String, default: '', trim: true },
            databaseURL: { type: String, default: '', trim: true },
            /** Public half of the VAPID pair. The private half stays with Google. */
            vapidKey: { type: String, default: '', trim: true }
        },
        /**
         * Firebase service account JSON: a server credential that can send push
         * to every device and read the whole database.
         *
         * `select: false` is the point of this field rather than a detail. The
         * public settings endpoint serves findOne() unprojected, so any ordinary
         * field added here becomes world-readable the moment it is written.
         * Excluding it at the schema level means it cannot leak through a call
         * site somebody forgot to project -- it has to be asked for by name,
         * which only the notification service and the admin save path do.
         */
        firebaseServiceAccount: { type: String, default: '', select: false },
        /**
         * Active courier provider preference for Shop (standard) orders.
         * 'auto' picks Shiprocket if configured, else Shadowfax, else mock.
         */
        shippingProvider: {
            type: String,
            enum: ['auto', 'shiprocket', 'shadowfax', 'mock'],
            default: 'auto',
            select: false
        },
        /**
         * Shiprocket API user, set in the admin panel; wins over SHIPROCKET_* in
         * .env. Every field is `select: false` like the service account above,
         * because this document is served publicly: only the shipping provider
         * and the admin shipping endpoints ask for them (SHIPROCKET_SELECT).
         */
        shiprocket: {
            enabled: { type: Boolean, default: true, select: false },
            email: { type: String, default: '', trim: true, select: false },
            password: { type: String, default: '', select: false },
            pickupLocation: { type: String, default: '', trim: true, select: false },
            pickupPincode: { type: String, default: '', trim: true, select: false }
        },
        /**
         * Shadowfax Express (standard courier) + Flash (Quick hyperlocal) credentials.
         * All fields are `select: false` so tokens/secrets never leak publicly.
         */
        shadowfax: {
            enabled: { type: Boolean, default: true, select: false },
            apiToken: { type: String, default: '', select: false },
            baseUrl: { type: String, default: '', trim: true, select: false },
            pickupLocation: { type: String, default: '', trim: true, select: false },
            pickupPincode: { type: String, default: '', trim: true, select: false },
            pickupPhone: { type: String, default: '', trim: true, select: false },
            pickupAddress: { type: String, default: '', trim: true, select: false },
            pickupCity: { type: String, default: '', trim: true, select: false },
            pickupState: { type: String, default: '', trim: true, select: false },
            flashEnabled: { type: Boolean, default: false, select: false },
            flashApiToken: { type: String, default: '', select: false },
            flashBaseUrl: { type: String, default: '', trim: true, select: false },
            flashClientCode: { type: String, default: '', trim: true, select: false },
            flashWebhookSecret: { type: String, default: '', select: false }
        }
    },
    { timestamps: true }
);

export const BusinessSettings = mongoose.model('BusinessSettings', businessSettingsSchema);

/** The projection that loads the Shiprocket login (all of it is select: false). */
export const SHIPROCKET_SELECT = '+shiprocket.enabled +shiprocket.email +shiprocket.password +shiprocket.pickupLocation +shiprocket.pickupPincode';

/** The projection that loads Shadowfax Express + Flash config (all select: false). */
export const SHADOWFAX_SELECT = [
    '+shippingProvider',
    '+shadowfax.enabled',
    '+shadowfax.apiToken',
    '+shadowfax.baseUrl',
    '+shadowfax.pickupLocation',
    '+shadowfax.pickupPincode',
    '+shadowfax.pickupPhone',
    '+shadowfax.pickupAddress',
    '+shadowfax.pickupCity',
    '+shadowfax.pickupState',
    '+shadowfax.flashEnabled',
    '+shadowfax.flashApiToken',
    '+shadowfax.flashBaseUrl',
    '+shadowfax.flashClientCode',
    '+shadowfax.flashWebhookSecret',
].join(' ');

export const SHIPPING_SELECT = `${SHIPROCKET_SELECT} ${SHADOWFAX_SELECT}`;
