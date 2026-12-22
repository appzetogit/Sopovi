/**
 * The "final price" storefronts show from the first screen: what one unit costs
 * at checkout when it is the only thing ordered, i.e. its price, its GST and the
 * order's platform fee.
 *
 * It is for display only. `price` stays the seller's price: carts, orders,
 * commission and invoices all work from that, and the cart's bill still lists
 * the GST and the fee on their own lines. The fee is charged once per order, so
 * a cart of several items costs less than its final prices added up, never more.
 * Not included, because they depend on the address or the customer's choice:
 * delivery charges and the quick delivery surcharge.
 */
import { computeItemsTax, loadActiveFeeSettings } from '../orders/services/order-pricing.service.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** { gstRate, platformFee } that apply now. */
export async function loadPriceCharges() {
    const fees = await loadActiveFeeSettings();
    return { gstRate: Number(fees.gstRate) || 0, platformFee: Math.max(0, Number(fees.platformFee) || 0) };
}

/** `gstRate` is the product's own slab; null or undefined uses the order-wide rate. */
export function finalPriceOf(price, gstRate, charges) {
    const base = Number(price);
    if (!Number.isFinite(base) || base <= 0) return null;
    const tax = computeItemsTax([{ price: base, quantity: 1, gstRate }], { subtotal: base, fallbackRate: charges.gstRate });
    return round2(base + tax + charges.platformFee);
}

/**
 * Adds `finalPrice` to a product as sent to a storefront, and to each of its
 * variants. The product's is for the price a card shows: `displayPrice` (the
 * cheapest option) when there is one, else `price`.
 */
export function withFinalPrices(product, gstRate, charges) {
    const priced = (list) => list.map((v) => ({ ...v, finalPrice: finalPriceOf(v.price, gstRate, charges) }));
    return {
        ...product,
        finalPrice: finalPriceOf(product.displayPrice ?? product.price, gstRate, charges),
        ...(Array.isArray(product.variants) ? { variants: priced(product.variants) } : {}),
        ...(Array.isArray(product.variations) ? { variations: priced(product.variations) } : {}),
    };
}

/** finalPriceOf as a MongoDB expression, for filters and sorting. Rounds half up, as Math.round does. */
export const finalPriceExpression = (price, charges) => ({
    $add: [
        price,
        { $floor: { $add: [{ $multiply: [price, { $divide: [{ $ifNull: ['$gstRate', charges.gstRate] }, 100] }] }, 0.5] } },
        charges.platformFee,
    ],
});
