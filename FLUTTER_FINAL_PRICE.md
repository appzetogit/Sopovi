# Flutter integration: final price and % OFF (customer app)

Today a product card shows ₹599 and the cart then asks for ₹839, because GST and
the platform fee are added at the end. From now on **every screen before the cart
shows ₹839**. The cart keeps its breakdown exactly as it is.

| Screen | Before | After |
| --- | --- | --- |
| Home, category, search, store, product page, wishlist | ₹599 | **₹839**, with "Incl. GST & platform fee" under it |
| Cart, bill details | 599 + 120 + 120 = ₹839 | **No change** |

The struck price and the "% OFF" badge change with it, because they must be worked out
from the price the customer now sees.

This touches only the **customer app**. The seller and delivery apps do not change.

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) for the base URL, response envelope
and tokens. Every path below is under `/api/v1`.

| Environment | API base | `finalPrice` | Deals filter counts `otherPrice` (section 5) |
| --- | --- | --- | --- |
| Staging (build and test here) | `https://staging.sopovi.com/api/v1` | Yes | Yes |
| Live | `https://sopovi.com/api/v1` | Yes, since 21 Dec 2026 | Yes, since 21 Dec 2026 |

**The short version**

1. Show `finalPrice` instead of `price` on every product card and page.
2. Put `price` in the cart, never `finalPrice`.
3. Cross out `mrp`, or `otherPrice` when there is no `mrp`, and work out "% OFF" from
   `finalPrice`.
4. Send `finalPrices=1` on product search.

---

## 1. The new field

Customer product responses now carry **`finalPrice`** (a number, in rupees) on the
product **and** on every entry of `variants` and `variations`. No field was removed
or renamed, so the app that is live today keeps working.

```
finalPrice = price + GST + platform fee       (one unit, ordered on its own)
     839   =  599  + 120 +     120
```

| Field | Meaning | Use it for |
| --- | --- | --- |
| `price` | The seller's price, without GST or fees | The cart and orders |
| `displayPrice` | The cheapest variant's `price` (search, product page and recommendations only) | Nothing new; `finalPrice` replaces it on screen |
| **`finalPrice`** | What the customer pays for one | **Everything the customer sees before the cart** |
| `mrp` | Printed price, may be `null` | The struck price and "% OFF" |
| `otherPrice` | Compare-at price, `0` when there is none. **Most products have this and no `mrp`** | The struck price and "% OFF" when there is no `mrp` |
| `gstRate` | The product's own GST %, `null` means the default rate (only in some responses) | Do not calculate with it |

Things to know:

- On a product with variants, the product's own `finalPrice` is for its **cheapest**
  option.
- It can have paise (for example `644.5`). Format it, do not cut it off.
- It can be `null` or missing: an older server, or a product with no valid price.
  Fall back to `price`.
- It does **not** include a delivery charge (that depends on the address) or the
  quick delivery extra (the customer chooses it in the cart).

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

A real product from staging, shortened:

```json
{
  "_id": "6b17d744dc8a5a770116b880",
  "name": "Cotton Kurta",
  "price": 1500,
  "displayPrice": 1500,
  "finalPrice": 1920,
  "mrp": null,
  "variants": [
    {
      "_id": "6b17d744dc8a5a770116b881",
      "name": "M",
      "price": 1500,
      "finalPrice": 1920,
      "mrp": 1875,
      "isActive": true,
      "inStock": true
    }
  ]
}
```

Note that here `mrp` is only on the variant, and it is **below** `finalPrice`. Section 5
says what to show then.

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
  final double price; // seller's price: goes in the cart
  final double? finalPrice; // what the customer sees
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
  final bool includesCharges; // show "Incl. GST & platform fee"

  const PriceView(this.shown, this.struck, this.percentOff, this.struckIsMrp,
      this.includesCharges);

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
      shown > base,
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
        if (p.includesCharges)
          const Text('Incl. GST & platform fee',
              style: TextStyle(fontSize: 10, color: Colors.grey)),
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

- Always use `finalPrice`, not `price`. The badge must match the price beside it.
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

### Examples (real products unless marked)

| Product | `price` | `finalPrice` | `mrp` | `otherPrice` | Card shows |
| --- | --- | --- | --- | --- | --- |
| FitPulse Smartwatch | 3499 | 4319 | null | 11999 | **₹4,319** ~~₹11,999~~ **64% OFF** |
| Sopovi X12 5G | 14999 | 18119 | null | 24999 | **₹18,119** ~~₹24,999~~ **28% OFF** |
| tshirt | 599 | 839 | 999 | 0 | **₹839** ~~₹999~~ **16% OFF** |
| shirt | 499 | 719 | 799 | 0 | **₹719** ~~₹799~~ **10% OFF** |
| Cotton Kurta (staging) | 1500 | 1920 | 1875 | 0 | **₹1,920** only: 1875 is not higher |
| Example, no compare price | 500 | 720 | null | 0 | **₹720** only |

The percentages are lower than before. The watch said 71% OFF against ₹3,499 and now says
64% against ₹4,319. That is correct: it is the real saving.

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

Keep the cart line as it is today: it compares the seller's `price` with the struck price.
So jeans can say 92% OFF on the card and 94% in the cart. That is expected, because GST
and the fee are separate lines there. Send the struck price as the line's `otherPrice`.

---

## 6. Screen by screen

- [ ] **Home**: every rail and grid, including Top Deals. If the app sorts deals by
      discount itself, sort by `PriceView.percentOff`.
- [ ] **Category and search results**: also send `finalPrices=1` (section 7).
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

Add **`finalPrices=1`** to every call to `GET /catalog/search/products`.

```
GET /catalog/search/products?q=jeans&fulfilmentMode=standard&minPrice=500&maxPrice=900&sort=price_asc&facets=true&finalPrices=1
```

With it, these all work on the final price:

| Parameter or field | Without `finalPrices=1` | With it |
| --- | --- | --- |
| `minPrice`, `maxPrice` | the seller's price | the final price |
| `sort=price_asc`, `price_desc` | the seller's price | the final price |
| `minDiscount` (section 5) | % off the seller's price | % off the final price |
| `facets.priceRange` (for the slider) | the seller's price | the final price |

Without it, a customer who filters "under ₹700" would see a card that says ₹839.

If the app also sorts or filters a list on the device, use `PriceView.of(p).shown`.

---

## 8. The cart: the one thing that can go wrong

**Add `price` to the cart, never `finalPrice`.** The server adds GST and the fee to
whatever the seller charges, so a cart holding ₹839 would show wrong lines until the
server corrects it.

```dart
Map<String, dynamic> cartLine(Product p, ProductVariant? v, int quantity) => {
      'itemId': p.id,
      'name': p.name,
      'price': v?.price ?? p.price, // not finalPrice
      if (v != null) 'variantId': v.id,
      if (v != null) 'variantName': v.name,
      if (v != null) 'variantPrice': v.price, // not finalPrice
      'otherPrice': PriceView.of(p, v).struck ?? 0,
      'quantity': quantity,
    };
```

The bill still comes from the server, as today:

`POST /orders/calculate` for one pair of jeans returns

```json
{ "pricing": { "subtotal": 599, "platformFee": 120, "tax": 120, "deliveryFee": 0, "discount": 0, "total": 839 } }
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

### When the cart total is not the sum of the cards

The cards show the price of one product bought alone. **Never add up `finalPrice` to
get a total.** Always show `pricing.total`.

| Cart | Cards add up to | Real total | Why |
| --- | --- | --- | --- |
| 1 jeans | 839 | **839** | |
| 2 jeans | 1,678 | **1,558** | The platform fee is charged once per order |
| 2 products, 2 stores | same | same | Each store is its own order, with its own fee |
| 1 jeans, quick delivery | 839 | **859** | The quick delivery extra (₹20 here) |
| 1 jeans, coupon | 839 | less | The coupon also lowers the GST |

For a cart with several stores use `POST /orders/checkout/calculate`; its total is
`grandTotal`, and its `platformFee` is the sum over the stores.

---

## 9. Do not

- **Do not work out the final price in the app.** GST differs by product, and the
  owner can change the fee and the GST rate in the admin panel at any time.
- **Do not hard-code 120 or 20%** anywhere.
- **Do not keep product lists on the device for long.** The server's lists can be up
  to 10 minutes old already. Refresh on pull-down and when the app opens.
- **Do not write "Inclusive of all taxes".** Use "Incl. GST & platform fee".

---

## 10. Test before you release

Staging uses the same charges as live today: platform fee ₹120, GST 20%.
Expected cards there: Linen Shirt **₹1,560**, Cotton Kurta **₹1,920**, Silk Saree **₹3,000**.

**Staging has no product on offer**, so its cards show no struck price or badge, and its deals
list is empty. Check those against live (reading products is safe there), with the examples
in section 5.

- [ ] Every screen in section 6 shows the same price for the same product.
- [ ] Add one product, open the cart: **To pay equals the price on the card.**
- [ ] The cart line shows the seller's price, with GST and the fee as separate lines.
- [ ] Two of the same product: To pay is **less** than twice the card.
- [ ] Changing the size changes the price, the struck price and "% OFF".
- [ ] A product whose MRP is below the final price shows no struck price and no badge.
- [ ] A product with only `otherPrice` (no `mrp`) still shows its struck price and badge,
      and its product page does not call that price M.R.P.
- [ ] The badge, the struck price and the price agree: `(struck − shown) ÷ struck`.
- [ ] Every product in the deals section has a badge of 10% or more.
- [ ] The price filter only returns cards inside the chosen range.
- [ ] Low to high and high to low are in the order of the prices shown.
- [ ] A response without `finalPrice` (test with a mock): the app falls back to `price`,
      shows no "Incl." line, and nothing crashes.

## 11. Release order

1. The backend is live with `finalPrice` (21 Dec 2026). The old app is not affected.
2. Check that this returns a number:
   `GET https://sopovi.com/api/v1/catalog/search/products?limit=1&finalPrices=1` → `data.products[0].finalPrice`
3. Check that live counts `otherPrice` in deals. This should be about 35, not 2:
   `GET https://sopovi.com/api/v1/catalog/search/products?fulfilmentMode=standard&minDiscount=10&finalPrices=1` → `data.total`
4. Release the app update.
