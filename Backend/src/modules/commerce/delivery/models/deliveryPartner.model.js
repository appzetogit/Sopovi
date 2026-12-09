import { adminScopePlugin } from '../../../../core/scope/adminScope.js';
import { accountStatusPlugin } from '../../../../core/kyc/accountStatus.plugin.js';
import mongoose from 'mongoose';

const normalizeRatingValue = (value) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return 0;
    return Math.max(0, Math.min(5, Number(numeric.toFixed(1))));
};

const deliveryPartnerSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true
        },
        phone: {
            type: String,
            required: true,
            trim: true,
            unique: true
        },
        email: { type: String, trim: true },
        countryCode: {
            type: String,
            default: '+91'
        },
        address: {
            type: String
        },
        city: {
            type: String
        },
        state: {
            type: String
        },
        vehicleType: {
            type: String
        },
        vehicleName: {
            type: String
        },
        vehicleNumber: {
            type: String,
            unique: true,
            sparse: true,
            trim: true,
            uppercase: true
        },
        panNumber: {
            type: String
        },
        aadharNumber: {
            type: String
        },
        drivingLicenseNumber: {
            type: String,
            trim: true
        },
        profilePhoto: {
            type: String
        },
        fcmTokens: {
            type: [String],
            default: []
        },
        fcmTokenMobile: {
            type: [String],
            default: []
        },
        aadharPhoto: {
            type: String
        },
        panPhoto: {
            type: String
        },
        drivingLicensePhoto: {
            type: String
        },
        // Vehicle Registration Certificate (optional at sign-up).
        rcNumber: {
            type: String,
            trim: true,
            uppercase: true
        },
        rcPhoto: {
            type: String
        },
        // Live selfie taken at sign-up for identity verification. Kept apart
        // from profilePhoto, which the rider can change later.
        selfiePhoto: {
            type: String
        },
        status: {
            type: String,
            enum: ['pending', 'approved', 'rejected', 'deactivated'],
            default: 'pending'
        },
        rejectionReason: { type: String },
        rejectedAt: { type: Date },
        approvedAt: { type: Date },
        bankAccountHolderName: { type: String },
        bankAccountNumber: { type: String },
        bankIfscCode: { type: String },
        bankName: { type: String },
        upiId: { type: String },
        upiQrCode: { type: String },
        availabilityStatus: {
            type: String,
            enum: ['online', 'offline'],
            default: 'offline'
        },
        lastLocation: {
            type: { type: String, enum: ['Point'] },
            coordinates: { type: [Number] }
        },
        lastLat: { type: Number },
        lastLng: { type: Number },
        lastLocationAt: { type: Date },
        // The zone (hub) this rider works from; used for admin zone access.
        zoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'Zone', default: null, index: true },
        referralCode: { type: String, index: true },
        referredBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'DeliveryPartner',
            default: null,
            index: true
        },
        referralCount: { type: Number, default: 0, min: 0 },
        // Admin-defined dynamic registration answers, keyed by field.key.
        customFields: { type: mongoose.Schema.Types.Mixed, default: {} },
        // Admin-defined document uploads, keyed by field.key → stored URL.
        customDocuments: { type: mongoose.Schema.Types.Mixed, default: {} },
        rating: {
            type: Number,
            default: 0,
            min: 0,
            max: 5,
            set: normalizeRatingValue
        },
        totalRatings: { type: Number, default: 0, min: 0 },
        // Lifetime count of completed deliveries, shown on the customer tracking screen.
        totalDeliveries: { type: Number, default: 0, min: 0 },
        /**
         * Bumped on every successful login, and embedded in the JWT that login
         * issues. A token whose version is behind the stored one is rejected, so
         * signing in on a new device silently invalidates every older device
         * rather than leaving the account live in two places at once.
         */
        tokenVersion: { type: Number, default: 0 }
    },
    {
        collection: 'delivery_partners',
        timestamps: true
    }
);

// Indices
deliveryPartnerSchema.index({ lastLocation: '2dsphere' });

// Shared account status, status history and per-document KYC (core/kyc).
deliveryPartnerSchema.plugin(accountStatusPlugin, { type: 'rider' });

deliveryPartnerSchema.plugin(adminScopePlugin, { kind: 'rider' });

export const DeliveryPartner = mongoose.model('DeliveryPartner', deliveryPartnerSchema);

