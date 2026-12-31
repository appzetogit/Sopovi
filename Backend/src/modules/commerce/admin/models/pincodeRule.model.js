import mongoose from 'mongoose';

/**
 * What the platform offers at one pincode. A pincode without a rule follows
 * businessSettings.unlistedPincodes ('allowed' unless an admin changes it).
 */
const pincodeRuleSchema = new mongoose.Schema(
    {
        pincode: { type: String, required: true, unique: true, match: /^[1-9]\d{5}$/ },
        area: { type: String, trim: true, default: '', maxlength: 120 },
        /** Rider delivery. The Quick zone polygon still has to cover the address. */
        quick: { type: Boolean, default: true },
        /** Courier delivery. */
        shop: { type: Boolean, default: true },
        cod: { type: Boolean, default: true },
        /** Stores that deliver here. Empty: every store does. */
        sellerIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Seller' }],
        updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    { collection: 'pincode_rules', timestamps: true },
);
pincodeRuleSchema.index({ sellerIds: 1 });

export const PincodeRule = mongoose.model('PincodeRule', pincodeRuleSchema);
