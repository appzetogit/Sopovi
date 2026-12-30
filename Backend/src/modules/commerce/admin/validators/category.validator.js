import { z } from 'zod';
import { ValidationError } from '../../../../core/auth/errors.js';

const booleanQuerySchema = z.preprocess((value) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true') return true;
        if (normalized === 'false') return false;
    }
    return value;
}, z.boolean());

const listSchema = z.object({
    search: z.string().optional(),
    zoneId: z.string().optional(),
    /** Only the categories this store may file products under (admin product form). */
    sellerId: z.string().max(100).optional(),
    isApproved: booleanQuerySchema.optional(),
    approvalStatus: z.enum(['pending', 'approved', 'rejected']).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(1000).optional()
});

const upsertSchema = z.object({
    name: z.string().min(1, 'Category name is required').max(200).optional(),
    image: z.string().max(2000).optional(),
    type: z.string().max(100).optional(),
    zoneId: z.string().max(100).optional(),
    status: z.boolean().optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.coerce.number().int().optional(),
    /** Empty string clears the parent, promoting a subcategory back to top level. */
    parentId: z.string().max(100).optional(),
    /** Empty string or null clears it. */
    attributeSetId: z.string().max(100).nullable().optional(),
    requiresFssai: booleanQuerySchema.optional(),
    /** Empty string or null clears it (no category commission). */
    commissionPercent: z.union([z.literal(''), z.null(), z.coerce.number().min(0).max(100)]).optional(),
    /** GST of the category; empty string or null clears it. '' is tested first: coercing it would give 0. */
    gstRate: z.union([z.literal(''), z.null(), z.coerce.number().min(0).max(100)]).optional(),
    gstAbovePrice: z.union([z.literal(''), z.null(), z.coerce.number().min(0).max(10000000)]).optional(),
    gstRateAbove: z.union([z.literal(''), z.null(), z.coerce.number().min(0).max(100)]).optional()
});

const rejectSchema = z.object({
    reason: z.string().min(1, 'Rejection reason is required').max(500)
});

export const validateCategoryListQuery = (query) => {
    const result = listSchema.safeParse(query);
    if (!result.success) {
        throw new ValidationError(result.error.errors[0]?.message || 'Invalid query');
    }
    return result.data;
};

export const validateCategoryUpsertDto = (body) => {
    const result = upsertSchema.safeParse(body);
    if (!result.success) {
        throw new ValidationError(result.error.errors[0]?.message || 'Invalid category data');
    }
    const d = result.data;
    // Normalize active flag: frontend uses `status`
    const isActive = d.isActive !== undefined ? d.isActive : (d.status !== undefined ? d.status : undefined);
    return { ...d, isActive };
};

export const validateCategoryRejectDto = (body) => {
    const result = rejectSchema.safeParse(body);
    if (!result.success) {
        throw new ValidationError(result.error.errors[0]?.message || 'Invalid category rejection data');
    }
    return result.data;
};

