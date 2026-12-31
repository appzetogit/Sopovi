import { z } from 'zod';
import { ValidationError } from '../../../../core/auth/errors.js';

const orderItemSchema = z.object({
    itemId: z.string().min(1, 'Item id required'),
    name: z.string().min(1, 'Item name required'),
    variantId: z.string().optional(),
    variantName: z.string().optional(),
    variantPrice: z.number().min(0).optional(),
    price: z.number().min(0),
    otherPrice: z.number().min(0).optional(),
    quantity: z.number().int().min(1),
    isVeg: z.boolean().nullable().optional(),
    image: z.string().optional(),
    notes: z.string().optional()
});

const addressSchema = z.object({
    label: z.enum(['Home', 'Office', 'Other']).optional(),
    name: z.string().optional(),
    fullName: z.string().optional(),
    street: z.string().min(1, 'Street required'),
    additionalDetails: z.string().optional(),
    city: z.string().min(1, 'City required'),
    state: z.string().min(1, 'State required'),
    zipCode: z.string().optional(),
    phone: z.string().optional(),
    // Flat coordinates are accepted alongside the nested GeoJSON pair. The
    // saved-address API returns them flat and /orders/calculate reads them that
    // way, so a client handing an address from one endpoint to the other had
    // them silently stripped here by Zod and placed an order with no location
    // at all -- which the 2dsphere index then rejected with a raw driver error.
    latitude: z.coerce.number().min(-90).max(90).optional(),
    longitude: z.coerce.number().min(-180).max(180).optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    location: z
        .object({
            type: z.literal('Point').optional(),
            coordinates: z.tuple([z.number(), z.number()]).optional()
        })
        .optional()
});

const pricingSchema = z.object({
    subtotal: z.number().min(0),
    tax: z.number().min(0).optional(),
    packagingFee: z.number().min(0).optional(),
    deliveryFee: z.number().min(0).optional(),
    platformFee: z.number().min(0).optional(),
    discount: z.number().min(0).optional(),
    total: z.number().min(0),
    currency: z.string().optional(),
    couponCode: z.string().nullable().optional()
});

export function validateCalculateOrderDto(body) {
    const schema = z.object({
        items: z.array(orderItemSchema).min(1, 'At least one item required'),
        sellerId: z.string().min(1, 'Seller id required'),
        deliveryAddressId: z.string().optional(),
        zoneId: z.string().optional(),
        couponCode: z.string().optional(),
        deliveryFleet: z.string().optional(),
        deliveryMode: z.enum(['basic', 'quick']).optional(),
        fulfilmentMode: z.enum(['quick', 'standard']).optional(),
        deliveryAddress: z
            .object({
                location: z
                    .object({
                        coordinates: z.tuple([z.number(), z.number()]).optional()
                    })
                    .optional()
            })
            .passthrough()
            .optional(),
        /** How the customer will pay, once picked: prices the online payment offer. */
        paymentMethod: z.string().max(20).optional(),
        scheduledAt: z.string().datetime().optional()
    });
    const result = schema.safeParse(body);
    if (!result.success) {
        const first = result.error.issues?.[0];
        const path = first?.path?.length ? first.path.join('.') : '';
        const msg = path ? `${path}: ${first?.message || 'Validation failed'}` : first?.message || 'Validation failed';
        throw new ValidationError(msg);
    }
    return result.data;
}

export function validateCreateOrderDto(body) {
    const schema = z.object({
        items: z.array(orderItemSchema).min(1, 'At least one item required'),
        address: addressSchema,
        sellerId: z.string().min(1, 'Seller id required'),
        sellerName: z.string().optional(),
        customerName: z.string().optional(),
        customerPhone: z.string().optional(),
        pricing: pricingSchema,
        deliveryFleet: z.string().optional(),
        note: z.string().optional(),
        deliveryInstructions: z.string().optional(),
        deliveryMode: z.enum(['basic', 'quick']).optional(),
        fulfilmentMode: z.enum(['quick', 'standard']).optional(),
        // 'cash' is true COD, collected as notes at the door.
        // 'razorpay_qr' is the same pay-at-delivery flow, collected by QR instead.
        // 'cash' is accepted here regardless so the service can return the friendly
        // "not available" message when COD_ENABLED is off, rather than a generic
        // enum error that names every method.
        paymentMethod: z.enum(['razorpay', 'razorpay_qr', 'card', 'wallet', 'cash'], {
            errorMap: () => ({ message: 'Unsupported payment method' }),
        }),
        /** The online payment offer the customer was shown; a smaller one now is refused with 409. */
        OfferOnline: z.number().min(0).optional(),
        zoneId: z.string().nullable().optional(),
        scheduledAt: z.string().datetime().optional(),
        /** When the customer would like a Shop parcel: { date: 'YYYY-MM-DD', slot }. */
        deliveryPreference: z.object({ date: z.string().max(10).nullish(), slot: z.string().max(20).nullish() }).nullish(),
        /** Reseller link click this order came through (see core/reseller). */
        resellerRef: z.string().max(64).optional()
    });
    const result = schema.safeParse(body);
    if (!result.success) {
        const msg = result.error.errors?.[0]?.message || 'Validation failed';
        throw new ValidationError(msg);
    }
    return result.data;
}

export function validateVerifyPaymentDto(body) {
    const schema = z.object({
        orderId: z.string().min(1, 'Order id required'),
        razorpayOrderId: z.string().min(1, 'Razorpay order id required'),
        razorpayPaymentId: z.string().min(1, 'Razorpay payment id required'),
        razorpaySignature: z.string().min(1, 'Razorpay signature required')
    });
    const result = schema.safeParse(body);
    if (!result.success) {
        const msg = result.error.errors?.[0]?.message || 'Validation failed';
        throw new ValidationError(msg);
    }
    return result.data;
}

export function validateCancelOrderDto(body) {
    const schema = z.object({
        reason: z.string().trim().min(1, 'Tell us why you are cancelling').max(300)
    });
    const result = schema.safeParse(body || {});
    if (!result.success) {
        throw new ValidationError(result.error.errors?.[0]?.message || 'Validation failed');
    }
    return result.data;
}

export function validateOrderStatusDto(body) {
    const schema = z.object({
        orderStatus: z.enum([
            'confirmed',
            'preparing',
            'ready_for_pickup',
            'picked_up',
            'delivered',
            'cancelled_by_seller'
        ]),
        note: z.string().max(300).optional(),
        /** Why the store rejects an order; required for a Shop order it never accepted. */
        reason: z.enum(['out_of_stock', 'size_unavailable', 'cannot_ship', 'other']).optional()
    });
    const result = schema.safeParse(body);
    if (!result.success) {
        throw new ValidationError(result.error.errors?.[0]?.message || 'Validation failed');
    }
    return result.data;
}

export function validateAssignDeliveryDto(body) {
    const schema = z.object({
        deliveryPartnerId: z.string().min(1, 'Delivery partner id required')
    });
    const result = schema.safeParse(body);
    if (!result.success) {
        throw new ValidationError(result.error.errors?.[0]?.message || 'Validation failed');
    }
    return result.data;
}

export function validateDispatchSettingsDto(body) {
    const schema = z.object({
        dispatchMode: z.enum(['auto', 'manual']).optional(),
        maxOrdersPerRider: z.coerce.number().int().min(1).max(10).optional(),
        multiOrderTrips: z.boolean().optional(),
        manualAlertMinutes: z.coerce.number().int().min(1).max(60).optional(),
        manualFallbackMinutes: z.coerce.number().int().min(0).max(120).optional(),
    }).refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
    const result = schema.safeParse(body);
    if (!result.success) {
        throw new ValidationError(result.error.errors?.[0]?.message || 'Validation failed');
    }
    return result.data;
}

export function validateOrderRatingsDto(body) {
    const schema = z.object({
        sellerRating: z.number().min(1).max(5),
        deliveryPartnerRating: z.number().min(1).max(5).optional(),
        sellerComment: z.string().max(500).optional(),
        deliveryPartnerComment: z.string().max(500).optional(),
        // Per-dish ratings. Optional, so a customer can rate the seller
        // without being forced to score every item.
        itemRatings: z
            .array(
                z.object({
                    itemId: z.string().min(1),
                    rating: z.number().min(1).max(5),
                    comment: z.string().max(500).optional()
                })
            )
            .max(50)
            .optional()
    });
    const result = schema.safeParse(body || {});
    if (!result.success) {
        throw new ValidationError(result.error.errors?.[0]?.message || 'Validation failed');
    }
    return result.data;
}

/** Delivery partner rating the customer after handover. */
export function validateCustomerRatingDto(body) {
    const schema = z.object({
        rating: z.number().min(1).max(5),
        comment: z.string().max(500).optional()
    });
    const result = schema.safeParse(body || {});
    if (!result.success) {
        throw new ValidationError(result.error.errors?.[0]?.message || 'Validation failed');
    }
    return result.data;
}
