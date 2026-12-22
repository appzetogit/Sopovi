/**
 * `finalPrice` is the price a storefront shows before the cart: the customer's
 * price, with commission in it (see commission.js). GST, the platform fee and
 * delivery are added in the cart, on their own lines.
 *
 * It equals `price` (or `displayPrice`, the cheapest option, where a product has
 * one). It stays a field of its own because the apps read it.
 */
import { customerPriceExpression, forCustomer, loadCommission } from './commission.js';

export { loadCommission as loadPriceCharges, forCustomer };

/** Adds `finalPrice` to a product already priced with forCustomer, and to its variants. */
export function withFinalPrices(product) {
    const priced = (list) => list.map((v) => ({ ...v, finalPrice: v.price ?? null }));
    return {
        ...product,
        finalPrice: product.displayPrice ?? product.price ?? null,
        ...(Array.isArray(product.variants) ? { variants: priced(product.variants) } : {}),
        ...(Array.isArray(product.variations) ? { variations: priced(product.variations) } : {}),
    };
}

/** The customer's price of the product itself, and of a variant bound to `$$v`. */
export const productPriceExpression = (commission) => customerPriceExpression('$price', '$mrp', commission);
export const variantPriceExpression = (commission) =>
    customerPriceExpression('$$v.price', { $cond: [{ $gt: ['$$v.mrp', 0] }, '$$v.mrp', '$mrp'] }, commission);
