# Flutter integration: customer price and % OFF (customer app)

**Changed on 22 Dec 2026.** The platform's commission is now added **on top of** the
seller's price, and GST and fees are shown only in the cart. A seller who lists ₹500 at
10% commission is paid ₹500; the customer sees **₹550** everywhere before the cart.

| Screen | Shows |
| --- | --- |
| Home, category, search, store, product page, wishlist | **₹550** |
| Cart, bill details | 550 + GST 110 + platform fee 120 = ₹780, plus delivery |

The server works this out. The app shows and sends what it gets.

**If you built the earlier version of this file:** `finalPrice` no longer contains GST and
the platform fee. It is now equal to `price`, so your screens show the new price without a
code change. Remove the "Incl. GST & platform fee" line.

This touches only the **customer app**. The seller and delivery apps do not change.

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) for the base URL, response envelope
and tokens. Every path below is under `/api/v1`.

| Environment | API base |
| --- | --- |
| Staging | `https://staging.sopovi.com/api/v1` (may still run the older rule) |
| Live | `https://sopovi.com/api/v1` (new rule once the owner releases it) |

**The short version**

1. Show `finalPrice` (or `price`: they are equal) on every product card and page.
2. Put `price` in the cart.
3. Cross out `mrp`, or `otherPrice` when there is no `mrp`, and work out "% OFF" from the
   price you show.
4. Never add commission, GST or fees in the app.

---

## 1. The price fields

Every customer product response has `price` and `finalPrice` (rupees) on the product **and**
on every entry of `variants` and `variations`.

```
price = finalPrice = seller's price + commission       (one unit, before GST and fees)
              550  =      500       +    50
```

| Field | Meaning | Use it for |
| --- | --- | --- |
| `price` | What the customer pays for one, before GST and fees | Screens, cart and orders |
| `displayPrice` | The cheapest variant's `price` (search, product page and recommendations only) | Nothing new; `finalPrice` replaces it on screen |
| **`finalPrice`** | The same as `price`. Kept for apps that already read it | Everything the customer sees before the cart |
| `mrp` | Printed price, may be `null` | The struck price and "% OFF" |
| `otherPrice` | Compare-at price, `0` when there is none. **Most products have this and no `mrp`** | The struck price and "% OFF" when there is no `mrp` |
| `gstRate` | The product's own GST %, `null` means the default rate (only in some responses) | Do not calculate with it |

Things to know:

- On a product with variants, the product's own `finalPrice` is for its **cheapest**
  option.
- It can have paise (for example `658.9`). Show it as ₹658.90, do not round it.
- It can be `null` or missing: an older server, or a product with no valid price.
  Fall back to `price`.
- It does **not** include GST, the platform fee, delivery or the quick delivery extra.
  Those are lines in the cart's bill.
- The commission and the seller's own price are **never** sent to the customer app.

---

## 2. Where it is in each response

All of these are inside the usual `{ success, message, data }` envelope.

| Screen | Request | Path to the products |
| --- | --- | --- |
| Home, category lists | `GET /catalog/products` | `data.products[]` |
| Search, listing, deals | `GET /catalog/search/products` | `data.products[]` |
| Product page | `GET /catalog/products/:id` | `data.product` |
| Store page | `GET /catalog/stores/:id/products` | `data.menu.sections[].items[]` |
| "You may also like", cart suggestions | `GET /catalog/products/:id/recommendations` | `data.products[]` (no `variants`, only `hasVariants`) |
| Wishlist | `GET /user/favorites` | `data.products[]` |
| Saved for later | `GET /user/saved-for-later` | `data.items[]` |

An example (seller's price 1500, commission 10%):

```json
{
  "_id": "6b17d744dc8a5a770116b880",
  "name": "Cotton Kurta",
  "price": 1650,
  "displayPrice": 1650,
  "finalPrice": 1650,
  "mrp": null,
  "variants": [
    {
      "_id": "6b17d744dc8a5a770116b881",
      "name": "M",
      "price": 1650,
      "finalPrice": 1650,
      "mrp": 1875,
      "isActive": true,
      "inStock": true
    }
  ]
}
```

Note that here `mrp` is only on the variant.

Two responses have a slightly different shape:

- **Saved for later** items have `productId`, `variantId` and `variantName` instead of a
  product with variants. They have `price`, `finalPrice` and `otherPrice`, but no `mrp`.
- **Recommendations** have no `otherPrice`. Their `mrp` already holds the price to cross
  out. When the product has none, `mrp` equals `price`, so nothing is crossed out.

---

## 3. Dart: model and price helper

Add `finalPrice` to the product and variant models. Prices can arrive as `int` or
`double`, so always parse through `num`.

```dart
double? toPrice(dynamic v) {
  if (v is num) return v.toDouble();
  if (v is String) return double.tryParse(v);
  return null;
}

class ProductVariant {
  final String id;
  final String name;
  final double price; // what the customer sees; goes in the cart
  final double? finalPrice; // the same number
  final double? mrp;
  final double? otherPrice;
  final bool isActive;
  final bool inStock;

  const ProductVariant({
    required this.id,
    required this.name,
    required this.price,
    this.finalPrice,
    this.mrp,
    this.otherPrice,
    this.isActive = true,
    this.inStock = true,
  });

  factory ProductVariant.fromJson(Map<String, dynamic> j) => ProductVariant(
        id: '${j['_id'] ?? j['id'] ?? ''}',
        name: '${j['name'] ?? ''}',
        price: toPrice(j['price']) ?? 0,
        finalPrice: toPrice(j['finalPrice']),
        mrp: toPrice(j['mrp']),
        otherPrice: toPrice(j['otherPrice']),
        isActive: j['isActive'] != false,
        inStock: j['inStock'] != false,
      );
}

class Product {
  final String id;
  final String name;
  final double price;
  final double? displayPrice;
  final double? finalPrice;
  final double? mrp;
  final double? otherPrice;
  final List<ProductVariant> variants;

  const Product({
    required this.id,
    required this.name,
    required this.price,
    this.displayPrice,
    this.finalPrice,
    this.mrp,
    this.otherPrice,
    this.variants = const [],
  });

  factory Product.fromJson(Map<String, dynamic> j) => Product(
        id: '${j['_id'] ?? j['id'] ?? ''}',
        name: '${j['name'] ?? ''}',
        price: toPrice(j['price']) ?? 0,
        displayPrice: toPrice(j['displayPrice']),
        finalPrice: toPrice(j['finalPrice']),
        mrp: toPrice(j['mrp']),
        otherPrice: toPrice(j['otherPrice']),
        variants: ((j['variants'] as List?) ?? const [])
            .map((v) => ProductVariant.fromJson(Map<String, dynamic>.from(v as Map)))
            .toList(),
      );
}
```

Keep all price rules in one place, so no two screens can disagree:

```dart
class PriceView {
  final double shown; // the big price
  final double? struck; // the crossed-out price, or null to hide it
  final int percentOff; // 0 hides the badge
  final bool struckIsMrp; // false: it is the "other platform price"

  const PriceView(this.shown, this.struck, this.percentOff, this.struckIsMrp);

  /// "You save ₹X" on the product page.
  double get saving => struck == null ? 0 : struck! - shown;

  /// What to show for a product, or for the variant the customer picked.
  factory PriceView.of(Product p, [ProductVariant? picked]) {
    ProductVariant? v = picked;
    if (v == null) {
      // Nothing picked yet: the card is about the cheapest option.
      for (final x in p.variants) {
        if (x.isActive && (v == null || x.price < v.price)) v = x;
      }
    }
    final base = v?.price ?? p.displayPrice ?? p.price;
    final shown = v?.finalPrice ?? p.finalPrice ?? base;
    // The first compare price that is set; 0 means "none".
    double compare = 0;
    var isMrp = false;
    for (final (value, mrp) in [
      (v?.mrp, true),
      (v?.otherPrice, false),
      (p.mrp, true),
      (p.otherPrice, false),
    ]) {
      if (value != null && value > 0) {
        compare = value;
        isMrp = mrp;
        break;
      }
    }
    final hasOffer = compare > shown;
    return PriceView(
      shown,
      hasOffer ? compare : null,
      hasOffer ? ((compare - shown) / compare * 100).round() : 0,
      isMrp,
    );
  }
}

/// ₹839, ₹644.50, ₹1,20,000 (Indian grouping, paise only when there are some).
String rupees(double value) {
  final whole = value == value.roundToDouble();
  final parts = value.toStringAsFixed(whole ? 0 : 2).split('.');
  var head = parts[0];
  var out = head.length > 3 ? head.substring(head.length - 3) : head;
  head = head.length > 3 ? head.substring(0, head.length - 3) : '';
  while (head.isNotEmpty) {
    final cut = head.length > 2 ? head.length - 2 : 0;
    out = '${head.substring(cut)},$out';
    head = head.substring(0, cut);
  }
  return '₹$out${parts.length > 1 ? '.${parts[1]}' : ''}';
}
```

`for (final (value, mrp) in …)` needs Dart 3. On Dart 2, write it as four `if` checks in
the same order.

If the app already uses `intl`, its `NumberFormat.currency(locale: 'en_IN', symbol: '₹')`
does the same job as `rupees`.

---

## 4. The price on a card

```dart
class PriceBlock extends StatelessWidget {
  const PriceBlock(this.product, {super.key, this.variant});

  final Product product;
  final ProductVariant? variant;

  @override
  Widget build(BuildContext context) {
    final p = PriceView.of(product, variant);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 6,
          children: [
            Text(rupees(p.shown),
                style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
            if (p.struck != null)
              Text(rupees(p.struck!),
                  style: const TextStyle(
                      fontSize: 11,
                      color: Colors.grey,
                      decoration: TextDecoration.lineThrough)),
          ],
        ),
      ],
    );
  }
}
```

---

## 5. The struck price and "% OFF"

### Which price to cross out

Take the **first one that is above 0**, in this order:

1. the variant's `mrp`
2. the variant's `otherPrice`
3. the product's `mrp`
4. the product's `otherPrice`

The variant is the one the customer picked, or the cheapest active one on a card.

**Do not read only `mrp`.** On live today 35 of the 38 products have no `mrp` at all,
only `otherPrice`. An app that reads only `mrp` shows no discount on them.

| Field | What the seller typed | Empty is |
| --- | --- | --- |
| `mrp` | The printed M.R.P. | `null` |
| `otherPrice` | "Other platform price": what it costs on other apps | `0` |

### The formula

```
struck price  =  the price chosen above, only if it is higher than finalPrice
% OFF         =  round( (struck − finalPrice) ÷ struck × 100 )
You save      =  struck − finalPrice
```

- The badge must match the price beside it.
- If the struck price is **not higher** than `finalPrice`, hide **both** the struck price
  and the badge. Never show 0% or a minus.
- If the result rounds to 0, keep the struck price and hide the badge.

`PriceView` in section 3 does all of this.

### The badge

```dart
class OffBadge extends StatelessWidget {
  const OffBadge(this.product, {super.key, this.variant});

  final Product product;
  final ProductVariant? variant;

  @override
  Widget build(BuildContext context) {
    final off = PriceView.of(product, variant).percentOff;
    if (off <= 0) return const SizedBox.shrink();
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: Colors.red,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text('$off% OFF',
          style: const TextStyle(
              color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700)),
    );
  }
}
```

### Do not call it M.R.P. when it is not

On the product page, where the app writes a label next to the struck price:

```dart
final label = view.struckIsMrp ? 'M.R.P.' : 'Other platforms';
```

| | Label | Saving line |
| --- | --- | --- |
| From `mrp` | M.R.P.: ~~₹999~~ | Save ₹160 on M.R.P. |
| From `otherPrice` | Other platforms: ~~₹11,999~~ | Save ₹7,680 |

Cards have no label: just the crossed-out number.

### Examples (commission 10%)

| Seller's price | `price` = `finalPrice` | `mrp` | `otherPrice` | Card shows |
| --- | --- | --- | --- | --- |
| 3499 | 3848.9 | null | 11999 | **₹3,848.90** ~~₹11,999~~ **68% OFF** |
| 14999 | 16498.9 | null | 24999 | **₹16,498.90** ~~₹24,999~~ **34% OFF** |
| 599 | 658.9 | 999 | 0 | **₹658.90** ~~₹999~~ **34% OFF** |
| 500 | 550 | null | 0 | **₹550** only |
| 500 | 520 | 520 | 0 | **₹520** only: a price never goes above the MRP |

### "Deals" sections

```
GET /catalog/search/products?minDiscount=10&finalPrices=1&fulfilmentMode=standard&limit=50
```

- `minDiscount=10` returns products at least 10% off, by the same rule as above.
- The server has no "biggest discount first" sort. For that order, sort on the device:

```dart
products.sort((a, b) =>
    PriceView.of(b).percentOff.compareTo(PriceView.of(a).percentOff));
```

- The filter looks at the product's own `mrp` and `otherPrice`, not at the ones on
  variants. A product priced only by variant can show a badge and still not be returned.

### In the cart

The cart line shows the same price, struck price and badge as the card. Send the struck
price as the line's `otherPrice`.

---

## 6. Screen by screen

- [ ] **Home**: every rail and grid, including Top Deals. If the app sorts deals by
      discount itself, sort by `PriceView.percentOff`.
- [ ] **Category and search results** (section 7).
- [ ] **Search suggestions**, if they show a price.
- [ ] **Product page**: the main price, the struck price, "% OFF" and "You save".
      When the customer picks a size, pass that variant to `PriceView.of`.
- [ ] **Size or variant sheet**: each option shows its own `finalPrice`.
- [ ] **Store page**.
- [ ] **Wishlist** and **saved for later**.
- [ ] **"You may also like"** and the suggestions **inside the cart screen** (the
      "Add to Cart" cards above the coupon box).
- [ ] **Bottom "View Cart" bar**: no change. It shows the cart's total, which already
      includes everything.
- [ ] **Cart lines, bill details, checkout, orders, invoice**: no change.

---

## 7. Search, filters and sorting

`minPrice`, `maxPrice`, `sort=price_asc|price_desc`, `minDiscount` and `facets.priceRange`
on `GET /catalog/search/products` all work on the price the customer sees. `finalPrices=1`
is no longer needed and changes nothing.

If the app also sorts or filters a list on the device, use `PriceView.of(p).shown`.

---

## 8. The cart

Send `price`. The server ignores a price the app makes up: it prices every order itself.

**Refresh old carts.** A cart saved on the phone keeps the price of the day it was filled.
When the cart opens, use `GET /user/cart?mode=shop|quick` (signed in), or load each product
again, and replace the line prices. Otherwise the line says ₹500 and the bill says ₹550.

```dart
Map<String, dynamic> cartLine(Product p, ProductVariant? v, int quantity) => {
      'itemId': p.id,
      'name': p.name,
      'price': v?.price ?? p.price,
      if (v != null) 'variantId': v.id,
      if (v != null) 'variantName': v.name,
      if (v != null) 'variantPrice': v.price,
      'otherPrice': PriceView.of(p, v).struck ?? 0,
      'quantity': quantity,
    };
```

The bill still comes from the server, as today:

`POST /orders/calculate` for one ₹550 item returns

```json
{ "pricing": { "subtotal": 550, "platformFee": 120, "tax": 110, "deliveryFee": 0, "discount": 0, "total": 780 } }
```

| Bill line | Field |
| --- | --- |
| Item total | `pricing.subtotal` |
| Delivery charge | `pricing.deliveryFee` + `pricing.deliveryFeeGst` |
| Platform fee | `pricing.platformFee` − `pricing.quickDeliveryFee` |
| Quick delivery | `pricing.quickDeliveryFee` (hide at 0) |
| Taxes & GST | `pricing.tax` |
| Coupon | − `pricing.discount` |
| **To pay** | `pricing.total` |

For quick delivery the server adds the quick delivery extra **into** `platformFee`, so
subtract it as above or it is shown twice.

Always show `pricing.total`; never work out a total in the app.

For a cart with several stores use `POST /orders/checkout/calculate`; its total is
`grandTotal`, and its `platformFee` is the sum over the stores.

---

## 9. Do not

- **Do not work out commission, GST or fees in the app.** The owner can change all of them
  at any time, and a new commission rate changes prices at once.
- **Do not hard-code** 10%, 20% or 120 anywhere.
- **Do not keep product lists on the device for long.** The server's lists can be up
  to 10 minutes old already. Refresh on pull-down and when the app opens.
- **Do not write "Inclusive of all taxes"** beside a price before the cart: GST is added there.

---

## 10. Test before you release

- [ ] Every screen in section 6 shows the same price for the same product.
- [ ] Add one product, open the cart: the **item total equals the price on the card**, with GST
      and the platform fee as separate lines.
- [ ] Changing the size changes the price, the struck price and "% OFF".
- [ ] A price with paise shows two digits: ₹658.90, not ₹658.9 or ₹659.
- [ ] A product whose struck price is not higher shows no struck price and no badge.
- [ ] A product with only `otherPrice` (no `mrp`) still shows its struck price and badge,
      and its product page does not call that price M.R.P.
- [ ] The price filter only returns cards inside the chosen range; sorting follows the cards.
- [ ] A cart filled before a price change shows the new price when it is opened.
- [ ] "Incl. GST & platform fee" is gone.

## 11. Release order

1. The owner releases the server. Apps already in use show the new price by themselves.
2. Release the app update that removes the "Incl. GST & platform fee" line and refreshes
   old carts.
