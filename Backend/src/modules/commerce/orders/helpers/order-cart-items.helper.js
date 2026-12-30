import mongoose from 'mongoose';
import { Product } from '../../admin/models/product.model.js';
import { commissionSplit, loadCommission } from '../../shared/commission.js';
import { gstRateFor, loadCategoryGst } from '../../shared/categoryGst.js';
import { ValidationError } from '../../../../core/auth/errors.js';
import {
  effectiveStockFor,
  isSellerApprovedFor,
  productChannelEnabled,
  variantChannelEnabled,
} from '../../shared/channels.js';

const CHANNEL_LABEL = { quick: 'Quick', shop: 'Shop' };

/** A 400 whose body says which line failed and why, for the storefront to act on. */
const lineError = (message, { productId, variantId = null, channel, reason, available }) =>
  new ValidationError(message, {
    productId: String(productId),
    variantId: variantId ? String(variantId) : null,
    channel,
    reason,
    // How many can still be ordered, when the refusal is about quantity.
    ...(available !== undefined ? { available } : {}),
  });

/**
 * Units asked for per product across all its lines. maxQtyPerOrder is a cap
 * per product, and two sizes of one product are two lines.
 */
export function quantityByProduct(items = []) {
  const totals = new Map();
  for (const rawItem of Array.isArray(items) ? items : []) {
    const itemId = String(rawItem?.itemId || rawItem?.id || '').trim();
    if (!itemId) continue;
    const quantity = Math.max(1, Number(rawItem?.quantity) || 1);
    totals.set(itemId, (totals.get(itemId) || 0) + quantity);
  }
  return totals;
}

function toObjectIds(ids = []) {
  return [...new Set(ids)]
    .map((id) => String(id || '').trim())
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));
}

/** The line's prices. `price` is the customer's; `sellerPrice` and the commission are kept with it. */
function resolveProductPrice(productDoc, rawItem, commission) {
  const variantId = String(rawItem?.variantId || '').trim();
  const variants = Array.isArray(productDoc?.variants) ? productDoc.variants : [];

  if (variantId) {
    const variant = variants.find((entry) => String(entry?._id) === variantId);
    if (!variant || variant.isActive === false) {
      throw new ValidationError(`${productDoc.name} is no longer available in the selected option`);
    }
    const split = commissionSplit(Number(variant.price) || 0, productDoc, variant, commission);
    const { price } = split;
    const otherPrice = Number(variant.otherPrice) || 0;
    return {
      ...split,
      otherPrice: otherPrice > price ? otherPrice : 0,
      variantId,
      variantName: String(variant.name || rawItem?.variantName || '').trim(),
      variantPrice: price,
      variantAttributes: Array.isArray(variant.attributes)
        ? variant.attributes.map((a) => ({ name: a.name, value: a.value }))
        : [],
      sku: String(variant.sku || productDoc.sku || ''),
      variant,
    };
  }

  if (variants.length > 0) {
    throw new ValidationError(`Please select an option for ${productDoc.name}`);
  }

  const split = commissionSplit(Number(productDoc.price) || 0, productDoc, null, commission);
  const { price } = split;
  const otherPrice = Number(productDoc.otherPrice) || 0;
  return {
    ...split,
    otherPrice: otherPrice > price ? otherPrice : 0,
    variantId: '',
    variantName: '',
    variantPrice: price,
    variantAttributes: [],
    sku: String(productDoc.sku || ''),
    variant: null,
  };
}

/**
 * Resolves and checks a store's cart lines for one channel ('quick' | 'shop').
 * A line is refused (400 with { productId, variantId, channel, reason }) when
 * the seller is not approved for the channel, the product or variant is not
 * listed in it, or the channel's stock is short.
 */
export async function resolveOrderCartItems(sellerId, rawItems = [], { channel = 'quick', seller = null } = {}) {
  const items = Array.isArray(rawItems) ? rawItems : [];
  if (!items.length) throw new ValidationError('At least one item required');

  const rId = new mongoose.Types.ObjectId(String(sellerId));
  const itemIds = toObjectIds(items.map((item) => item.itemId || item.id));

  const productDocs = itemIds.length
    ? await Product.find({
        sellerId: rId,
        _id: { $in: itemIds },
        approvalStatus: 'approved',
      }).lean()
    : [];

  const [commission, categoryGst] = await Promise.all([
    loadCommission(),
    loadCategoryGst(productDocs.map((doc) => doc.categoryId)),
  ]);
  const productById = new Map(productDocs.map((doc) => [String(doc._id), doc]));

  const resolved = [];
  const totalByProduct = quantityByProduct(items);

  for (const rawItem of items) {
    const itemId = String(rawItem?.itemId || rawItem?.id || '').trim();
    const quantity = Math.max(1, Number(rawItem?.quantity) || 1);

    if (!itemId || !mongoose.Types.ObjectId.isValid(itemId)) {
      throw new ValidationError('One or more cart items are invalid');
    }

    const productDoc = productById.get(itemId);
    if (productDoc) {
      if (seller && !isSellerApprovedFor(seller, channel)) {
        throw lineError(
          `${seller.sellerName || 'This store'} does not sell in ${CHANNEL_LABEL[channel]}`,
          { productId: itemId, variantId: rawItem?.variantId || null, channel, reason: 'seller_not_approved' },
        );
      }
      if (!productChannelEnabled(productDoc, channel)) {
        throw lineError(
          `${productDoc.name} is not available in ${CHANNEL_LABEL[channel]}`,
          { productId: itemId, variantId: rawItem?.variantId || null, channel, reason: 'not_in_channel' },
        );
      }
      if (productDoc.isAvailable === false) {
        throw new ValidationError(`${productDoc.name} is currently unavailable`);
      }

      // Cheap pre-checks so the customer is told at checkout rather than after
      // the reservation fails. Stock is still claimed atomically at order
      // creation -- this read is a courtesy, not the guard.
      const cap = Number(productDoc.maxQtyPerOrder);
      const productTotal = totalByProduct.get(itemId) || quantity;
      if (Number.isFinite(cap) && cap > 0 && productTotal > cap) {
        throw lineError(
          `You can order at most ${cap} of ${productDoc.name}`,
          { productId: itemId, variantId: rawItem?.variantId || null, channel, reason: 'max_per_order', available: cap },
        );
      }

      const { variant, ...pricing } = resolveProductPrice(productDoc, rawItem, commission);
      const label = variant ? `${productDoc.name} (${variant.name})` : productDoc.name;
      if (variant && !variantChannelEnabled(productDoc, variant, channel)) {
        throw lineError(
          `${label} is not available in ${CHANNEL_LABEL[channel]}`,
          { productId: itemId, variantId: variant._id, channel, reason: 'variant_not_in_channel' },
        );
      }

      // The channel's count: the variant's own when it has one, else the product's.
      const onHand = effectiveStockFor(productDoc, variant, channel);
      if (onHand !== null && Number(onHand) < quantity) {
        throw lineError(
          Number(onHand) > 0
            ? `Only ${Number(onHand)} left of ${label}. Please reduce the quantity.`
            : `${label} just went out of stock`,
          { productId: itemId, variantId: variant?._id || null, channel, reason: 'out_of_stock', available: Math.max(0, Number(onHand)) },
        );
      }

      resolved.push({
        itemId,
        name: String(productDoc.name || rawItem?.name || 'Item').trim(),
        ...pricing,
        quantity,
        // Carried onto the line so tax is computed per product rather than at
        // one rate for the whole basket: the product's own rate, else its
        // category's. null defers to the order-wide rate.
        gstRate: gstRateFor(productDoc, pricing.price, categoryGst),
        brand: String(productDoc.brand || ''),
        packSize: String(productDoc.packSize || ''),
        // Snapshotted so category reporting survives a rename or a delete.
        categoryId: productDoc.categoryId || null,
        categoryName: String(productDoc.categoryName || ''),
        // true / false for the veg / non-veg mark, null where the product has none.
        isVeg: productDoc.foodType ? productDoc.foodType === 'Veg' : null,
        image: String(variant?.images?.[0] || productDoc.image || rawItem?.image || ''),
        notes: String(rawItem?.notes || ''),
      });
      continue;
    }

    // An id that exists but belongs to somebody else is a mixed-seller cart,
    // not a missing product. Both used to say "no longer available", which sent
    // the customer looking for a stock problem that was never there.
    //
    // An order carries one sellerId, one delivery fee and one rider, so a
    // basket spanning two sellers cannot be placed as it stands.
    // ponytail: reject and say so. Splitting into an order per seller is the
    // real answer, and it is a much bigger change -- separate fees, separate
    // dispatch, separate cancellation and refund per part.
    const foreign = await Product.findById(itemId).select('name sellerId').lean();
    if (foreign?._id && String(foreign.sellerId) !== String(rId)) {
      throw new ValidationError(
        `${foreign.name} is sold by a different seller. Please order from one seller at a time.`,
      );
    }

    throw new ValidationError(
      `${String(rawItem?.name || 'An item')} is no longer available from this seller`,
    );
  }

  return resolved;
}
