import { isValidAadhaar, normalizeAadhaar } from '../../../../core/kyc/aadhaar.js';
import { z } from 'zod';
import { ValidationError } from '../../../../core/auth/errors.js';

const phoneSchema = z
    .string()
    .regex(/^[6-9]\d{9}$/, 'Please enter a valid 10-digit Indian phone number');

const emailSchema = z.string().email('Invalid email').optional().or(z.literal(''));

const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;

const normalizeTimeValue = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '';

    const hhmm = raw.match(/^(\d{1,2}):(\d{2})$/);
    if (hhmm) {
        const h = Number(hhmm[1]);
        const m = Number(hhmm[2]);
        if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return '';
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }

    const ampm = raw.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/);
    if (ampm) {
        let h = Number(ampm[1]);
        const m = Number(ampm[2]);
        const p = ampm[3].toUpperCase();
        if (!Number.isFinite(h) || !Number.isFinite(m) || h < 1 || h > 12 || m < 0 || m > 59) return '';
        if (p === 'AM') h = h === 12 ? 0 : h;
        if (p === 'PM') h = h === 12 ? 12 : h + 12;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }

    return '';
};

const timeToMinutes = (value) => {
    const normalized = normalizeTimeValue(value);
    if (!normalized) return null;
    const [h, m] = normalized.split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
};

const sellerRegisterSchema = z.object({
    sellerName: z.string().min(1, 'Seller name is required'),
    ownerName: z.string().min(1, 'Owner name is required'),
    ownerEmail: emailSchema,
    ownerPhone: phoneSchema.optional(),
    primaryContactNumber: phoneSchema.optional(),
    addressLine1: z.string().optional(),
    addressLine2: z.string().optional(),
    area: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    pincode: z.string().optional(),
    landmark: z.string().optional(),
    formattedAddress: z.string().optional(),
    latitude: z.string().optional(),
    longitude: z.string().optional(),
    zoneId: z.string().optional(),
    // 'quick', 'shop' or 'quick,shop' (multipart sends a string); an array is accepted too.
    channels: z.union([z.string(), z.array(z.string())]).optional(),
    openingTime: z.string().optional(),
    closingTime: z.string().optional(),
    estimatedDeliveryTime: z.string().optional(),
    openDays: z
        .string()
        .optional()
        .transform((val) => (val ? val.split(',').map((d) => d.trim()).filter(Boolean) : [])),
    panNumber: z
        .string()
        .regex(panRegex, 'Invalid PAN format')
        .optional()
        .or(z.literal('')),
    nameOnPan: z.string().optional(),
    aadhaarNumber: z
        .string()
        .optional()
        .transform((v) => normalizeAadhaar(v))
        .refine((v) => v === '' || isValidAadhaar(v), 'Invalid Aadhaar number. Check the 12 digits.'),
    nameOnAadhaar: z.string().optional(),
    gstRegistered: z
        .string()
        .optional()
        .transform((val) => val === 'true' || val === '1'),
    gstNumber: z.string().optional(),
    gstLegalName: z.string().optional(),
    gstAddress: z.string().optional(),
    fssaiNumber: z.string().optional(),
    fssaiExpiry: z.string().optional(),
    accountNumber: z.string().optional(),
    ifscCode: z.string().optional(),
    accountHolderName: z.string().optional(),
    accountType: z.string().optional(),
    subscriptionPlan: z.string().optional(),
    subscriptionAmount: z
        .string()
        .optional()
        .transform((val) => {
            const n = Number(String(val || '').trim());
            return Number.isFinite(n) ? n : 0;
        }),
    subscriptionPaidAmount: z
        .string()
        .optional()
        .transform((val) => {
            const n = Number(String(val || '').trim());
            return Number.isFinite(n) ? n : 0;
        }),
    subscriptionDueAmount: z
        .string()
        .optional()
        .transform((val) => {
            const n = Number(String(val || '').trim());
            return Number.isFinite(n) ? n : 0;
        }),
    onboardingFeeAmount: z
        .string()
        .optional()
        .transform((val) => {
            const n = Number(String(val || '').trim());
            return Number.isFinite(n) ? n : 0;
        }),
    onboardingFeePaid: z
        .string()
        .optional()
        .transform((val) => {
            const normalized = String(val || '').trim().toLowerCase();
            return normalized === 'true' || normalized === '1';
        }),
    paymentType: z.string().optional(),
    razorpayOrderId: z.string().optional(),
    razorpayPaymentId: z.string().optional(),
    razorpaySignature: z.string().optional(),
    // Allow pre-uploaded image URLs for background upload flow
    profileImage: z.string().optional(),
    panImage: z.string().optional(),
    aadhaarFrontImage: z.string().optional(),
    aadhaarBackImage: z.string().optional(),
    gstImage: z.string().optional(),
    fssaiImage: z.string().optional(),
    menuImages: z.string().optional(), // can be a stringified array
    coverImage: z.string().optional(),
    galleryImages: z.string().optional() // stringified array of pre-uploaded URLs
});

export const validateSellerRegisterDto = (body) => {
    const result = sellerRegisterSchema.safeParse(body);
    if (!result.success) {
        throw new ValidationError(result.error.errors[0].message);
    }

    const data = result.data;
    const openingMinutes = timeToMinutes(data.openingTime);
    const closingMinutes = timeToMinutes(data.closingTime);
    if (openingMinutes !== null && closingMinutes !== null) {
        if (openingMinutes === closingMinutes) {
            throw new ValidationError('Opening time and closing time cannot be same');
        }
        if (closingMinutes < openingMinutes) {
            throw new ValidationError('Closing time cannot be less than opening time');
        }
    }
    return {
        ...data,
        gstRegistered: data.gstRegistered ?? false
    };
};


/**
 * What a seller may change on an existing offer: which categories it covers
 * (empty: the whole store) and whether it applies without a code.
 */
export const validateUpdateSellerOfferDto = (body = {}) => {
    const out = {};
    if (body.categoryIds !== undefined) {
        if (!Array.isArray(body.categoryIds)) throw new ValidationError('categoryIds must be a list');
        const ids = [...new Set(body.categoryIds.map((id) => String(id || '').trim()).filter(Boolean))];
        if (ids.some((id) => !/^[0-9a-fA-F]{24}$/.test(id))) throw new ValidationError('Invalid category');
        out.categoryIds = ids;
    }
    if (body.autoApply !== undefined) {
        if (typeof body.autoApply !== 'boolean') throw new ValidationError('autoApply must be true or false');
        out.autoApply = body.autoApply;
    }
    if (Object.keys(out).length === 0) throw new ValidationError('Nothing to update');
    return out;
};
