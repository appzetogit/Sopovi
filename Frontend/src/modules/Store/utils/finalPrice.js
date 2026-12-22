/**
 * Storefronts show the final price from the first screen: price + GST + the
 * order's platform fee, worked out by the server as `finalPrice`. Use these for
 * showing, sorting and "% off" only. What goes into the cart stays `price` (the
 * seller's), because the cart's bill adds GST and the fee on their own lines.
 */
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v))

const basePrice = (p) => num(p?.displayPrice) ?? num(p?.price) ?? num(p?.variants?.[0]?.price) ?? 0

/** The price to show for a product, or for one of its variants. */
export const shownPrice = (product, variant = null) =>
  variant ? num(variant.finalPrice) ?? num(variant.price) ?? shownPrice(product) : num(product?.finalPrice) ?? basePrice(product)

/**
 * The price to cross out: the MRP, else the seller's "other price", which is the
 * only one most products have. 0 when there is none. Without a variant, it is the
 * one of the cheapest option, the same option the card's price is for.
 */
export const comparePrice = (product, variant = null) => {
  let option = variant
  if (!option) {
    for (const v of Array.isArray(product?.variants) ? product.variants : []) {
      if (v?.isActive !== false && (!option || Number(v.price) < Number(option.price))) option = v
    }
  }
  const candidates = [option?.mrp, option?.otherPrice, product?.mrp, product?.otherPrice, product?.originalPrice]
  return candidates.map(num).find((n) => n > 0) ?? 0
}

/** True when the shown price has GST or the platform fee in it. */
export const includesCharges = (product, variant = null) =>
  shownPrice(product, variant) > (variant ? num(variant.price) ?? 0 : basePrice(product))

export const CHARGES_NOTE = "Incl. GST & platform fee"
