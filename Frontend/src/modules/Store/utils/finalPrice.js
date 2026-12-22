/**
 * The price a storefront shows before the cart: the customer's price, worked out
 * by the server and sent as `finalPrice` (and as `price`, which goes in the
 * cart). GST and fees are added in the cart's bill.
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

/** 550 -> "550", 658.9 -> "658.90": paise only when there are some, always two digits. */
export const priceText = (value) => {
  const n = Math.round((Number(value) || 0) * 100) / 100
  return n.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })
}
