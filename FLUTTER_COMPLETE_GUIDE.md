# Sopovi: the complete Flutter guide

**30 December 2026.** Everything the three apps need from the backend, in **one file**: login, prices,
GST, payment, orders, couriers, labels, invoices, delivery, documents and push. The older `FLUTTER_*.md`
files are not needed any more. If one of them says something else, follow this file.

| Environment | API base |
|---|---|
| **Live** | `https://sopovi.com/api/v1` |
| Staging | `https://staging.sopovi.com/api/v1`. **Not updated since early December**: most of this guide is missing there |

## Which parts are for your app

| Part | Customer | Seller | Delivery |
|---|---|---|---|
| [A. Basics: errors, login, push, sockets](#part-a) | Yes | Yes | Yes |
| [B. Prices and % OFF on screens](#part-b) | Yes | - | - |
| [C. GST by category](#part-c) **[NEW]** | Yes | Yes | - |
| [D. Payment, bill and online offer](#part-d) | Yes | - | - |
| [E. Shop orders by courier](#part-e) | Yes | Yes | - |
| [F. Seller: orders, money, products](#part-f) | - | Yes | - |
| [G. Seller: Sopovi label and tax invoice](#part-g) **[NEW]** | - | Yes | - |
| [H. Account status and documents](#part-h) | - | Yes | Yes |
| [I. Delivery trips and photos](#part-i) | - | - | Yes |
| [J. Resellers](#part-j) | Yes | - | - |
| [K. All endpoints](#part-k) | Yes | Yes | Yes |
| [L. Release order and problem reports](#part-l) | Yes | Yes | Yes |
| [M. Pincodes, delivery choice, cash, pickup code, bulk labels](#part-m) **[NEW]** | Yes | Yes | Yes |

A reference such as **E6.1** means part E, section 6.1.

## New since the last guides (29 and 30 December)

| What | App | Where |
|---|---|---|
| Each category can have its own GST rate, so one cart can have several rates | Customer, Seller | C |
| Sopovi parcel label as a 6×4 inch PDF, and on top of the invoice | Seller | G1 |
| OTP texts go through a new SMS service; a failed text is now said with a 503 | All | A4 |

## The most important work, in order

**Customer app**

1. Full address, PIN code and phone for Shop orders, checked before payment (E3)
2. Send `paymentMethod` with every bill request and show the bill exactly as sent (D3, D4)
3. Do not write a GST percent in the app (C2)
4. Courier tracking screen (E7) and the new pushes (E9)
5. `finalPrice`, struck price and "% OFF" from one helper (B3)

**Seller app**

1. Accept a Shop order in two steps; send a reason code on reject (F2)
2. Book the courier, and decide everything with `shipment?.awb` (E4, E6)
3. Print the Sopovi label (G1)
4. Load unfinished orders separately, all pages (F3)
5. Weight and "customer price" on the product form (F12, F16); GST field left empty by default (C3)
6. Status and documents screens (H)

**Delivery app**

1. Photos at the customer's door (I3 to I6)
2. Status and documents screens (H)
3. New-order alert drawn from the push data (I1)

---

<a id="part-a"></a>

# Part A. Basics

[A1. Requests and answers](#a1-requests-and-answers) · [A2. Data rules](#a2-data-rules) · [A3. Tokens](#a3-tokens) · [A4. Login with OTP](#a4-login-with-otp) · [A5. The `x-device-id` header](#a5-the-x-device-id-header) · [A6. Push](#a6-push) · [A7. Sockets](#a7-sockets) · [A8. Uploads](#a8-uploads)

## A1. Requests and answers

Send JSON (or multipart for files) with `Authorization: Bearer <accessToken>` and `x-device-id` (A5).

```json
{ "success": true, "message": "Human-readable text", "data": { } }
```

Errors:

```json
{ "success": false, "message": "Text to show", "error": "Text to show", "data": { } }
```

- **Show `message` as it is.** `data` is there only where this guide says so, for example
  `data.missing` (E3) or `data.code` (G7).
- `message` can be missing on some successful answers. Do not depend on it.
- A proxy can answer with HTML (413, 502). Check that the body is a JSON object before reading it.

| Status | Meaning | App |
|---|---|---|
| 400 | Something in the request is wrong, or not allowed now | Show `message` |
| 401 | Token missing or expired, or signed out. **On the login calls: wrong or old OTP, or the account may not log in** | Refresh once (A3); on login calls show `message` |
| 403 | Wrong role, or somebody else's data | Show `message` |
| 404 | Not found, or not yours | Go back, reload the list |
| 409 | Something changed since you loaded it | Show `message`, reload |
| 413 | Files too large | Compress and send again |
| 429 | Too many requests | Wait `retryAfterSeconds` from the answer |
| 502, 503 | A service behind us did not answer (courier, SMS) | Show `message`, let the user try again |

## A2. Data rules

- Ids are strings. Money is in **rupees** as a number and can have paise. Only the `razorpay` objects are in
  paise.
- Numbers can arrive as `25` or `25.5`: read them as `num`.
- Times are ISO 8601 in UTC. Show them with `.toLocal()`.
- `_id` is the order's id; `ORD-…` is the number people see. In push and socket data `orderId` is the `_id`.
- A media URL can start with `/uploads/`. Put `https://sopovi.com` in front of it, not `…/api/v1`.
- GeoJSON is `[longitude, latitude]`.
- `fulfilmentMode`: `quick` = Quick, by rider. `standard` = Shop, by courier.
- Be ready for unknown values and new fields. Never crash on them.

**Order status** (`orderStatus`):

| Value | Meaning |
|---|---|
| `pending_payment` | Online payment not finished |
| `created` | Placed, waiting for the store |
| `confirmed`, `preparing` | Accepted, being packed |
| `ready_for_pickup` | Packed. Shop: the courier is booked |
| `reached_pickup` | Quick only: rider at the store |
| `picked_up` | On the way |
| `reached_drop` | Quick only: rider at the customer |
| `delivered` | Delivered |
| `cancelled_by_user`, `cancelled_by_seller`, `cancelled_by_admin` | Cancelled |

## A3. Tokens

The access token lasts 15 minutes, the refresh token 7 days. On a 401, call
`POST /auth/refresh-token` with `{ "refreshToken": "…" }`, take `data.accessToken`, and repeat the request
**once**. If the refresh also gives 401, clear the session and open the login screen.

- **Never refresh for the login calls themselves** (`/auth/…`): there a 401 means "Invalid OTP" and similar.
- Many requests can fail together. Refresh once and let the others wait for it.
- **Customer and delivery app: one phone at a time.** A login on another phone signs the first one out.
  **Seller app: five phones**, because owner and staff share the number; the sixth login signs out the
  oldest. The message is `You have been signed out because this account was used on another device`. Show it.

```dart
class AuthInterceptor extends QueuedInterceptor {
  AuthInterceptor(this.dio, this.plain, this.store, this.onSignedOut);
  final Dio dio;   // the app's client, with this interceptor
  final Dio plain; // same base URL, without interceptors
  final TokenStore store; // your secure storage
  final void Function(String message) onSignedOut;

  @override
  void onRequest(RequestOptions o, RequestInterceptorHandler h) {
    final t = store.accessToken;
    if (t != null) o.headers['Authorization'] = 'Bearer $t';
    o.headers['x-device-id'] = store.deviceId;
    h.next(o);
  }

  @override
  Future<void> onError(DioException e, ErrorInterceptorHandler h) async {
    final o = e.requestOptions;
    final canRefresh = e.response?.statusCode == 401 &&
        !o.path.contains('/auth/') &&
        o.extra['retried'] != true &&
        store.refreshToken != null;
    if (!canRefresh) return h.next(e);
    try {
      // Another request may have refreshed while this one waited.
      if (o.headers['Authorization'] == 'Bearer ${store.accessToken}') {
        final r = await plain.post('/auth/refresh-token', data: {'refreshToken': store.refreshToken});
        await store.saveAccessToken(r.data['data']['accessToken'] as String);
      }
    } on DioException catch (x) {
      // No internet is not "signed out": keep the session.
      if (x.response?.statusCode == 401) {
        await store.clear();
        onSignedOut(ApiError.from(x).message);
      }
      return h.next(e);
    }
    if (o.data is FormData) return h.next(e); // a FormData can be sent only once: build a new one
    try {
      o.extra['retried'] = true;
      o.headers['Authorization'] = 'Bearer ${store.accessToken}';
      return h.resolve(await plain.fetch(o));
    } on DioException catch (x) {
      return h.next(x);
    }
  }
}
```

`ApiError` is used in the whole guide:

```dart
class ApiError implements Exception {
  ApiError(this.status, this.message, this.data);
  final int? status; // null: no answer (timeout or no internet)
  final String message;
  final Map<String, dynamic>? data;

  factory ApiError.from(DioException e) {
    final body = e.response?.data;
    final map = body is Map ? Map<String, dynamic>.from(body) : null;
    final data = map?['data'];
    return ApiError(
      e.response?.statusCode,
      map?['message'] is String ? map!['message'] as String : 'Could not reach the server. Please try again.',
      data is Map ? Map<String, dynamic>.from(data) : null,
    );
  }

  /// Wrong address fields (E3); empty for every other error.
  List<String> get missing {
    final m = data?['missing'];
    return m is List ? m.whereType<String>().toList() : const [];
  }
}
```

All Dart in this guide is a starting point for `dio` and Dart 3. It was not compiled in your apps.

## A4. Login with OTP

| App | Ask for the code | Check it |
|---|---|---|
| Customer | `POST /auth/user/request-otp` | `POST /auth/user/verify-otp` |
| Seller | `POST /auth/seller/request-otp` | `POST /auth/seller/verify-otp` |
| Delivery | `POST /auth/delivery/request-otp` | `POST /auth/delivery/verify-otp` |

```json
{ "phone": "9000000000" }
```

```json
{ "phone": "9000000000", "otp": "0000", "fcmToken": "…", "platform": "mobile" }
```

- `phone`: digits only. Send the 10-digit number.
- `otp`: a **string** of 4 digits, so that a leading `0` stays.
- The customer call also takes `name` (at least 2 letters) and `ref` (referral code).
- Live sends a **real SMS** and never puts the code in the answer.
- A code belongs to the app it was asked for: a customer code does not open the seller app.

| Rule | Value |
|---|---|
| A code works for | 10 minutes |
| Asking for codes | 3 times. After that wait 10 minutes |
| Wrong tries for one code | 5 |
| A new code | The old one stops working |

| Status | `message` | App |
|---|---|---|
| 400 | `Too many OTP requests. Please try again after 10 minutes.` | Show it, disable "Resend" |
| **503** | `We could not send the OTP right now. Please try again in a few minutes.` | **Stay on the phone screen.** Do not open the OTP screen. The try counts as one of the 3 |
| 401 | `Invalid OTP` | Clear the boxes, let the user type again |
| 401 | `OTP expired`, `OTP not found`, `Max attempts exceeded` | Offer "Resend OTP" |
| 429 | `Too many authentication attempts…` | Wait `retryAfterSeconds` |

Open the OTP screen only after a **200** from `request-otp`. Start a 30-second timer before "Resend" is
active: a second tap uses up one of the three tries. Never ask again automatically after a timeout, or the
user gets two texts.

**After a correct code** (`data`):

| App | Answer | Next |
|---|---|---|
| All | `accessToken`, `refreshToken`, `user` | Signed in |
| Customer | `isNewUser: true` | Ask for the name, save it with `PATCH /user/profile` |
| Seller, delivery | `needsRegistration: true`, no tokens | Registration |
| Delivery | `pendingApproval: true`, no tokens | Waiting screen (H2) |
| Seller | 401 with a reason | Show it (H2) |

**Google and email login** (customer app only) exist but are **not set up on live**, so hide the buttons:
`POST /auth/user/google` answers 401 `Google sign-in isn't available right now`, and
`POST /auth/user/email/request-otp` answers 503.

A customer without a phone (Google or email account) adds one with `POST /user/profile/phone/otp`
`{ phone }`, then `PATCH /user/profile` with `{ phone, phoneOtp }`. A saved phone cannot be changed.

**Logout:** `POST /auth/logout` with `{ refreshToken, fcmToken, platform: "mobile" }`. The last two stop
the pushes on this phone.

## A5. The `x-device-id` header

One UUID, made at the first start, kept in secure storage, sent with **every** request. The first-order offer
(once per phone) and the reseller check use it.

## A6. Push

After login, and whenever Firebase gives a new token:

```
POST /fcm-tokens/mobile/save
{ "token": "<FCM token>" }
```

`fcmToken` in `verify-otp` does the same. To test a phone, call `POST /fcm-tokens/test` with the user's token.
Push works on live.

All values in `data` are **strings**. Use `data.type` to decide what to open, and ignore unknown types.

| App | `data.type` | Open |
|---|---|---|
| Customer | `order_status_update`, `shipment_booked` | The order. With `shipmentStatus`: courier tracking (E9) |
| Customer | `rider_arrived` | The Quick order |
| Customer | `order_deassigned` | The Quick order: a new rider is being found |
| Customer | `ndr` | The Shop order: a delivery attempt failed |
| Customer | `return_update` | The order's return. Carries `returnId`, `status` |
| Seller | `new_order` | Accept screen, with the ringtone |
| Seller | `shop_order_waiting` | The Shop order that still needs an answer. No ringtone |
| Seller | `shipment_cancelled`, `shipment_changed` | The order (E6). No ringtone |
| Seller | `low_stock` | Stock screen (F9) |
| Seller | `product_approved`, `product_rejected` | The product |
| Delivery | `new_order` | New offer with a countdown (I1) |
| Delivery | `trip_assigned` | The current trip |
| Delivery | `order_taken`, `order_deassigned` | Close the offer or trip, reload |
| Seller, delivery, reseller | `account_…` | Status screen (H5) |

**The seller's `new_order`** has all that the alert needs: `title`, `body`, `orderId` (the `_id`),
`orderDisplayId` (`ORD-…`), `customerName`, `itemCount`, `itemsList`, `address`, `total`, `paymentMethod`,
`fulfilmentMode` and `acceptanceDeadlineAt`. For Shop orders the deadline is `""`: show no countdown.
A replacement order comes with fewer fields: load the order when `fulfilmentMode` is missing. The Android
channel must be called `new_order_channel`. Two messages can arrive for one order: show one alert per
`orderId`.

The same notices are in the inbox: `GET /notifications/inbox`, `PATCH /notifications/:id/read`,
`PATCH /notifications/inbox/read-all`, `DELETE /notifications/:id`, `DELETE /notifications/inbox/all`.

## A7. Sockets

Socket.IO at `https://sopovi.com`, access token in `auth.token`. The server joins the right room by itself.

| Direction | Event | App |
|---|---|---|
| to server | `join-tracking` (orderId), `leave-tracking` | Customer, live Quick order |
| from server | `order_status_update` | All |
| from server | `location-update`, `delivery_drop_otp` | Customer |
| from server | `new_order` | Seller; delivery |
| from server | `order_deleted`, `admin_notification`, `shipment_cancelled` | Seller |
| to server | `join-delivery` (own id), `update-location`, `resync` | Delivery |
| from server | `new_order_available`, `order_claimed`, `order_deassigned`, `order_ready`, `resync_complete` | Delivery |
| both | `chat:message`, `chat:typing`, `chat:conversation_update` | All |

Sockets only make the app faster. Everything can be read over HTTP, so load again after a reconnect and when
the app comes back to the front.

## A8. Uploads

- Most uploads belong to their own endpoint, named in the parts below. Let the HTTP client write the
  `Content-Type` header; do not set `multipart/form-data` yourself.
- Compress photos to about 1600 px and JPEG quality 80. A whole request must stay under 55 MB.
- 60 uploads in 15 minutes are allowed.

---

<a id="part-b"></a>

# Part B. Customer: prices and % OFF on screens

[B1. The price fields](#b1-the-price-fields) · [B2. Where it is in each response](#b2-where-it-is-in-each-response) · [B3. Dart: model and price helper](#b3-dart-model-and-price-helper) · [B4. The price on a card](#b4-the-price-on-a-card) · [B5. The struck price and "% OFF"](#b5-the-struck-price-and--off) · [B6. Screen by screen](#b6-screen-by-screen) · [B7. Search, filters and sorting](#b7-search-filters-and-sorting) · [B8. The cart](#b8-the-cart) · [B9. Do not](#b9-do-not) · [B10. Test before you release](#b10-test-before-you-release)

The platform's commission is added **on top of** the seller's price, and GST and fees appear only in the cart. A
seller who lists ₹500 at 10% commission is paid ₹500; the customer sees **₹550** everywhere before the cart.
The server works this out; the app shows and sends what it gets.

## B1. The price fields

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
| `gstRate` | The product's own GST %, or `null` (only in some responses). Not always the rate in the cart (C1) | Do not calculate with it |

Things to know:

- On a product with variants, the product's own `finalPrice` is for its **cheapest**
  option.
- It can have paise (for example `658.9`). Show it as ₹658.90, do not round it.
- It can be `null` or missing: an older server, or a product with no valid price.
  Fall back to `price`.
- It does **not** include GST, the platform fee, delivery or the quick delivery extra.
  Those are lines in the cart's bill.
- The commission and the seller's own price are **never** sent to the customer app.

## B2. Where it is in each response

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

## B3. Dart: model and price helper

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

## B4. The price on a card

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

## B5. The struck price and "% OFF"

### Which price to cross out

Take the **first one that is above 0**, in this order:

1. the variant's `mrp`
2. the variant's `otherPrice`
3. the product's `mrp`
4. the product's `otherPrice`

The variant is the one the customer picked, or the cheapest active one on a card.

**Do not read only `mrp`.** Most products have no `mrp`,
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

`PriceView` in B3 does all of this.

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

## B6. Screen by screen

- [ ] **Home**: every rail and grid, including Top Deals. If the app sorts deals by
      discount itself, sort by `PriceView.percentOff`.
- [ ] **Category and search results** (B7).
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

## B7. Search, filters and sorting

`minPrice`, `maxPrice`, `sort=price_asc|price_desc`, `minDiscount` and `facets.priceRange`
on `GET /catalog/search/products` all work on the price the customer sees. `finalPrices=1`
is no longer needed and changes nothing.

If the app also sorts or filters a list on the device, use `PriceView.of(p).shown`.

## B8. The cart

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

The bill comes from the server (part D). The amounts here are only an example:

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

## B9. Do not

- **Do not work out commission, GST or fees in the app.** The owner can change all of them
  at any time, and a new commission rate changes prices at once.
- **Do not hard-code** a commission, a GST percent or a fee anywhere.
- **Do not keep product lists on the device for long.** The server's lists can be up
  to 10 minutes old already. Refresh on pull-down and when the app opens.
- **Do not write "Inclusive of all taxes"** beside a price before the cart: GST is added there.

## B10. Test before you release

- [ ] Every screen in B6 shows the same price for the same product.
- [ ] Add one product, open the cart: the **item total equals the price on the card**, with GST
      and the platform fee as separate lines.
- [ ] Changing the size changes the price, the struck price and "% OFF".
- [ ] A price with paise shows two digits: ₹658.90, not ₹658.9 or ₹659.
- [ ] A product whose struck price is not higher shows no struck price and no badge.
- [ ] A product with only `otherPrice` (no `mrp`) still shows its struck price and badge,
      and its product page does not call that price M.R.P.
- [ ] The price filter only returns cards inside the chosen range; sorting follows the cards.
- [ ] A cart filled before a price change shows the new price when it is opened.
- [ ] No screen says "Incl. GST & platform fee".

---

<a id="part-c"></a>

# Part C. GST by category

[C1. What changed](#c1-what-changed) · [C2. Customer app](#c2-customer-app) · [C3. Seller app](#c3-seller-app) · [C4. Test](#c4-test)

## C1. What changed

Until now every item had the same GST rate, unless the seller typed one. Now the admin can set a rate **per
category**. For each cart line the server takes the first rate that is set:

1. the product's own `gstRate`
2. the product's category
3. that category's parent
4. the common rate of the platform

A category can also have a second rate for expensive pieces, for example 5%, and 18% when **one piece** costs
more than ₹2,500. What counts is the price of one piece as the customer sees it, before the coupon. Three
shirts of ₹1,000 stay at 5%.

- The server does all of this. **No request changes and no field was removed.**
- New rates work in the next cart at once. Placed orders keep the rate they were placed with.
- The live categories are being filled in by the owner. Until then the common rate applies.

## C2. Customer app

The GST of the whole cart is `tax` in `POST /orders/checkout/calculate`, and `pricing.tax` in
`POST /orders/calculate`. Show it as one line:

```
GST                            ₹73.00
```

Example, one cart:

| Item | Price | Rate | GST |
|---|---|---|---|
| Shirt | ₹1,100 | 5% | ₹55 |
| Book | ₹500 | 0% | ₹0 |
| Bag | ₹100 | 18% | ₹18 |
| | | | **`tax` = 73** |

- **Do not write "GST (18%)" or any other percent.** There is no single rate any more.
- **Do not calculate GST in the app**, also not as a preview from `GET /settings/fees`. Show a small loader
  until the server's bill is there.
- `tax` can be 0: hide the line or show ₹0.00.
- GST on delivery is not in `tax`. It is already inside `deliveryFee` of the checkout bill (D3).
- Ask for the bill again when the quantity, the size or the address changes, and when the cart opens.
- Coupons lower `tax` too. Show what you get.
- `GET /catalog/categories` now carries `gstRate`, `gstAbovePrice` and `gstRateAbove`. They are for the admin
  panel. **Do not use them**: a `null` there means "take the parent's", and a product can have its own rate.

## C3. Seller app

**Product form.** `gstRate` on `POST /seller/products` and `PATCH /seller/products/:id`:

| Send | Meaning |
|---|---|
| Nothing, or `null` | **The normal case**: the category's rate is used |
| `0` | This product has no GST. It is a real rate, not "empty" |
| `5`, `18`, … | Only this product, whatever the category says |

- Label: "GST % (leave empty to use the category's rate)". Keep it empty by default and make it optional.
- **An empty box must be sent as `null`, never as `0`**: 0 would sell the product without GST.
- Offer a list, not free typing: 0, 0.25, 3, 5, 12, 18, 28, 40.
- When editing, show an empty box for `null`, and "0%" for `0`.
- Sending `null` on an edit goes back to the category's rate.

```dart
const gstSlabs = <num>[0, 0.25, 3, 5, 12, 18, 28, 40];

DropdownButtonFormField<num?>(
  value: gstRate, // null = use the category's rate
  items: [
    const DropdownMenuItem(value: null, child: Text("Use the category's rate")),
    // A saved rate outside the list must still be shown, or Flutter throws.
    for (final r in {...gstSlabs, if (gstRate != null) gstRate!})
      DropdownMenuItem(value: r, child: Text('$r%')),
  ],
  onChanged: (v) => setState(() => gstRate = v),
);
// body: 'gstRate': gstRate   (null is sent as null)
```

**Orders and invoice.** `items[].gstRate` on an order is the rate that was used; `null` means the common
rate. The invoice shows the right rate and the CGST / SGST or IGST split for every line (G4). Nothing to
build.

## C4. Test

| # | App | Do | Expect |
|---|---|---|---|
| 1 | Customer | Cart with two categories of different rates | One GST line equal to the server's `tax`; no percent |
| 2 | Customer | Add one more piece | GST follows, no old value stays on the screen |
| 3 | Customer | Item total + GST + fees − discounts | Equal to `grandTotal` as sent |
| 4 | Seller | Save a product with the GST box empty | `gstRate` is `null` when loaded again |
| 5 | Seller | Save 0%, open again | "0%", not empty |
| 6 | Seller | Change it back to "category's rate" | `null` |
| 7 | Seller | Invoice of an order with two rates | Each line has its own rate |

---

<a id="part-d"></a>

# Part D. Customer: payment, bill and online offer

[D1. The flow](#d1-the-flow) · [D2. The two fields](#d2-the-two-fields) · [D3. Get the bill](#d3-get-the-bill) · [D4. What to show in the cart](#d4-what-to-show-in-the-cart) · [D5. Place the order](#d5-place-the-order) · [D6. Errors](#d6-errors) · [D7. After the order](#d7-after-the-order) · [D8. Dart](#d8-dart) · [D9. Checklist](#d9-checklist)

A customer who pays online can get money off the final bill, for example ₹30. Cash and wallet orders pay the full
bill. The server does all the maths: the app sends the payment method, shows the lines it gets back, and opens Razorpay
with the amount from the server. **Never write "30" in the app**: the admin can change the amount, set a minimum or
turn the offer off at any time. Online payment and the offer are on, on live.

The name is `OfferOnline` with a capital **O**.

## D1. The flow

```mermaid
flowchart TD
    A[Customer opens cart] --> P["GET /settings/business<br/>show the options that are on"]
    P --> B["POST /orders/checkout/calculate<br/>with paymentMethod"]
    B --> C[Show bill and onlineOffer]
    C --> D{Customer changes<br/>payment method?}
    D -- Yes --> B
    D -- No --> E["POST /orders/checkout<br/>with paymentMethod and OfferOnline"]
    E -- "409 online_offer_changed" --> F[Show message, load the bill again]
    F --> B
    E -- "201, cash or wallet" --> S[Order placed]
    E -- "201, razorpay" --> G[Open Razorpay with razorpay.amount]
    G -- Paid --> H["POST /orders/checkout/:checkoutId/verify-payment"]
    H --> S
    G -- "Failed, try again" --> I["POST /orders/checkout/:checkoutId/retry-payment"]
    I --> G
    G -- "Customer gives up" --> J["POST /orders/checkout/:checkoutId/abandon"]
```

## D2. The two fields

### `OfferOnline` (number, rupees)

What is taken off **this** bill with the payment method you sent. It is already taken off
`grandTotal` / `total`. Do not subtract it again.

| `paymentMethod` sent | `OfferOnline` |
| --- | --- |
| `razorpay` | The offer, for example `30`, when the order qualifies |
| `cash`, `wallet`, `razorpay_qr` (pay by QR at the door) | `0` |
| Not sent | `0`, so the customer sees the full price |

For online payment always send `razorpay`, whether the customer then uses UPI, a card or net
banking.

### `onlineOffer` (object or `null`)

Describes the offer **whatever** method is selected, so you can show it while cash is still
picked. `null` means there is no offer now: show nothing.

| Field | Type | Meaning |
| --- | --- | --- |
| `title` | string | Ready to show, for example "₹30 off when you pay online" |
| `amount` | number | The offer the admin set |
| `minOrderValue` | number | Items total (after the coupon) needed. `0` = no minimum |
| `paymentMethods` | string[] | `["razorpay"]` |
| `eligible` | bool | Whether this cart gets it when paid online |
| `reason` | string | When not eligible because of the minimum: "Add ₹400 more to get ₹30 off when you pay online." Otherwise empty |
| `discount` | number | What this cart would save by paying online. `0` when not eligible |

`discount` can be less than `amount` on a very small bill, because at least ₹1 is always left
to pay. Show the saving from `discount`, not from `amount`.

Do not read the offer from `GET /settings/fees`: it has the admin's amount, but does not know
whether online payment is on or whether this cart qualifies.

## D3. Get the bill

```http
POST /orders/checkout/calculate
```

```json
{
  "items": [
    { "itemId": "<productId>", "sellerId": "<sellerId>", "name": "Demo Kurta", "price": 1100, "quantity": 1 }
  ],
  "deliveryAddress": { "street": "12 MG Road", "city": "Indore", "state": "Madhya Pradesh", "zipCode": "452010", "phone": "9000000000", "latitude": 22.71, "longitude": 75.85 },
  "fulfilmentMode": "standard",
  "paymentMethod": "razorpay"
}
```

The fields of both checkout calls:

| Field | Needed | Meaning |
| --- | --- | --- |
| `items[]` | yes | `itemId`, `sellerId`, `name`, `price`, `quantity`; also `variantId`, `variantName`, `variantPrice`, `otherPrice` for a variant |
| `fulfilmentMode` | yes | `quick` or `standard`. If missing, it counts as `quick` |
| `deliveryAddress` | yes | The full address with `street`, `city`, `state`, `zipCode`, `phone` and the map position (E3) |
| `paymentMethod` | yes | `razorpay`, `cash`, `wallet` or `razorpay_qr` |
| `couponCode` | no | One code. When it cannot be used, the bill still comes and `couponRefusal` tells why |
| `coins` | no | How many coins to use. The answer's `coinsUsed` can be less |
| `OfferOnline` | when placing | D5 |
| `customerName`, `customerPhone`, `deliveryInstructions`, `note`, `scheduledAt`, `resellerRef` | no | Only when placing the order |

Response `data` (fields that matter here):

```json
{
  "subtotal": 1100,
  "tax": 220,
  "packagingFee": 0,
  "deliveryFee": 29.5,
  "platformFee": 12,
  "discount": 0,
  "couponCode": null,
  "OfferOnline": 30,
  "onlineOffer": {
    "title": "₹30 off when you pay online",
    "amount": 30,
    "minOrderValue": 0,
    "paymentMethods": ["razorpay"],
    "eligible": true,
    "reason": "",
    "discount": 30
  },
  "coinsUsed": 0,
  "coinsDiscount": 0,
  "grandTotal": 1331.5
}
```

The same cart with `"paymentMethod": "cash"` gives `"OfferOnline": 0`,
`"grandTotal": 1361.5` and the same `onlineOffer`.

With a minimum order of ₹1,500 set by the admin:

```json
{
  "title": "₹30 off when you pay online",
  "amount": 30,
  "minOrderValue": 1500,
  "paymentMethods": ["razorpay"],
  "eligible": false,
  "reason": "Add ₹400 more to get ₹30 off when you pay online.",
  "discount": 0
}
```

Things to know:

- **`deliveryFee` in this response already includes its GST** (25 + 4.50 = 29.50). Do not add
  GST to it again.
- `discount` is the coupon only. The offer is never inside it, so show two separate lines.
- The offer is given **once per checkout**, also when the cart has several stores. The top
  level has the full amount. `childPricings[].pricing.OfferOnline` is each store's part
  (for example 19.80 and 10.20) and adds up to the full amount.
- It works together with a coupon and coins. Coins are applied to the bill after the offer.

**If you use the single-store route** `POST /orders/calculate`, send `paymentMethod` the same
way. The answer is in `data.pricing`, the amount to pay is called `total`, and `deliveryFee`
(25) and `deliveryFeeGst` (4.50) are separate there.

## D4. What to show in the cart

### Which payment options

```http
GET /settings/business
```

No token needed. In `data`:

```json
{ "payments": { "online": true, "cashOnDelivery": true } }
```

| Field | `true` | `false` |
| --- | --- | --- |
| `payments.online` | Show "Pay online" | Hide it. The server refuses online orders |
| `payments.cashOnDelivery` | Show "Cash on Delivery" | Hide it. The server refuses cash orders |

- `online` is `true` only when the admin has it on **and** the Razorpay keys are on the server.
- The same response also has `paymentSwitches`. That is the admin's raw setting and can be
  empty: do not use it.
- Read it each time the cart opens. Do not save it on the phone: the admin can change it at
  any time.
- If the selected option is no longer on, select one that is, and ask for the bill again.
- If `payments` is missing or the request fails, show both options. The server still checks
  when the order is placed.
- The two calls answer different questions: `payments.online` says whether customers can pay
  online, `onlineOffer` says whether there is an offer. **Online payment can be on with
  `onlineOffer: null`** (the admin switched the offer off). Then still show "Pay online",
  without offer text.

### The bill

```
Item total                    ₹1100.00
Delivery fee                    ₹29.50
Platform fee                    ₹12.00
GST                            ₹220.00   tax, without a percent (C2)
Coupon discount               −₹…        only when discount > 0
Online payment offer           −₹30.00   only when OfferOnline > 0
Coins                         −₹…        only when coinsDiscount > 0
--------------------------------------
To pay                        ₹1331.50   grandTotal, as sent
```

### Offer text on the payment option

| Case | Text on "Pay online" |
| --- | --- |
| `onlineOffer == null` | Nothing extra |
| `eligible == true` | `title` |
| `eligible == false` and `reason` is not empty | `reason` |

**Wallet:** its price has no offer. When online is selected, the wallet would need
`grandTotal + OfferOnline`. Use that to decide whether the balance is enough, or ask for the
bill again with `"paymentMethod": "wallet"`.

**While the new bill is loading** after a change of method, disable the pay button. Otherwise
the customer can confirm an old total.

## D5. Place the order

```http
POST /orders/checkout
```

Send the same body as the bill request, plus the offer you showed:

```json
{
  "items": [ "...same as above..." ],
  "deliveryAddress": { "street": "12 MG Road", "city": "Indore", "state": "Madhya Pradesh", "zipCode": "452010", "phone": "9000000000", "latitude": 22.71, "longitude": 75.85 },
  "fulfilmentMode": "standard",
  "paymentMethod": "razorpay",
  "OfferOnline": 30
}
```

`OfferOnline` is a check, not an instruction: the server always works out the real amount. If
the offer is now **smaller** than what you send, the order is refused instead of charging the
customer more than they saw. Send exactly the last value you showed, also when it is `0`.

Response `201`, `data` (shortened):

```json
{
  "checkout": {
    "checkoutId": "CHK-MY1GLGUC-414R",
    "pricing": { "platformFee": 12, "discount": 0, "OfferOnline": 30, "grandTotal": 1331.5 },
    "payment": { "method": "razorpay", "status": "pending" },
    "status": "pending"
  },
  "childOrders": [ { "pricing": { "OfferOnline": 30, "total": 1331.5 } } ],
  "razorpay": { "key": "rzp_…", "orderId": "order_…", "amount": 133150, "currency": "INR" }
}
```

**`razorpay.amount` is in paise** and already has the offer taken off. Give `key`, `orderId`,
`amount` and `currency` to the Razorpay SDK as they are. If you calculate the amount yourself,
the payment will not be verified.

The single-store route `POST /orders` accepts `paymentMethod` and `OfferOnline` in the same way.

### After Razorpay

| Step | Request |
| --- | --- |
| Paid | `POST /orders/checkout/:checkoutId/verify-payment` with `razorpayOrderId`, `razorpayPaymentId`, `razorpaySignature` |
| Pay again | `POST /orders/checkout/:checkoutId/retry-payment`, body `{}` |
| Customer gives up | `POST /orders/checkout/:checkoutId/abandon` |

> The `checkoutId` in these paths is the `CHK-…` number from the answer above. In an **order**, that number is
> `orderGroupId`; the order's own `checkoutId` is a database id and gives 404 here.

A retry keeps the price of the placed order, even if the admin has changed the offer since:

```json
{
  "checkoutId": "CHK-MY1GLGUC-414R",
  "holdEndsAt": "2026-12-24T11:39:11.174Z",
  "grandTotal": 1331.5,
  "razorpay": { "key": "rzp_…", "orderId": "order_…", "amount": 133150, "currency": "INR" }
}
```

A retry is always an online payment. To change to cash after placing an online order, abandon
that checkout and place a new one: the bill is then the full amount.

## D6. Errors

**Offer changed: `409`**

```json
{
  "success": false,
  "message": "The online payment offer has changed. Please check the new total and try again.",
  "data": { "reason": "online_offer_changed", "OfferOnline": 10 }
}
```

No order was placed and nothing was charged. Show `message`, ask for the bill again, and let
the customer confirm the new total. **Do not place the order again automatically.** Check
`data.reason`, not only the 409 code, because other problems also use 409.

**Payment option not available: `400`**

| Sent | `message` |
| --- | --- |
| `razorpay` while online is off | "Online payment is not available right now. Please choose Cash on Delivery." |
| `cash` while cash is off | "Cash on Delivery is not available right now. Please pay online." |

No order was placed. Show `message`, read `GET /settings/business` again and update the
options. The texts can change, so do not compare them in code.

**No `razorpay` object in the `201` answer** to an online order: do not open Razorpay and do not
show "Order placed". Show "Online payment could not be started" and let the customer choose
another method.

## D7. After the order

**Order details and list.** `GET /orders`, `GET /orders/:id` and
`GET /orders/checkout/:checkoutId` have `OfferOnline` inside `pricing`. Show the line
"Online payment offer −₹30" when it is more than 0. `total` already has it taken off.

For a cart with several stores, each order has only **its own part** (19.80 and 10.20).
The full ₹30 is in the checkout's `pricing`.

Older orders do not have the field. Read a missing value as 0.

**Returns.** The customer gets back what they really paid for the item, so an order with the
offer refunds a little less than the item's full price:

| Order: 2 × ₹1,100, paid online with ₹30 off | Refund |
| --- | --- |
| Return 1 | ₹1,305.23 (without the offer: ₹1,320.00) |
| Return 2 | ₹2,610.46 (without the offer: ₹2,640.00) |

Show the return's `amounts.refundAmount` as sent. `amounts.OfferOnline` is the part of the
offer that belongs to the returned items; it is there only when there is one, and you do not
have to show it.

## D8. Dart

```dart
double _num(dynamic v) => v is num ? v.toDouble() : double.tryParse('$v') ?? 0;

class OnlineOffer {
  final String title;
  final String reason;
  final double minOrderValue;
  final double discount;
  final bool eligible;

  OnlineOffer.fromJson(Map<String, dynamic> j)
      : title = j['title'] ?? '',
        reason = j['reason'] ?? '',
        minOrderValue = _num(j['minOrderValue']),
        discount = _num(j['discount']),
        eligible = j['eligible'] == true;

  /// Text for the "Pay online" option, or null when there is nothing to say.
  String? get label => eligible ? title : (reason.isEmpty ? null : reason);
}

class PaymentOptions {
  final bool online;
  final bool cashOnDelivery;

  /// `business` is `data` of GET /settings/business. A missing value counts as on:
  /// the server checks again when the order is placed.
  PaymentOptions.fromBusiness(Map<String, dynamic> business)
      : online = business['payments']?['online'] != false,
        cashOnDelivery = business['payments']?['cashOnDelivery'] != false;
}

class CheckoutBill {
  final double grandTotal;
  final double offerOnline;       // 0 when missing: older server or no offer
  final OnlineOffer? onlineOffer; // null when missing or switched off

  CheckoutBill.fromJson(Map<String, dynamic> j)
      : grandTotal = _num(j['grandTotal']),
        offerOnline = _num(j['OfferOnline']),
        onlineOffer = j['onlineOffer'] == null
            ? null
            : OnlineOffer.fromJson(Map<String, dynamic>.from(j['onlineOffer']));
}
```

Asking for the bill again when the method changes (`api`, `cartBody` and `showMessage` stand
for your own code):

```dart
Future<void> onPaymentMethodChanged(String method) async {
  setState(() { paymentMethod = method; loadingBill = true; });
  final request = ++billRequest; // ignore a slow answer for the previous method
  try {
    final data = await api.post('/orders/checkout/calculate',
        {...cartBody(), 'paymentMethod': method});
    if (!mounted || request != billRequest) return;
    setState(() => bill = CheckoutBill.fromJson(data));
  } finally {
    if (mounted && request == billRequest) setState(() => loadingBill = false);
  }
}
```

Placing the order (here `ApiException` has `statusCode`, `message` and the body's `data`):

```dart
try {
  final data = await api.post('/orders/checkout', {
    ...cartBody(),
    'paymentMethod': paymentMethod,
    'OfferOnline': bill.offerOnline,
  });
  if (paymentMethod == 'razorpay') {
    final rz = data['razorpay'];
    if (rz == null) {
      showMessage('Online payment could not be started. Please choose another method.');
      return;
    }
    openRazorpay(rz);
  }
} on ApiException catch (e) {
  showMessage(e.message);
  if (e.statusCode == 409 && e.data?['reason'] == 'online_offer_changed') {
    await onPaymentMethodChanged(paymentMethod); // customer confirms the new total
  }
}
```

The name is `OfferOnline` with a capital **O**. `offerOnline` in the JSON will not work.

## D9. Checklist

- [ ] "Pay online" and "Cash on Delivery" follow `payments` from `GET /settings/business`.
- [ ] `paymentMethod` is sent in every bill request, and the bill loads again when it changes.
- [ ] The pay button is disabled while the bill is loading.
- [ ] The line "Online payment offer" shows only when `OfferOnline > 0`, apart from the coupon.
- [ ] The "Pay online" option shows `title` or `reason`; nothing when `onlineOffer` is `null`.
- [ ] No "30" and no subtraction in the app; `grandTotal` is shown as sent.
- [ ] `OfferOnline` is sent when placing the order.
- [ ] 409 with `online_offer_changed` loads the bill again and waits for the customer.
- [ ] Razorpay opens with `razorpay.amount` (paise) from the server.
- [ ] Order details and list show the offer; old orders without the field open normally.

**Test cases**

| # | Do this | Expect |
| --- | --- | --- |
| 1 | Select COD | No offer line, full total |
| 2 | Change to online | Offer line, total lower by exactly `onlineOffer.discount` |
| 3 | Change back to COD | Offer line gone, full total again |
| 4 | Select wallet | No offer, full total |
| 5 | Cart below the admin's minimum | No offer, `reason` shown on "Pay online" |
| 6 | Coupon that takes the items below the minimum | Offer goes away |
| 7 | Two stores in one cart | One offer in total, not one per store |
| 8 | Coupon, coins and online together | Three separate lines, total as sent |
| 9 | Admin lowers the offer while the cart is open, then place the order | 409, message, new bill, no order |
| 10 | Admin turns the offer off, open the cart again | No offer text anywhere |
| 11 | Close Razorpay, then retry | Same amount as before |
| 12 | Pay online | Razorpay amount = `grandTotal` = total in order details |
| 13 | Open an order from before this change | Opens normally, no offer line |
| 14 | `payments.online` is `false` | "Pay online" is hidden, cash is selected, cash orders work |
| 15 | Online payment on, offer off in admin | "Pay online" is shown without offer text |
| 16 | Online payment is switched off while the cart is open, then place an online order | 400, message, options are updated, no order |

---

<a id="part-e"></a>

# Part E. Shop orders by courier (customer and seller)

[E1. The flow](#e1-the-flow) · [E2. For all requests](#e2-for-all-requests) · [E3. Customer app: before and while ordering](#e3-customer-app-before-and-while-ordering) · [E4. Seller app: accept, book, print](#e4-seller-app-accept-book-print) · [E5. Seller app: tracking](#e5-seller-app-tracking) · [E6. Seller app: parcel cancelled or changed in the Shiprocket panel](#e6-seller-app-parcel-cancelled-or-changed-in-the-shiprocket-panel) · [E7. Customer app: tracking screen](#e7-customer-app-tracking-screen) · [E8. All values of `shipment.status`](#e8-all-values-of-shipmentstatus) · [E9. Push and socket](#e9-push-and-socket) · [E10. Customer app: cancel and return](#e10-customer-app-cancel-and-return) · [E11. Dart for tracking and status texts](#e11-dart-for-tracking-and-status-texts) · [E12. Checklist](#e12-checklist)

Everything for an order with `fulfilmentMode: "standard"`: address, order, booking, tracking, cancelled parcels, notices
and returns. Customer app: E3, E7, E8, E9, E10. Seller app: E4, E5, E6, E8, E9.

> **Live books real Shiprocket parcels.** Each booking costs money and can bring a courier to the store. Book only
> your own test orders, after asking the backend team.

## E1. The flow

```mermaid
sequenceDiagram
    participant C as Customer app
    participant B as Sopovi backend
    participant S as Seller app
    participant R as Shiprocket
    C->>B: Price quote, then place the order (fulfilmentMode standard)
    B-->>S: New order (created)
    S->>B: confirmed, then preparing
    S->>B: Book courier
    B->>R: Create order, get number, ask for pickup, make label
    B-->>S: shipment with awb and label (ready_for_pickup)
    B-->>C: Push "Your order is packed"
    loop Every 30 minutes, or when an app opens tracking
        B->>R: Where is the parcel?
        R-->>B: Status and scans
        B-->>C: Push once per step
    end
    alt Parcel cancelled in the Shiprocket panel
        B-->>S: Push shipment_cancelled (awb is removed)
        S->>B: Book again, or cancel the order
    else Courier changed in the panel
        B-->>S: Push shipment_changed (print the new label)
    end
    B-->>C: delivered
    C->>B: Return request, inside the return window
```

### Two statuses, do not mix them up

| Field | What it is | Values |
|---|---|---|
| `orderStatus` | Where the order is in Sopovi. Decides which buttons to show | `created`, `confirmed`, `preparing`, `ready_for_pickup`, `picked_up`, `delivered`, `cancelled_by_user`, `cancelled_by_seller`, `cancelled_by_admin` |
| `shipment.status` | What the courier said last. Only for text and icons | E8 |

## E2. For all requests

- `:orderId` can be the order's `_id` or its `ORD-…` number.
- This guide is only for orders with `fulfilmentMode: "standard"` (Shop). For `quick`, hide
  everything about couriers.
- Times are UTC. Convert with `.toLocal()`.
- An AWB is text, not a number.
- Errors and `ApiError`: A1 and A3.

## E3. Customer app: before and while ordering

### E3.1. Delivery dates

`GET /catalog/delivery-estimate?pincode=452010&cod=1&sellerId=…` (no login needed)

```json
{
  "data": {
    "pincode": "452010", "serviceable": true, "minDays": 2, "maxDays": 4,
    "fromDate": "2026-12-30", "toDate": "2027-01-01", "source": "default"
  }
}
```

- Send `sellerId` when you know the store, and `cod=1` for cash on delivery.
- `serviceable: false`: no courier goes there. Say so before checkout.
- Same `fromDate` and `toDate`: show one date.
- A PIN that is not 6 digits gives 400 `pincode must be 6 digits`.

### E3.2. The address

| Field | Rule |
|---|---|
| `zipCode` | Exactly 6 digits, the first not `0` |
| `street`, `city`, `state` | Not empty |
| Phone | 10-digit Indian mobile starting with 6 to 9. Spaces, `+91` and a leading `0` are fine |

One valid phone is enough: `customerPhone`, the address's `phone` or the account's phone. **Check
saved addresses again before checkout**; old ones may have no PIN code.

```dart
bool isValidPin(String v) => RegExp(r'^[1-9]\d{5}$').hasMatch(v.trim());

bool isValidMobile(String v) {
  final d = v.replaceAll(RegExp(r'\D'), '').replaceFirst(RegExp(r'^(91|0)(?=\d{10}$)'), '');
  return RegExp(r'^[6-9]\d{9}$').hasMatch(d);
}
```

### E3.3. Price quote

`POST /orders/calculate` and `POST /orders/checkout/calculate` answer 200 with the prices and
`addressIssue`: `null`, or

```json
{ "message": "Complete your delivery address for a Shop order. Missing or wrong: pincode.", "missing": ["pincode"] }
```

Show `message` above the Pay button with "Edit address", and turn Pay off. Send the full address
in `deliveryAddress`, else nothing is checked. `null` is not a promise: handle E3.4 too.

### E3.4. Place the order

`POST /orders` (one store) or `POST /orders/checkout` (several), with
`"fulfilmentMode": "standard"`. Bodies, payment and the online discount: part D.

| 400 message | Do |
|---|---|
| `Complete your delivery address for a Shop order. Missing or wrong: …` | Open the address form. `data.missing` holds `pincode` (your field `zipCode`), `street`, `city`, `state`, `phone` |
| `Street required`, `City required`, `State required` | The same, but without `data` |
| `Delivery is not available at this pincode.` | Ask for another address. Keep the cart |
| `Cash on Delivery is not available at this pincode. Please pay online.` | Open the payment choice |

## E4. Seller app: accept, book, print

### E4.1. Accept or reject

`PATCH /seller/orders/:orderId/status`

| Body | When |
|---|---|
| `{ "orderStatus": "confirmed" }` | Accept |
| `{ "orderStatus": "preparing" }` | Packing started |
| `{ "orderStatus": "cancelled_by_seller", "reason": "out_of_stock" }` | Reject. `reason` is `out_of_stock`, `size_unavailable`, `cannot_ship` or `other` |

Never send `ready_for_pickup`, `picked_up` or `delivered` for a Shop order. Booking and the courier
set them.

### E4.2. Book the courier

Show **Book courier** when all are true:

- `fulfilmentMode == "standard"`
- `orderStatus` is `confirmed`, `preparing` or `ready_for_pickup`
- `shipment?.awb` is empty

`POST /seller/orders/:orderId/shipment`

```json
{ "weightGrams": 700, "dimensions": { "length": 25, "breadth": 20, "height": 5 } }
```

| Field (both optional, for the whole packed parcel) | Rule | If not sent |
|---|---|---|
| `weightGrams` | 50 to 50000 | Product weights, else pack size, else 500 g a unit |
| `dimensions` | cm, 0.5 to 300; all three or none | Product sizes, else 20 × 15 × 10 |

Ask the seller to check the weight: couriers charge by it.

```json
{
  "success": true,
  "message": "Shipment created successfully",
  "data": {
    "order": { "orderStatus": "ready_for_pickup" },
    "shipment": {
      "provider": "shiprocket", "providerOrderId": "101", "shipmentId": "201",
      "awb": "14123456789012", "courierName": "Delhivery",
      "labelUrl": "https://…/label.pdf", "etd": null,
      "weightGrams": 700, "dimensions": { "length": 25, "breadth": 20, "height": 5 },
      "pickupRequestedAt": "2026-12-29T07:52:32.200Z"
    }
  }
}
```

- It takes some seconds. Show a loader, disable the button, use a timeout of 60 seconds.
- **After a timeout** load `GET /seller/orders/:orderId` first. If `shipment.awb` is there, it worked.
- Pressing Book again is safe: a booked order answers with the **same** number, and a failed booking
  continues. It never makes a second parcel.
- The pickup is asked for automatically. There is no pickup button.

After a **failed** try the order has a `shipment` without an `awb`, with the reason in `lastBookingError`. Show that
text in small letters under **Book courier**. The weight the seller typed is kept for the next try. So never test
`shipment != null`; test `shipment?.awb`.

While a booking runs (normally seconds, at most about 2 minutes) every status change answers 400
`A courier is being booked for this order right now. Please try again in a minute.` Load the order again.

Errors (all 400, show the message):

| Message | Meaning |
|---|---|
| `Accept the order before booking a courier.` | Still `created` |
| `Quick orders are delivered by a rider, not a courier.` | Wrong channel |
| `A courier can't be booked for an order that is '…'.` | Cancelled, delivered and so on |
| `A courier is already being booked for this order.` | Pressed twice; wait, then reload |
| `Parcel weight must be between 50 g and 50 kg` | Fix the weight |
| `Length, breadth and height must all be provided in cm` | A side is missing |
| `The customer's delivery details are not complete. Missing or wrong: …` | Names what is wrong in the customer's address |
| `Complete the store's pickup details before booking a courier. Missing or wrong: …` | Seller must fix the store's address, PIN or phone |
| `The courier did not accept this booking: …` | Shiprocket refused; the reason follows |
| `This booking was cancelled in the courier's panel. Please book again.` | Press Book again |
| `This booking was started with …, which is switched off now. Ask support to cancel it first.` | Contact support |
| `Order … already has a parcel in the courier's panel (AWB …). Ask support to check it.` | Contact support |

### E4.3. Label

Show **Print label** whenever `shipment.awb` is there, also when `labelUrl` is empty. It opens the **Sopovi label**:
G1 has the request, the errors and the code. `labelUrl` in the order is the courier's own, plain label.

### E4.4. Cancelling after booking

Nobody can cancel the order while `awb` is filled. The seller gets 400
`A courier is already booked for this order. Cancel the shipment first.` (the customer's text is in
E10). Only an admin can cancel the parcel. After that `awb` is empty and the order can be booked again or cancelled.

## E5. Seller app: tracking

`GET /seller/orders/:orderId/shipment/track`

It also fills `etd`, and opening it moves the order on at once instead of within 30 minutes.

```json
{
  "success": true,
  "message": "Shipment tracking retrieved",
  "data": {
    "awb": "14123456789012",
    "shipment": {
      "provider": "shiprocket",
      "awb": "14123456789012",
      "courierName": "Delhivery",
      "status": "in_transit",
      "etd": "2026-12-31T12:30:00.000Z",
      "labelUrl": "https://…/label.pdf",
      "lastTrackedAt": "2026-12-29T07:52:31.539Z"
    },
    "tracking": {
      "currentStatus": "in_transit",
      "etd": "2026-12-31T12:30:00.000Z",
      "ndr": null,
      "trackingEvents": [
        { "status": "in transit", "activity": "Left hub", "location": "Bhopal", "timestamp": "2026-12-29T09:00:00.000Z" }
      ]
    }
  }
}
```

(`shipment` has a few more fields; ignore what you do not know.)

- Here the list is `tracking.trackingEvents` with **`timestamp`**; in the customer endpoint it is
  `events` with **`at`**. In the seller's list the order is the courier's own: sort it by
  `timestamp`, newest first.
- `tracking.currentStatus` can be `""`. Show `shipment.status` instead; it keeps the last known one.
- The same 2-minute rule applies.

## E6. Seller app: parcel cancelled or changed in the Shiprocket panel

### E6.1. The parcel was cancelled in the Shiprocket panel

The order **stays** `ready_for_pickup`. It is not cancelled. The order now carries:

```json
{
  "orderStatus": "ready_for_pickup",
  "shipment": {
    "awb": null,
    "status": "cancelled",
    "cancelledAwb": "14123456789012",
    "cancelledAt": "2026-12-29T07:52:32.074Z",
    "cancelReason": "Cancelled in the courier panel",
    "labelUrl": "",
    "courierName": "Delhivery"
  }
}
```

`status` can also be **`null`** here (only the tracking number was cancelled, not the whole
Shiprocket order). So do not test for `status == "cancelled"`. Test like this:

| `shipment` | Meaning | Screen |
|---|---|---|
| `null`, or no `awb` and no `cancelledAwb` | Never booked, or the last try failed | **Book courier** |
| No `awb`, `cancelledAwb` filled | Cancelled | "Courier cancelled. Book again." with **Book courier** and **Cancel order** |
| `awb` filled | Booked, **also when `cancelledAwb` is filled** (an older parcel) | Label and tracking |

What to do:

- Hide the old label and the old number as soon as `awb` is empty. A parcel with the old label
  will not be collected.
- **Book again** is the normal call: `POST /seller/orders/:orderId/shipment`. The answer has a
  **new** `awb`. Print the new label.
- **Cancel order** works again as usual, for the seller and for the customer.
- If the seller has the tracking screen open at that moment, it answers 200 once with `awb: null`
  and `tracking.currentStatus: "cancelled"`. After that it answers 400
  `This shipment was cancelled. Book the courier again.` (or `No courier shipment generated for
  this order yet`). In all three cases: leave the tracking screen and reload the order.

### E6.2. The courier was changed in the panel

Same order, still booked, but `awb` and `courierName` are new and `cancelledAwb` is the old number.
The Sopovi label (G1) has the new number at once. The courier's own `labelUrl` can be `""` for up to about 30 minutes.

Show: "Courier changed. Print the new label." Do not book again.

## E7. Customer app: tracking screen

`GET /orders/:orderId/shipment/track` with the customer's token.

### A parcel on its way

```json
{
  "success": true,
  "message": "Shipment tracking retrieved",
  "data": {
    "shipment": {
      "awb": "14123456789012",
      "courierName": "Delhivery",
      "etd": "2026-12-31T12:30:00.000Z",
      "status": "in_transit"
    },
    "events": [
      { "status": "in transit", "activity": "Left hub", "location": "Bhopal", "at": "2026-12-29T09:00:00.000Z" },
      { "status": "picked up", "activity": "Picked up", "location": "Indore", "at": "2026-12-29T03:30:00.000Z" }
    ],
    "refreshed": true
  }
}
```

| Field | Can be `null` or empty | Meaning |
|---|---|---|
| `shipment` | **Yes** | `null`: there is no parcel now (not booked yet, or cancelled) |
| `shipment.awb` | No | Tracking number. Offer "Copy" |
| `shipment.courierName` | Can be `""` | Show "Courier" then |
| `shipment.etd` | **Yes** | Expected delivery. Hide the line when `null` |
| `shipment.status` | No | E8. `manifested` just after booking |
| `events` | Can be `[]` | Scans, **newest first**. Do not sort again |
| `events[].status` | Can be `""` | The courier's own word. Do **not** use it in code; show `activity` |
| `events[].location` | Can be `""` | Hide when empty |
| `events[].at` | **Yes** | UTC. Convert with `.toLocal()` |
| `refreshed` | No | `false`: the courier did not answer. Section below |

### No parcel

Before the store books, and after the parcel was cancelled:

```json
{ "success": true, "message": "Shipment tracking retrieved", "data": { "shipment": null, "events": [], "refreshed": true } }
```

This is **200, not an error**. Show the text for `orderStatus` ("Packed, waiting for the courier").

### Just booked

`shipment` is filled and `events` is `[]`. Show "The courier will collect your parcel soon".

### The courier does not answer

Still 200, with `refreshed: false`, the last known status and `events: []`. Keep the
timeline already on the screen, if there is one, and show a small line: "Couldn't update just now.
Pull to refresh." Do not show an error page.

### Errors

| Code | When | Do |
|---|---|---|
| 401 | Token missing or expired | Refresh the token as usual |
| 404 `Order not found` | Not this customer's order, or a wrong id | Go back to the order list |

### When to call it

- When the tracking screen opens, on pull-to-refresh, and when a push or socket event for this
  order arrives while the screen is open.
- **Do not poll.** The server asks the courier at most once every 2 minutes per parcel and gives
  the same answer in between. After a failed ask it tries again after 30 seconds.
- Opening this screen can also move the order (for example to `picked_up` or `delivered`). **Load
  `GET /orders/:orderId` after it**, not at the same time, so both show the same thing.

### In the order itself

`shipment` is also part of `GET /orders` and `GET /orders/:orderId`, without the scans. Use it for the
order list; use the tracking endpoint for the timeline.

## E8. All values of `shipment.status`

Go through the table from top to bottom. The first match wins.

| Check | Customer app | Seller app |
|---|---|---|
| `orderStatus` is `delivered` | Delivered | Delivered |
| `orderStatus` starts with `cancelled` | Cancelled | Cancelled |
| `shipment?.awb` is empty | Text for `orderStatus` | E6.1 |
| `lost`, `damaged`, `destroyed` | Problem with the parcel. Our support team is on it | Parcel lost / damaged / destroyed. Contact support |
| `rto_initiated`, `rto_in_transit` | Going back to the store. Contact support | Coming back to your store |
| `rto_delivered`, `rto_received` | Returned to the store. Contact support | Returned to your store |
| `undelivered` | Delivery attempt failed (`shipment.ndr.lastReason`) | Delivery attempt failed, with the reason |
| `out_for_delivery` | Out for delivery today | Out for delivery |
| `picked_up`, `in_transit` | Shipped with `courierName` | On the way |
| `out_for_pickup` | Packed. The courier is coming to collect it | Courier is on the way to you. Keep the parcel ready |
| `manifested`, or missing / `null` | Packed, waiting for the courier | Booked, waiting for pickup |
| `cancelled` with `awb` still filled | "Contact support" | "Contact support". Do not book |
| Anything else | On the way if `orderStatus` is `picked_up`, else Packed | Same |

- `lost`, `damaged` and `destroyed` also move the order to `picked_up`, and hub scans count as
  `in_transit`. More words may be added later, so keep the "Anything else" row.
- The last known status stays when the courier sends nothing or an unknown word.
- `cancelled` with an `awb` is rare: the courier cancelled a parcel that had already left the
  store. An admin is told.
- `shipment.ndr` is in the order (`GET /orders/:orderId`), not in the customer's tracking answer:
  `{ "attempts": 1, "lastReason": "Undelivered: phone off", "lastAt": "…" }`. It can stay after a
  later successful try, so use it only when the status is `undelivered`.

**Buttons follow `orderStatus` and `awb`, never `shipment.status`.** The customer's Cancel button:
only while `awb` is empty and the order is not `picked_up`, `delivered` or cancelled. It therefore
comes back after a panel cancel.

## E9. Push and socket

In all of these, **`orderId` and `orderMongoId` are the order's `_id`**, not the `ORD-…` number.
The number is in the title. Push data values are always strings.

### Customer: push

| Step | `data.type` | `data.shipmentStatus` | Title |
|---|---|---|---|
| Booked | `shipment_booked` | - | Your order is packed |
| Shipped | `order_status_update` | - | Order ORD-… shipped |
| Out for delivery | `order_status_update` | `out_for_delivery` | Order ORD-… is out for delivery |
| Failed attempt | `order_status_update` | `undelivered` | Order ORD-… could not be delivered |
| Going back | `order_status_update` | `rto_…` | Order ORD-… is going back |
| Lost or damaged | `order_status_update` | `lost`, `damaged`, `destroyed` | Problem with order ORD-… |

```json
{
  "type": "order_status_update",
  "orderId": "6b3366bf8106d793682e9665",
  "orderMongoId": "6b3366bf8106d793682e9665",
  "orderStatus": "picked_up",
  "shipmentStatus": "out_for_delivery"
}
```

- On tap: open the order's tracking screen with `orderId`.
- For unpaid cash orders, the "out for delivery" text already names the amount to keep ready. Do
  not add your own.
- Each step is sent once. A second delivery attempt is a new step and is sent again.
- If the first thing the courier reports is a later step, only that notice is sent, not "shipped".
- The customer gets **no** push for a panel cancel or a changed courier.

### Seller: push

| `data.type` | Extra data | Title | On tap |
|---|---|---|---|
| `shipment_cancelled` | `awb` = the **old** number | Order ORD-…: courier cancelled | Order screen, E6.1 |
| `shipment_changed` | `awb` = the **new** number | Order ORD-…: courier changed | Order screen, E6.2 |
| `order_status_update` | `shipmentStatus` `rto_…`, `lost`, `damaged`, `destroyed` | … is going back / Problem with order … | Order screen |

None of these is a new order: **do not** play the new-order ringtone for them.

### Socket

| Event | To | When |
|---|---|---|
| `order_status_update` | Customer and seller | The order or the courier status changed. `shipmentStatus` is there when the courier caused it |
| `shipment_cancelled` | Seller | `{ orderId, orderMongoId, orderStatus, awb }`, together with an `order_status_update` |

- `title` and `message` are often missing. Then do not show a pop-up; just reload the order.
- **Do not depend on sockets here.** What the 30-minute check finds is sent by push only, without a
  socket event. Sockets come when an app or an admin opened tracking, or when Shiprocket
  called us.
- While the order is `ready_for_pickup`, the customer gets no socket event for courier steps.

So reload the order when the screen opens, when the app returns to the front, on
pull-to-refresh, and when one of these pushes arrives in the foreground.

## E10. Customer app: cancel and return

### Cancel

`PATCH /orders/:orderId/cancel` with `{ "reason": "…" }` (required). Show **Cancel** only while
`shipment?.awb` is empty and the order is not `picked_up`, `delivered` or cancelled.

| 400 message | Do |
|---|---|
| `This order is already with the courier. Once it arrives you can return it.` | Reload, hide Cancel |
| `The store is handing this order to the courier right now. Please check again in a minute.` | Reload after a minute |

### Return

Only for delivered orders, inside the return window. `GET /orders/:orderId/returns` gives all the
screen needs: `eligible`, `reason` (why not), `windowEndsAt`, and `items` with `returnable` and
`replacementOptions`. Then `POST /orders/:orderId/returns`:

```json
{
  "items": [{ "itemId": "…", "variantId": "", "quantity": 1 }],
  "reason": "Wrong size", "comment": "Too small", "photos": [],
  "resolution": "refund", "refundTo": "original"
}
```

| Field | Values |
|---|---|
| `resolution` | `refund` or `replacement`. For another size add `replacementVariantId` on the item |
| `refundTo` | `original` or `coins` |
| `photos` | Up to 5 URLs |

An admin approves it and arranges the pickup. Only one return can be open per order.

## E11. Dart for tracking and status texts

A starting point; it was not compiled in your app.

```dart
class CourierEvent {
  final String activity, location;
  final DateTime? at;
  CourierEvent.fromJson(Map<String, dynamic> j)
      : activity = '${j['activity'] ?? ''}',
        location = '${j['location'] ?? ''}',
        at = DateTime.tryParse('${j['at'] ?? ''}')?.toLocal();
}

/// GET /orders/:orderId/shipment/track. `awb` is null when there is no parcel.
class CourierTracking {
  final String? awb;
  final String courierName;
  final String? status;
  final DateTime? etd;
  final List<CourierEvent> events;
  final bool refreshed;

  CourierTracking._(this.awb, this.courierName, this.status, this.etd, this.events, this.refreshed);

  factory CourierTracking.fromJson(Map<String, dynamic> data) {
    final s = data['shipment'] as Map<String, dynamic>?;
    return CourierTracking._(
      s?['awb'] as String?,
      '${s?['courierName'] ?? ''}',
      s?['status'] as String?,
      DateTime.tryParse('${s?['etd'] ?? ''}')?.toLocal(),
      ((data['events'] as List?) ?? const [])
          .map((e) => CourierEvent.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList(),
      data['refreshed'] != false,
    );
  }
}
```

The seller's three cases:

```dart
enum ParcelState { notBooked, cancelled, booked }

ParcelState parcelState(Map<String, dynamic>? shipment) {
  bool filled(String key) => '${shipment?[key] ?? ''}'.isNotEmpty;
  if (filled('awb')) return ParcelState.booked; // before cancelledAwb: it may be an older parcel
  return filled('cancelledAwb') ? ParcelState.cancelled : ParcelState.notBooked;
}
```

The customer's text:

```dart
String customerCourierText(String orderStatus, String? awb, String? status, String courier) {
  if (orderStatus == 'delivered') return 'Delivered';
  if (orderStatus.startsWith('cancelled')) return 'Cancelled';
  if (awb == null || awb.isEmpty) return textForOrderStatus(orderStatus); // the one you already have
  final s = status ?? '';
  final onTheWay = 'Shipped with ${courier.isEmpty ? 'the courier' : courier}';
  if (const ['lost', 'damaged', 'destroyed'].contains(s)) return 'Problem with the parcel. Our support team is on it';
  if (const ['rto_delivered', 'rto_received'].contains(s)) return 'Returned to the store. Contact support';
  if (s.startsWith('rto_')) return 'Going back to the store. Contact support';
  return switch (s) {
    'undelivered' => 'Delivery attempt failed',
    'out_for_delivery' => 'Out for delivery today',
    'picked_up' || 'in_transit' => onTheWay,
    'out_for_pickup' => 'Packed. The courier is coming to collect it',
    'cancelled' => 'Contact support',
    _ => orderStatus == 'picked_up' ? onTheWay : 'Packed, waiting for the courier',
  };
}
```

## E12. Checklist

**Shiprocket bookings on live are real, cost money and bring a courier to the store.** Do cases
marked **R** only together with the backend team, with your own test order. Test the others with
sample JSON from this guide.

| # | App | Do | Expect |
|---|---|---|---|
| 1 | Customer | Order with PIN `45201` | 400 naming `pincode`, form opens, cart stays |
| 2 | Customer | Order from a saved address without PIN | The same |
| 3 | Seller | Book before accepting | 400 `Accept the order before booking a courier.` |
| 4 | Seller | Book with weight `10`, then with only `length` | 400 with the reason, both times |
| 5 | Seller | **R** Book with 700 g, then press Book again | `awb`, label, `ready_for_pickup`; the second answer has the **same** `awb` |
| 6 | Seller | **R** Print the Sopovi label (G1) | 6×4 inch PDF with the right name, address, cash amount and `awb` |
| 7 | Customer | **R** Cancel after booking | 400 `This order is already with the courier…` |
| 8 | Both | A Quick order | No courier button, no parcel text |
| 9 | Customer | Open tracking before booking | 200, `shipment: null`, text "Packed" or "Accepted" |
| 10 | Customer | **R** Open tracking just after booking | Number, courier, no scans, no crash |
| 11 | Customer | JSON with two events | Newest on top, Indian time (09:00Z shows as 2:30 PM) |
| 12 | Customer | `etd: null`, `location: ""`, `at: null` | Lines hidden, no "null" on screen |
| 13 | Customer | `refreshed: false` | Last status stays, small notice, no error page |
| 14 | Customer | Another customer's order id | 404, back to the list |
| 15 | Customer | Every status in E8, plus `"abc"` and `null` | Right text, no crash |
| 16 | Customer | Tap an "out for delivery" push, app closed | That order's tracking opens |
| 17 | Seller | **R** Book, then cancel in the Shiprocket panel, then open tracking (wait 2 minutes if it was just open) | Parcel gone, "Courier cancelled", Book button back |
| 18 | Seller | **R** Same, but only wait about 30 minutes | Push `shipment_cancelled`, no new-order ringtone |
| 19 | Seller | **R** Book again after 17 | A different `awb`, and its label |
| 20 | Both | **R** Cancel the order after 17 instead | Works for the seller and for the customer |
| 21 | Seller | `awb: null`, `status: null`, `cancelledAwb` filled | Same screen as in 17 |
| 22 | Seller | `awb` **and** `cancelledAwb` filled | Shown as booked |
| 23 | Seller | **R** Change the courier in the panel | Push `shipment_changed`, new number, new label |

### If the current apps are not updated

- Nothing breaks: no request changed and no field was removed.
- Customers see the new pushes, but no timeline.
- A seller app that shows Book only when `shipment` is `null` will **not** offer it after a panel
  cancel. That is why E6.1 is a must.
- A seller app that keeps an old label in memory may print the dead one after a cancel.

---

<a id="part-f"></a>

# Part F. Seller: orders, money, products

[F1. What to do, in order](#f1-what-to-do-in-order) · [F2. Shop orders: accept and reject](#f2-shop-orders-accept-and-reject) · [F3. Live orders list](#f3-live-orders-list) · [F4. Withdraw](#f4-withdraw) · [F5. Payouts: last payment and settled orders](#f5-payouts-last-payment-and-settled-orders) · [F6. Analytics](#f6-analytics) · [F7. Order search](#f7-order-search) · [F8. Stock update](#f8-stock-update) · [F9. Low stock notification](#f9-low-stock-notification) · [F10. Photo uploads](#f10-photo-uploads) · [F11. Excel upload](#f11-excel-upload) · [F12. Product weight](#f12-product-weight) · [F13. Editing store details](#f13-editing-store-details) · [F14. Dart code](#f14-dart-code) · [F15. Test checklist](#f15-test-checklist) · [F16. Commission on top of the price](#f16-commission-on-top-of-the-price)

## F1. What to do, in order

| Priority | Task | If you skip it |
|---|---|---|
| **Must** | Shop orders: accept in two steps, send a reason code on reject (F2) | Accept and reject both fail with 400 |
| **Must** | Load unfinished orders on their own, all pages (F3) | Old pending orders disappear once newer orders fill the page |
| **Must** | Withdraw: show the server's message, refresh the balance (F4) | The seller taps Withdraw and nothing seems to happen |
| **Must** | Weight field on the product form (F12) | The courier is booked at a guessed weight, 500 g at worst |
| Should | Show last payout and settled orders (F5) | The seller cannot see which orders were paid |
| Should | Analytics labels (F6) | The seller takes product sales for their earnings |
| Should | Search hint, stock errors, `/stock` route (F7, F8, F9) | Small gaps |
| Should | Photo limits and messages (F10) | Confusing upload errors |
| Should | "Pending" on the edited section only (F13) | The app says the store is under review when it is live |
| **Must** | Product form: show the customer price (F16) | The seller does not know what customers will pay |
| Optional | Excel upload screen (F11) | Only if the app has bulk upload |

## F2. Shop orders: accept and reject

Every order has `fulfilmentMode`:

| `fulfilmentMode` | Channel | Delivered by | Time to accept |
|---|---|---|---|
| `quick` | Quick | Rider | A few minutes; see `acceptanceDeadlineAt` |
| `standard` | Shop | Courier | No limit; `acceptanceDeadlineAt` is `null` |

**Do not show a countdown on a Shop order.** It is not cancelled automatically.

All status changes use one call:

```
PATCH /seller/orders/:orderId/status
```

`:orderId` can be the order's `_id`.

### Allowed moves for a Shop order

| From | The seller may set |
|---|---|
| `created` | `confirmed`, `cancelled_by_seller` |
| `confirmed` | `preparing`, `ready_for_pickup`, `cancelled_by_seller` |
| `preparing` | `ready_for_pickup`, `cancelled_by_seller` |
| `ready_for_pickup` | `cancelled_by_seller` |

Anything else is a 400. Going straight from `created` to `preparing` (which
Quick orders allow) returns:

```json
{ "success": false, "message": "A Shop order can't be moved from 'created' to 'preparing' by the store." }
```

### Accept

Send two calls, one after the other:

```json
{ "orderStatus": "confirmed" }
```

```json
{ "orderStatus": "preparing" }
```

If the first works and the second fails, the order is `confirmed`: it **is**
accepted. Do not send `confirmed` again. Send only `preparing` on retry.

### Reject

While a Shop order is `created`, a reason code is **required**. The field is
called `reason`; the free text goes in `note`.

```json
{ "orderStatus": "cancelled_by_seller", "reason": "out_of_stock" }
```

| `reason` | Show the seller |
|---|---|
| `out_of_stock` | Out of stock |
| `size_unavailable` | Size not available |
| `cannot_ship` | Can't ship to this address |
| `other` | Other reason (needs `note`) |

With `other`, `note` must have text (up to 300 characters are kept). The
customer sees it.

```json
{ "orderStatus": "cancelled_by_seller", "reason": "other", "note": "Colour is faded" }
```

| 400 message | Why |
|---|---|
| `Choose why you are rejecting this order` | `reason` missing |
| `Invalid enum value. Expected 'out_of_stock' \| …` | `reason` is not one of the four codes |
| `Tell the customer why you are rejecting this order` | `other` without `note` |
| `A courier is already booked for this order. Cancel the shipment first.` | The parcel already has an AWB |

The new-order push normally carries `fulfilmentMode`, but a replacement order's push does not. If the app does not know
`fulfilmentMode`, load the order (`GET /seller/orders/:orderId`) before showing
Accept / Reject.

## F3. Live orders list

`GET /seller/orders` returns the newest orders first, whatever their status, at
most 100 a page (20 if `limit` is not sent). If the app loads one page and
filters it on the phone, an old pending order drops out as soon as enough newer
orders arrive.

**Ask for unfinished orders separately and load every page:**

```
GET /seller/orders?orderStatus=created,confirmed,preparing,ready_for_pickup,reached_pickup,picked_up,reached_drop&limit=100&page=1
```

Repeat with `page=2`, `page=3` … until `page` reaches `data.meta.totalPages`.

For finished orders, load a page at a time as the seller scrolls:

```
GET /seller/orders?orderStatus=delivered&limit=50
GET /seller/orders?orderStatus=cancelled_by_user,cancelled_by_seller,cancelled_by_admin&limit=50
```

Response:

```json
{
  "success": true,
  "message": "Orders retrieved",
  "data": {
    "orders": [ { "_id": "…", "orderId": "ORD-102", "orderStatus": "created", "fulfilmentMode": "standard" } ],
    "meta": { "total": 2, "page": 1, "limit": 100, "totalPages": 1 }
  }
}
```

- Remove duplicates by `_id`: an order can appear on two pages when a new one
  arrives between the calls.
- After any status change, load the list again. Do not reuse a cached copy, or
  the order shows its old status for a moment.

## F4. Withdraw

```
POST /seller/withdraw
```

```json
{ "amount": 450 }
```

**201**

```json
{
  "success": true,
  "message": "Withdrawal request submitted successfully",
  "data": {
    "_id": "6b2a463c…", "sellerId": "6b2a463b…", "amount": 450,
    "status": "pending", "paymentMethod": "bank_transfer",
    "createdAt": "2026-12-22T09:43:24.710Z", "updatedAt": "2026-12-22T09:43:24.710Z"
  }
}
```

**What changed:** if two requests arrive together (double tap, two phones), only
one is accepted. The other gets a 400 and is not saved.

| 400 message | What the app does |
|---|---|
| `Insufficient balance. Available to withdraw: ₹450` | Show it, reload the balance |
| `Another withdrawal was made at the same time. Check your balance and try again.` | Show it, reload the balance. **Do not retry on your own** |
| `Withdrawal restricted. ₹200 is locked against subscription dues for …` | Show it, offer the subscription screen |
| `Invalid withdrawal amount` | Amount missing, zero or not a number |

Rules for the app:

1. Disable the button from the first tap until the answer comes.
2. Always show the server's `message` on failure.
3. Check on the phone that the amount is at least **₹1** and not above
   `wallet.netAvailable`. An amount between 0 and 1 is refused with a 500, not
   a 400.
4. On a timeout, do not send it again. Load `GET /seller/withdrawals` first to
   see whether it was saved.
5. After success, load `GET /seller/finance` again.

## F5. Payouts: last payment and settled orders

```
GET /seller/finance
```

New fields (the rest of the response is unchanged):

```json
{
  "wallet": {
    "withdrawableBalance": 450,
    "netAvailable": 450,
    "payoutDate": "2026-12-22T09:43:25.100Z",
    "lastPayout": { "amount": 450, "transactionId": "UTR123", "paidAt": "2026-12-22T09:43:25.100Z" },
    "orders": [
      { "orderId": "ORD-102", "payout": 450, "isSettled": false, "settledAt": null },
      { "orderId": "ORD-101", "payout": 450, "isSettled": true, "settledAt": "2026-12-22T09:43:25.100Z" }
    ]
  }
}
```

| Field | Meaning |
|---|---|
| `wallet.payoutDate` | When the **last** withdrawal was paid. `null` if none was. It is **not** the next payout date: payouts happen when the seller asks, there is no schedule |
| `wallet.lastPayout` | `null` if none was paid. `transactionId` is the bank reference (UTR), and can be `""` |
| `orders[].isSettled` | The money for this order has been paid out |
| `orders[].settledAt` | Date of the payment that covered it, or `null` |

**How an order becomes settled:** a withdrawal is an amount, not a list of
orders. Once the admin approves it, the money is counted against delivered
orders, oldest delivery first. An order is settled only when it is covered **in
full**. Example: orders of ₹200 and ₹300, withdrawal of ₹250 → the ₹200 order is
settled, the ₹300 one is not yet.

`isSettled` can go back to `false` if the admin undoes an approval, so do not
store it on the phone.

The same two fields are in `finance` on each order of `GET /seller/orders` and
`GET /seller/orders/:orderId`.

**Suggested screen:** under the balance, "Last payout: ₹450 on 22 Dec, UTR
UTR123". On each order row, a "Settled" or "Payment pending" chip.

`GET /seller/withdrawals` returns a list in `data`. `status` is `pending`,
`approved` or `rejected`; `transactionId`, `processedAt` and `rejectionReason`
are there once the admin has acted.

## F6. Analytics

```
GET /seller/analytics?from=2026-12-01&to=2026-12-31
```

```json
{
  "totalSales": 1000,
  "totalCustomerPaid": 1140,
  "totalOrders": 2,
  "averageOrderValue": 500,
  "itemsSold": 4,
  "salesTrendPercent": null,
  "daily": [ { "date": "2026-12-01", "sales": 0, "orders": 0, "itemsSold": 0 } ],
  "topProducts": [ { "itemId": "…", "name": "Kurti", "quantity": 4, "sales": 1000 } ]
}
```

| Field | Before | Now |
|---|---|---|
| `totalSales`, `averageOrderValue`, `daily[].sales`, `salesTrendPercent` | Included GST, delivery and platform fee | **Item value only**, the same basis as `topProducts` and `topCategories` |
| `totalCustomerPaid` | – | **New.** What customers paid in all, with tax and fees, after discounts |

- Label `totalSales` as **"Product sales"**, not "Earnings". Earnings after
  commission are in `/seller/finance`.
- Only delivered orders count, by the day the order was **placed** (Indian
  time), not the day it was delivered.
- `salesTrendPercent` is `null` when there is nothing to compare with: show "–",
  not 0%.
- The range can be up to 366 days.

## F7. Order search

```
GET /seller/orders?search=meera
```

`search` now matches the **customer's name** (on the order or on their account)
as well as the order number. Any part of the word, any case.

- Change the hint to "Search by order ID or customer name".
- Search on the server, not only in the loaded page. Wait about 400 ms after the
  last key before calling.
- It works together with `orderStatus`, `startDate`, `endDate`, `page`, `limit`.
- Phone numbers are not searched.

## F8. Stock update

```
PATCH /seller/products/stock
```

```json
[
  { "itemId": "6b2a463d…", "channel": "quick", "qty": 7 },
  { "itemId": "6b2a463d…", "variantId": "6b2a46aa…", "channel": "shop", "qty": 3 }
]
```

`qty` is the new count, not a change. `null` means "do not count" (always in
stock). Up to 500 entries.

`failed` rows now say the **channel**, so the app can mark the exact box:

```json
{
  "updated": [ { "itemId": "6b2a463d…", "variantId": null, "channel": "quick", "qty": 7, "stock": { "quick": 7, "shop": 5 } } ],
  "failed": [ { "itemId": "6b2a4662…", "variantId": null, "channel": "shop", "reason": "Item not found for this seller" } ],
  "updatedCount": 1,
  "failedCount": 1
}
```

- **The call returns 200 even when some rows failed.** Always check
  `failedCount`.
- `channel` in a failed row is `null` if the app did not send one.
- `stockQty` is the old name and no longer works: the row fails with "Nothing to
  update". Use `channel` with `qty`.

## F9. Low stock notification

The push data now carries a link. All values are strings:

```json
{ "type": "low_stock", "link": "/stock", "channel": "quick", "productId": "…", "variantId": "", "stock": "2" }
```

On tap, open the app's stock screen, on the `channel` tab, at `productId` if you
can. Handle `/stock` in the app's router.

The seller gets it once when the count reaches the limit; it is sent again only
after a restock.

The low-stock screen itself uses `GET /seller/products/low-stock`.

## F10. Photo uploads

Multipart. The field name for lists is `files`, repeated.

| Endpoint | Photos in one request | Kept in all |
|---|---|---|
| `POST /seller/media/gallery` | 10 | 10 |
| `POST /seller/banners` | 10 | 10 |
| `POST /seller/profile/cover-images`, `/seller/profile/menu-images` | 20 | 20 |
| `POST /seller/register` | All its photos together | – |

**The whole request must stay under 55 MB**, so compress photos on the phone
(1600 px, JPEG quality 80 is plenty). Above 55 MB the answer is a 413 **HTML
page, not JSON**: handle it without parsing.

Gallery response (201):

```json
{ "galleryImages": ["/uploads/sellers/gallery/a.webp"], "uploaded": ["/uploads/sellers/gallery/a.webp"], "skipped": 0 }
```

Banners return `banners`, `primaryBanner`, `uploaded` and `skipped`.

- **`skipped` above 0** means there was no room for some photos: with 2 in the
  gallery, sending 9 saves 8 and skips 1. Tell the seller.
- A URL can start with `/uploads/…`. Put the site's address in front of it
  (`https://sopovi.com`, not `…/api/v1`).

| 400 message | Why |
|---|---|
| `Too many files in one upload. Please send fewer at a time.` | More than the request limit |
| `Gallery limit reached (10). Delete one before uploading.` | The gallery is full |

A live store stays live when it changes photos (see F13). For everyday
banner changes use `/seller/banners`.

## F11. Excel upload

Skip this section if the app has no bulk upload screen.

| Step | Call |
|---|---|
| Get the sheet | `GET /seller/bulk-upload/template` (an `.xlsx` file, not JSON) |
| Send it | `POST /seller/bulk-upload`, multipart field `file` |

Always download the sheet from the server. **Do not ship a copy inside the
app**; its columns can change.

### Response

```json
{
  "success": true,
  "message": "Bulk upload completed",
  "data": {
    "success": 1,
    "failed": 1,
    "details": [ { "row": 3, "item": "B", "error": "Price (900) cannot be above the MRP of 500" } ]
  }
}
```

`data.success` is now the number of rows **really saved**. Show both numbers and
list every entry of `details`. `row` is the row in the sheet, or the text
`"N/A"` for a message about many rows, so read it as a string.

### Columns

- Always there: `Category*`, `Item Name*`, `Description`, `Base Price*`,
  `Veg/Non-Veg (optional)`, `Recommended (Yes/No)`, `Preparation Time*`,
  `Image URL`.
- `Brand`, `MRP`, `GST %`, `SKU`. Leave `GST %` blank to use the category's rate (C3).
- `Sell in Quick (Yes/No)`, `Sell in Shop (Yes/No)`, `Quick stock`, `Shop stock`.
- **10 variants**, each with `Name`, `Price`, and `MRP`, `SKU`,
  `Size`, `Colour`: `Variant 1 Name`, `Variant 1 Price` and so on.

An old sheet still works. Up to 500 items in one file.

### Uploading an item that already exists

An item is found by its exact name. Then:

- A blank cell keeps the current value.
- Variants keep their stock, photos and ids. They are matched by name, else by
  size and colour, else by SKU. Variants missing from the sheet stay.
- Excel cannot delete a variant. Edit the product for that.
- It goes back for admin approval only if something customers see changed: price,
  variants, description, photo, category, veg mark or preparation time. Changing
  only stock, brand, GST, SKU or the item's own MRP does not. (A variant's MRP
  counts as a variant change.)

Text for the screen: "Blank cells keep the current value. Changing a price or
photo sends the item for approval again."

## F12. Product weight

Couriers charge by weight, and most products on live have none yet, so the app
needs this field.

Send it on `POST /seller/products` and `PATCH /seller/products/:id`:

```json
{ "weightGrams": 350, "dimensions": { "length": 25, "breadth": 20, "height": 5 } }
```

| Field | Rule |
|---|---|
| `weightGrams` | One packed unit, 1 to 50000. `null` clears it |
| `dimensions` | Packed box in cm, 0.5 to 300 each. Send all three or none |

Without a weight, the backend takes it from `packSize` ("500 g"), else uses
500 g. It multiplies by the quantity itself.

Label: "Packed weight (grams)". Hint: "Couriers charge by weight."

The seller can correct the weight for one parcel while booking:
`POST /seller/orders/:orderId/shipment` with the same two fields, for the
**whole parcel**. If the store's or customer's address or PIN code is missing,
booking returns a 400 that names what is missing. Show that message.

## F13. Editing store details

Saving does not take a store off the site: a live store **stays live** (`status` stays `approved`). Name, contact
and photo changes show at once. A changed document (bank, PAN, Aadhaar, GST,
FSSAI) is saved and waits for the admin's check on its own.

`PATCH /seller/profile` and `GET /seller/current` return the state of that check:

```json
{ "status": "approved", "profileUpdateApprovalStatus": { "bank": "pending", "compliance": "approved" } }
```

| Key | Covers | Values |
|---|---|---|
| `bank` | Bank account and UPI | `pending`, `approved`, `rejected` |
| `compliance` | PAN, Aadhaar, GST, FSSAI together | same |

- A key is missing when the store has no such document.
- Show a "Pending" badge on that section only. **Do not** show a "store under
  review" screen while `status` is `approved`.
- Do not set `status` to `pending` in the app after a save. Use the response.
- After saving, say: "Saved. Your store stays live while the admin checks it."
- When a document is rejected, the reason is in the notification inbox and in
  `GET /seller/kyc` (`toFix`).
- A store that was never approved, or was rejected, still goes to `pending` on
  save, as before.

## F14. Dart code

Examples use `dio`. `dio` is assumed to have the base URL and token set.

```dart
/// The server's own words, or a fallback. Safe for HTML and network errors.
String apiMessage(Object e, [String fallback = 'Something went wrong. Please try again.']) {
  if (e is DioException) {
    if (e.response?.statusCode == 413) return 'Photos are too large. Send fewer or smaller ones.';
    final data = e.response?.data;
    if (data is Map && data['message'] is String) return data['message'] as String;
    if (e.response == null) return 'No internet connection. Please try again.';
  }
  return fallback;
}

const unfinishedStatuses =
    'created,confirmed,preparing,ready_for_pickup,reached_pickup,picked_up,reached_drop';

class SellerApi {
  SellerApi(this.dio);
  final Dio dio;

  /// Every unfinished order, all pages, without duplicates.
  Future<List<Map<String, dynamic>>> unfinishedOrders() async {
    final byId = <String, Map<String, dynamic>>{};
    var page = 1;
    var totalPages = 1;
    do {
      final res = await dio.get('/seller/orders', queryParameters: {
        'orderStatus': unfinishedStatuses,
        'limit': 100,
        'page': page,
      });
      final data = res.data['data'] as Map<String, dynamic>;
      for (final o in (data['orders'] as List).cast<Map<String, dynamic>>()) {
        byId[o['_id'] as String] = o;
      }
      totalPages = (data['meta']?['totalPages'] as num?)?.toInt() ?? 1;
      page++;
    } while (page <= totalPages);
    return byId.values.toList();
  }

  Future<void> _setStatus(String id, Map<String, dynamic> body) =>
      dio.patch('/seller/orders/$id/status', data: body);

  /// Shop orders are confirmed first; a retry continues from where it stopped.
  Future<void> acceptOrder(Map<String, dynamic> order) async {
    final id = order['_id'] as String;
    if (order['fulfilmentMode'] == 'standard' && order['orderStatus'] == 'created') {
      await _setStatus(id, {'orderStatus': 'confirmed'});
      order['orderStatus'] = 'confirmed';
    }
    await _setStatus(id, {'orderStatus': 'preparing'});
  }

  /// [reason]: out_of_stock, size_unavailable, cannot_ship or other (needs [note]).
  Future<void> rejectOrder(String id, {required String reason, String note = ''}) =>
      _setStatus(id, {
        'orderStatus': 'cancelled_by_seller',
        'reason': reason,
        if (note.trim().isNotEmpty) 'note': note.trim(),
      });

  Future<void> withdraw(num amount) =>
      dio.post('/seller/withdraw', data: {'amount': amount});

  Future<Map<String, dynamic>> updateStock(List<Map<String, dynamic>> rows) async {
    final res = await dio.patch('/seller/products/stock', data: rows);
    return res.data['data'] as Map<String, dynamic>; // check failedCount
  }

  Future<Map<String, dynamic>> uploadGallery(List<String> paths) async {
    final form = FormData();
    for (final p in paths.take(10)) {
      form.files.add(MapEntry('files', await MultipartFile.fromFile(p)));
    }
    final res = await dio.post('/seller/media/gallery', data: form);
    return res.data['data'] as Map<String, dynamic>; // check skipped
  }
}
```

Withdraw button:

```dart
Future<void> onWithdraw(num amount) async {
  if (_sending || amount < 1 || amount > netAvailable) return;
  setState(() => _sending = true);
  try {
    await api.withdraw(amount);
    showSnack('Withdrawal request sent');
  } catch (e) {
    showSnack(apiMessage(e)); // never retry automatically
  } finally {
    await reloadFinance(); // both on success and on failure
    if (mounted) setState(() => _sending = false);
  }
}
```

Reading the new payout fields:

```dart
class LastPayout {
  LastPayout({required this.amount, required this.utr, this.paidAt});
  final num amount;
  final String utr;
  final DateTime? paidAt;

  static LastPayout? fromWallet(Map<String, dynamic> wallet) {
    final p = wallet['lastPayout'];
    if (p is! Map) return null;
    return LastPayout(
      amount: (p['amount'] as num?) ?? 0,
      utr: (p['transactionId'] as String?) ?? '',
      paidAt: DateTime.tryParse('${p['paidAt']}')?.toLocal(),
    );
  }
}
```

## F15. Test checklist

Live has real orders and money. Use a test store, and tell the admin before you
send a withdrawal from it.

**Orders**
- [ ] A Shop order is accepted and ends as `preparing`.
- [ ] Network off between the two accept calls, then retry: it still works.
- [ ] A Shop order has no countdown.
- [ ] Reject asks for a reason; "Other" does not go without text.
- [ ] With more than 100 orders, an old pending order is still in the list.
- [ ] Search by part of a customer's name finds the order.

**Money**
- [ ] Double tap on Withdraw sends one request.
- [ ] Withdraw everything on phone A, then on phone B without refreshing: B shows
      "Insufficient balance…" and its balance updates.
- [ ] A store with no payout shows no "Last payout" line and does not crash.
- [ ] After the admin approves, last payout and "Settled" show.
- [ ] Product sales in analytics equals the sum of `daily[].sales`.

**Store details**
- [ ] Change the bank account of a live store: the store is still open, only the bank
      section shows "Pending".

**Stock and photos**
- [ ] One good and one bad stock row: the bad one is marked in the right channel.
- [ ] 10 gallery photos go in one request.
- [ ] 9 photos with 2 already there: the app says 1 was not added.
- [ ] A request over 55 MB shows a clear message and does not crash.
- [ ] Registration with every document photo in one request works.

**Products**
- [ ] Weight is saved and shows again on edit.
- [ ] Excel: a sheet with one wrong row shows "1 saved, 1 failed" and the reason.

## F16. Commission on top of the price

Commission is **added to** the seller's price. It is not taken out of it.

| Seller types | Commission 10% | Customer sees | Seller receives |
|---|---|---|---|
| ₹500 | ₹50 | ₹550 | **₹500** |

**Product form.** Label the price "Your price (you receive this)" and ask the server for the
rest when the category or price changes:

```
GET /seller/commission-preview?categoryId=<id>&price=500&mrp=600
→ { "type": "percentage", "value": 10, "sellerPrice": 500, "commission": 50, "customerPrice": 550, "youReceive": 500 }
```

`type` is `amount` when the owner set a fixed sum per item. Do this for every variant too.
`/seller/products` and the seller's menu keep returning the **seller's** price: do not add
commission to it before saving.

**MRP.** Saving fails with 400 when the customer price would be above the MRP. Show the
server's `message`: it gives the highest price the seller can set.

**Orders.** Item `price` is what the customer paid (₹550). In the order's `finance`:
`itemTotal` 550 − `commission` 50 = `netPayout` 500. `returned` is the value of refunded items,
already taken out of `netPayout`. For orders without `sellerSubtotal` (placed earlier) the
commission came out of the seller's price.

---

<a id="part-g"></a>

# Part G. Seller: Sopovi label and tax invoice

[G1. The Sopovi parcel label (Shop orders) **[NEW]**](#g1-the-sopovi-parcel-label-shop-orders-new) · [G2. The tax invoice: what the seller sees](#g2-the-tax-invoice-what-the-seller-sees) · [G3. Where the button goes](#g3-where-the-button-goes) · [G4. Endpoints](#g4-endpoints) · [G5. Printing and sharing the invoice](#g5-printing-and-sharing-the-invoice) · [G6. Checklist (seller app)](#g6-checklist-seller-app) · [G7. Testing](#g7-testing)

## G1. The Sopovi parcel label (Shop orders) **[NEW]**

The seller sticks this label on the parcel: Sopovi logo, courier barcode and QR, cash to collect, both
addresses, order number, weight and quantity. The barcode and QR hold the courier's own AWB number.

```
GET /seller/orders/:orderId/shipment/label/pdf              open or print
GET /seller/orders/:orderId/shipment/label/pdf?download=1   as a file: label-ORD-….pdf
```

- The answer is `application/pdf`, one page, **6 × 4 inch**, for label printers. It is made by Sopovi at once;
  there is no waiting for the courier, also after "courier changed".
- It needs the seller's token: **download the bytes**, do not open the address in a browser.
- It never books anything and costs nothing. Load it fresh each time; do not keep it on the phone, because the
  number changes when the courier changes.
- The label shows the customer's name, address and phone. Keep it out of logs.

Show **Print label** when `shipment?.awb` is filled.

| Status | `data.code` | Message | Do |
|---|---|---|---|
| 400 | `NOT_BOOKED` | `Book the courier first; the label is made after that.` | Reload the order, show **Book courier** |
| 400 | `LABEL_TEXT_UNSUPPORTED` | `This address has letters the Sopovi label cannot print. Please use the courier label.` | Open the courier's own label (below) |
| 404 | - | `Order not found` | Go back to the list |

**The courier's own label** is still there: `POST /seller/orders/:orderId/shipment/label` answers
`{ awb, labelUrl }`; with `{ "refresh": true }` you get a new link. Use it only as a second choice, for
example "Courier label" in the menu, and for `LABEL_TEXT_UNSUPPORTED` (an address in Hindi letters). Its errors:

| Status | Message | Do |
|---|---|---|
| 400 | `No courier shipment generated for this order yet` | Hide the button |
| 400 | `This shipment was cancelled. Book the courier again.` | Reload the order, show **Book courier** |
| 400 | `The label is not ready yet. Please try again in a minute.` | Let the seller try again |
| 502 | `The courier service is not answering. Please try again.` | Let the seller try again |

**Put only one label on a parcel**, never both.

```dart
Future<Uint8List> labelPdf(Dio dio, String orderId) async {
  try {
    final res = await dio.get<List<int>>(
      '/seller/orders/$orderId/shipment/label/pdf',
      options: Options(responseType: ResponseType.bytes, receiveTimeout: const Duration(seconds: 30)),
    );
    return Uint8List.fromList(res.data!);
  } on DioException catch (e) {
    // With ResponseType.bytes the JSON of an error also comes as bytes.
    final raw = e.response?.data;
    if (raw is List<int>) {
      try {
        e.response!.data = jsonDecode(utf8.decode(raw));
      } catch (_) {/* not JSON: ApiError uses its own text */}
    }
    throw ApiError.from(e);
  }
}

Future<void> printLabel(Dio dio, String orderId) async {
  try {
    final bytes = await labelPdf(dio, orderId);
    await Printing.layoutPdf(
      name: 'Label',
      format: const PdfPageFormat(6 * PdfPageFormat.inch, 4 * PdfPageFormat.inch), // package:pdf
      onLayout: (_) async => bytes,
    );
  } on ApiError catch (e) {
    if (e.data?['code'] == 'LABEL_TEXT_UNSUPPORTED') return openCourierLabel(orderId);
    showMessage(e.message);
  }
}
```

**Not tried yet with a real courier pickup.** The barcode and QR were read back correctly by a scanner program,
but the courier's internal routing code is not on the label. For the first parcels, ask the pickup person if
the label is accepted.

**Label on the invoice.** For a booked Shop order the invoice PDF (G4) has this same label on its top half, so
one A4 page is enough for sellers without a label printer.

## G2. The tax invoice: what the seller sees

The printed page is A4. The **label** is on the top half: for a Shop order with a courier it is the Sopovi label
of G1, otherwise the one in this table. Below a
"Fold here" line is the **tax invoice**. It looks like a marketplace label
and invoice:

| Top half: shipping label | Bottom half: tax invoice |
| --- | --- |
| Customer name and address (no phone number) | Bill to / Ship to, place of supply |
| "If undelivered, return to": the store's name, address and pin code | Sold by: store name and GSTIN |
| Black bar: **COD: Collect Rs.X**, or **PREPAID: Do not collect cash** | Order no., invoice no., order date, invoice date |
| Carrier ("Sopovi Delivery") and the rider's name | One row per item: HSN, qty, gross, discount, taxable value, GST, total |
| Destination code (customer pin code), return code (store pin code) | Delivery and packaging charges, with their GST |
| QR code and barcode | Totals, platform fee, order total, amount to collect |
| Product details: SKU, size, qty, colour, order no. | "Not payable on reverse charge basis" footer |

### Rules the backend applies, so the app does not have to

- **Invoice number:** `INV<financial year>-<5 digits>`, for example
  `INV2627-00001`.
  - It counts separately for each store in each financial year (April to
    March).
  - It is given **once** and never changes. Tapping Generate again or
    reprinting gives the same number.
- **GST split:**
  - Store and customer in the same state → **CGST + SGST**, half each.
  - Different states → **IGST**.
- **Amounts:** these are what the customer was actually charged. A coupon
  discount is spread over the items. Each item's GST rate is the one at the
  time of the order, so items can have different rates (part C).
- **HSN codes:**
  - Taken from the product if the seller saved one before.
  - The seller can add or change them until the order is delivered (see G4.3).
  - A code entered once is remembered on the product for the next orders.
- **Customer phone:** not on the Quick label (the rider sees it in their own app). It **is** on the Shop
  label of G1, because the courier needs it.

## G3. Where the button goes

Show **Generate invoice** on the order detail screen when `orderStatus` is
one of:

```
confirmed, preparing, ready_for_pickup, reached_pickup, picked_up, reached_drop, delivered
```

- Make it **prominent** on `ready_for_pickup` and `reached_pickup`, when the
  rider is at the store. That is when the seller prints it and puts it on the
  parcel.
- Do **not** show it on `pending_payment` or `created` (the seller has not
  accepted yet), or on any `cancelled_*` status.
- Once the invoice exists, change the button to **View / print invoice**.
  - You can tell from the order: `GET /seller/orders/:orderId` now includes
    `invoice.number` once it is generated.
  - You can also call `GET /seller/orders/:orderId/invoice` (G4.2): it
    returns 404 with `INVOICE_NOT_GENERATED` until then.
- On `delivered` the invoice can still be viewed and reprinted, but HSN codes
  and the note can no longer be changed.

Suggested flow:

```
Order detail (ready_for_pickup)
  └─ [Generate invoice]  → POST /seller/orders/:id/invoice
        ├─ 201/200 → show preview screen (G5)
        │     ├─ [Print]     → download PDF → system print dialog
        │     ├─ [Share]     → download PDF → share sheet (WhatsApp, printer app…)
        │     └─ [Edit HSN]  → POST again with { hsn, note } → refresh preview
        └─ 400 → show `message` (see G4.4)
```

## G4. Endpoints

`:orderId` accepts either the Mongo `_id` or the readable order number
(`order_id`, for example `ORD-643999278536`), the same as
`GET /seller/orders/:orderId`.

### G4.1. Generate (or update) the invoice

`POST /seller/orders/:orderId/invoice`

Body: optional. Send `{}`, or nothing, the first time.

```json
{
  "hsn": { "6b19251aecb0caf7eaf26c47:v1": "6211", "6b19251aecb0caf7eaf26c48": "6214" },
  "note": "Fragile, handle with care"
}
```

| Field | Type | Rules |
| --- | --- | --- |
| `hsn` | object | Keys are line `key`s from the invoice (`lines[].key`). A value is 4 to 8 digits; an empty string removes it. Unknown keys give 400. |
| `note` | string | At most 300 characters. Printed under the totals. An empty string clears it. |

Response:

- **201** "Invoice generated": the first time, when the number is given.
- **200** "Invoice updated": every time after that.

Both return the full invoice (G4.2):

```json
{ "success": true, "message": "Invoice generated", "data": { "invoice": { "...": "see G4.2" } } }
```

Two taps at the same moment still give **one** number; the backend handles
it. It is still good practice to disable the button while the call runs.

### G4.2. Read the invoice (JSON)

`GET /seller/orders/:orderId/invoice`

Use this for an in-app preview, or to draw the invoice yourself. Until it is
generated: **404** with `data.code = "INVOICE_NOT_GENERATED"`.

Full example (inter-state, COD):

```json
{
  "success": true,
  "message": "Invoice retrieved",
  "data": {
    "invoice": {
      "invoiceNumber": "INV2627-00001",
      "invoiceDate": "2026-12-09T09:53:10.000Z",
      "financialYear": "2627",
      "copy": "Original For Recipient",
      "orderNumber": "ORD-643999278536",
      "orderId": "6b19251aecb0caf7eaf26c4a",
      "orderDate": "2026-12-08T10:00:00.000Z",
      "orderStatus": "ready_for_pickup",
      "fulfilmentMode": "quick",
      "note": "",
      "editable": true,
      "label": {
        "paymentMode": "COD",
        "headline": "COD: Collect Rs.917.40",
        "codAmount": 917.4,
        "carrier": "Sopovi Delivery",
        "trackingNumber": "ORD-643999278536",
        "barcodeValue": "ORD-643999278536",
        "qrValue": "SOPOVI:ORD-643999278536",
        "deliveryPartner": { "name": "Ramesh Kumar", "phone": "9000000000" },
        "destinationCode": "792123",
        "returnCode": "395006",
        "customer": {
          "name": "Punam Hajong",
          "addressLines": ["29, Madhupur 2", "Near post office"],
          "city": "Diyun", "state": "Arunachal Pradesh", "pincode": "792123"
        },
        "returnTo": {
          "name": "Shiv Shakti Creation",
          "address": "J 3/4 ground floor, Ambika Nagar, Surat, Gujarat",
          "pincode": "395006"
        },
        "products": [
          { "sku": "zarna_black", "name": "Zarna Kurti", "size": "S", "color": "Peach", "quantity": 1 }
        ]
      },
      "seller": {
        "name": "Shiv Shakti Creation", "gstin": "24FDGPS3370P1ZW", "pan": "",
        "address": "J 3/4 ground floor, Ambika Nagar, Surat, Gujarat",
        "state": "Gujarat", "pincode": "395006", "phone": "9111111131"
      },
      "billTo": { "name": "Punam Hajong", "address": "29, Madhupur 2, Near post office, Diyun, Arunachal Pradesh, 792123", "state": "Arunachal Pradesh" },
      "shipTo": { "name": "Punam Hajong", "address": "29, Madhupur 2, Near post office, Diyun, Arunachal Pradesh, 792123", "state": "Arunachal Pradesh" },
      "placeOfSupply": "Arunachal Pradesh",
      "supplyType": "inter_state",
      "lines": [
        {
          "key": "6b19251aecb0caf7eaf26c47:v1",
          "description": "Zarna Kurti - S / Peach",
          "name": "Zarna Kurti", "sku": "zarna_black", "size": "S", "color": "Peach",
          "hsn": "6211", "quantity": 1, "unitPrice": 480,
          "gross": 480, "discount": 48, "taxable": 432, "gstRate": 5,
          "cgstRate": 0, "cgst": 0, "sgstRate": 0, "sgst": 0, "igstRate": 5, "igst": 21.6,
          "tax": 21.6, "total": 453.6
        }
      ],
      "charges": [
        {
          "key": "delivery", "description": "Delivery charges", "hsn": "996812", "quantity": null,
          "gross": 30, "discount": 0, "taxable": 30, "gstRate": 18,
          "cgstRate": 0, "cgst": 0, "sgstRate": 0, "sgst": 0, "igstRate": 18, "igst": 5.4,
          "tax": 5.4, "total": 35.4
        }
      ],
      "totals": { "gross": 510, "discount": 48, "taxable": 462, "cgst": 0, "sgst": 0, "igst": 27, "tax": 27, "total": 489 },
      "summary": { "invoiceTotal": 489, "platformFee": 5, "coinsDiscount": 0, "orderTotal": 917.4, "amountToCollect": 917.4 },
      "reverseCharge": false,
      "footer": "Tax is not payable on reverse charge basis. This is a computer generated invoice and does not require signature."
    }
  }
}
```

Field notes:

- **`parcel`:** what the Shop label prints (`awb`, `deliveredBy`, `cod`, `amount`, `from`, `to`, …); `null`
  while no courier is booked. For Shop orders use this instead of `label`.
- **`editable`:** `false` once the order is delivered. Hide "Edit HSN" then.
- **`lines[].key`:** use it as the key in `hsn` when updating.
- **`lines[].hsn` empty:** show a hint, "Add HSN code" (it is optional, but
  needed for a GST-compliant invoice).
- **`supplyType`:** `intra_state` means CGST + SGST are filled and IGST is 0.
  `inter_state` means the reverse.
- **`label.codAmount`:** the cash the rider collects; `0` for prepaid. Show it
  big on the preview.
- **`label.deliveryPartner`:** `null` until a rider is assigned. Print after
  assignment if you want the rider's name on the label.
- **`seller.gstin` empty:** the store has no GSTIN on file. The PDF prints
  "GSTIN - not registered". Point the seller to Profile → Documents to add it.
- **`summary.orderTotal`:** what the customer pays in total, including the
  platform fee. `invoiceTotal` is the seller's goods and charges only.
- **Amounts:** rupees, numbers with at most 2 decimals. Format them in the app
  with `NumberFormat.currency(locale: 'en_IN', symbol: '₹')`.

### G4.3. Download the PDF

`GET /seller/orders/:orderId/invoice/pdf`

- **Response:** `application/pdf` (binary), A4, one page for normal orders.
- **`?download=1`:** sends `Content-Disposition: attachment` with a file name
  like `invoice-INV2627-00001-ORD-643999278536.pdf`. Without it the PDF is
  `inline`.
- **No invoice yet:** 404 (JSON body, `INVOICE_NOT_GENERATED`). Call
  POST first.
- **Login:** the URL needs the seller token, so **do not** open it with
  `url_launcher` in a browser. Download the bytes with your HTTP client and
  hand them to the printing or share plugin (G5).

### G4.4. Errors

| HTTP | `data.code` | When | What to show |
| --- | --- | --- | --- |
| 400 | `ORDER_NOT_ACCEPTED` | Order not accepted yet (`created` / `pending_payment`) | `message` ("Accept the order first…") |
| 400 | `ORDER_CANCELLED` | Order is cancelled | `message`; hide the button |
| 400 | `INVOICE_LOCKED` | Changing HSN or the note after delivery | `message`; viewing and printing still work |
| 400 | none | Bad HSN code, unknown line key, note too long | `message` next to the field |
| 404 | `INVOICE_NOT_GENERATED` | GET before POST | Show "Generate invoice" |
| 404 | none | Order not found | `message` |
| 403 | none | Not this store's order | `message` |
| 401 | none | Token expired | The usual refresh / sign-in flow |

The error body is the usual envelope:
`{ "success": false, "message": "...", "data": { "code": "..." } }`.

## G5. Printing and sharing the invoice

Suggested packages:

- [`printing`](https://pub.dev/packages/printing): preview, the system print
  dialog (Android print service, AirPrint) and sharing.
- Or [`share_plus`](https://pub.dev/packages/share_plus) to share the PDF file
  to WhatsApp or a printer app.
- Or [`open_filex`](https://pub.dev/packages/open_filex) to open it in a PDF
  viewer.

```dart
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:printing/printing.dart';

class InvoiceApi {
  InvoiceApi(this.dio); // dio already has baseUrl, Authorization and x-device-id
  final Dio dio;

  /// Creates the invoice the first time; later calls return the same number.
  Future<Map<String, dynamic>> generate(String orderId, {Map<String, String>? hsn, String? note}) async {
    final body = <String, dynamic>{};
    if (hsn != null) body['hsn'] = hsn;
    if (note != null) body['note'] = note;
    final res = await dio.post('/seller/orders/$orderId/invoice', data: body);
    return res.data['data']['invoice'] as Map<String, dynamic>;
  }

  Future<Map<String, dynamic>?> get(String orderId) async {
    try {
      final res = await dio.get('/seller/orders/$orderId/invoice');
      return res.data['data']['invoice'] as Map<String, dynamic>;
    } on DioException catch (e) {
      if (e.response?.statusCode == 404 &&
          e.response?.data?['data']?['code'] == 'INVOICE_NOT_GENERATED') {
        return null; // show "Generate invoice"
      }
      rethrow;
    }
  }

  Future<Uint8List> pdf(String orderId) async {
    final res = await dio.get<List<int>>(
      '/seller/orders/$orderId/invoice/pdf',
      options: Options(responseType: ResponseType.bytes),
    );
    return Uint8List.fromList(res.data!);
  }
}

// On the "Generate invoice" tap:
Future<void> onGenerateInvoice(InvoiceApi api, String orderId) async {
  final invoice = await api.generate(orderId);          // 201 first time, 200 after
  final bytes = await api.pdf(orderId);
  await Printing.layoutPdf(
    name: 'Invoice ${invoice['invoiceNumber']}',
    onLayout: (_) async => bytes,                       // opens the system print dialog
  );
}

// Share instead of print:
// await Printing.sharePdf(bytes: bytes, filename: 'invoice-${invoice['invoiceNumber']}.pdf');
```

Notes:

- **Preview screen:** show `PdfPreview(build: (_) async => bytes)` from
  `printing`. It has print and share buttons built in. Or draw a native
  summary from the JSON:
  - COD amount;
  - customer name and pin code;
  - item rows;
  - total.
- **Label printers:** the invoice PDF is A4. For Shop orders print the 6×4 inch label of G1. For Quick orders
  let the printer app scale it, or draw your own label from `data.invoice.label`.
  That object has everything the label needs, including `barcodeValue` (Code
  128) and `qrValue`.
- **Caching:** don't cache the PDF for long. The rider's name or HSN codes can
  change before delivery. Download it again each time you print. It is small
  (about 10 to 30 KB).

### Edit HSN screen

1. Load the invoice with GET (or use the POST result).
2. List `lines` with a text field for each: 4 to 8 digits, prefilled with
   `hsn`.
3. On save, send only the changed ones:
   `POST /seller/orders/:id/invoice` with `{ "hsn": { "<key>": "<code>" } }`.
4. Refresh the preview with the returned invoice.
5. Disable the screen when `editable` is `false`.

## G6. Checklist (seller app)

- [ ] **Generate invoice** button on order detail for the statuses in
      G3; prominent at `ready_for_pickup` / `reached_pickup`.
- [ ] The button becomes **View / print invoice** once `invoice.number` is
      on the order.
- [ ] Tap → `POST …/invoice` → download `…/invoice/pdf` with the token →
      print dialog or share sheet.
- [ ] The button is disabled while the call runs (no double taps).
- [ ] Preview shows the COD amount clearly (`label.codAmount`), or
      "Prepaid".
- [ ] Edit HSN codes and note; hidden when `editable` is `false`.
- [ ] Errors from G4.4 shown with the server `message`; no hardcoded
      texts that contradict it.
- [ ] Missing GSTIN hint (`seller.gstin` empty) → link to Profile →
      Documents.
- [ ] PDF is never opened through a browser URL (it needs the token).

## G7. Testing

Use a test store. An invoice number is given once and never taken back.

| # | Do | Expect |
| --- | --- | --- |
| 1 | Open an order still waiting for acceptance, tap Generate | 400 `ORDER_NOT_ACCEPTED`; better, the button is not shown |
| 2 | Accept the order, mark it ready, tap Generate | 201, number `INV2627-000NN`, PDF opens in the print dialog |
| 3 | Tap Generate again | 200, **same** number |
| 4 | Generate for a second order | Number + 1 |
| 5 | Add an HSN code for one item, save | Code shows on the preview and the PDF; on the next order of that product it is prefilled |
| 6 | Enter `12ab` as HSN | 400, field error |
| 7 | Customer in the same state as the store | CGST + SGST rows, IGST 0 |
| 8 | Customer in another state | IGST rows only |
| 9 | COD order | Black bar "COD: Collect Rs.X" equal to the amount the rider collects |
| 10 | Prepaid order | "PREPAID: Do not collect cash", `codAmount` 0 |
| 11 | After the order is delivered, try to change HSN | 400 `INVOICE_LOCKED`; View / print still works |
| 12 | Cancelled order | No button; the API gives 400 `ORDER_CANCELLED` |

---

<a id="part-h"></a>

# Part H. Account status and documents (seller and delivery)

[H1. The account status](#h1-the-account-status) · [H2. Login: what each app now receives](#h2-login-what-each-app-now-receives) · [H3. Read your own status and documents](#h3-read-your-own-status-and-documents) · [H4. Re-upload a rejected document](#h4-re-upload-a-rejected-document) · [H5. Push and inbox notifications](#h5-push-and-inbox-notifications) · [H6. Suspended or rejected while logged in](#h6-suspended-or-rejected-while-logged-in) · [H7. Checklist](#h7-checklist) · [H8. Seller's Aadhaar: fields](#h8-sellers-aadhaar-fields) · [H9. Aadhaar on the onboarding screen (document step)](#h9-aadhaar-on-the-onboarding-screen-document-step) · [H10. Aadhaar in the profile](#h10-aadhaar-in-the-profile) · [H11. Aadhaar: status and re-upload](#h11-aadhaar-status-and-re-upload) · [H12. Seller registration: the other fields](#h12-seller-registration-the-other-fields) · [H13. Rider registration](#h13-rider-registration)

## H1. The account status

Stores and riders have one **account status**, and **each document is checked on its
own**. An admin can reject only the PAN photo, for example, and ask for that
one again.

One person checks documents and a second person
activates. For the app this only means the account may stay in
`pending` / `under_review` a little longer. Nothing else changes.

| `accountStatus` | Label to show | Can log in? | What the app shows |
| --- | --- | --- | --- |
| `draft` | Draft | Seller: no / Rider: no | "Your application is being prepared" (created by an admin, not yet submitted) |
| `pending` | Pending review | Seller: no\* / Rider: no | "Waiting for verification" |
| `under_review` | Under review | Seller: no\* / Rider: no | "We are checking your documents" |
| `on_hold` | On hold | **Seller: yes** / Rider: no | Reason from `statusReason`; seller can fix details |
| `need_reupload` | Needs re-upload | **Yes (both)** | Documents screen with the rejected ones highlighted |
| `active` | Active | Yes | Normal app |
| `suspended` | Suspended | No | Reason + "Contact support" |
| `rejected` | Rejected | No | Reason + "Contact support" |

\* A seller that was approved before (or already has orders) and is moved
back to `pending` for a profile change can still log in, as before.

The old `status` field is still sent and kept in step (`approved`,
`pending`, `rejected`; riders also `deactivated`). **Switch the app to
`accountStatus`**; keep reading `status` only as a fallback for old builds.

## H2. Login: what each app now receives

**Seller app** — `POST /auth/seller/verify-otp`

- `active`, `need_reupload`, `on_hold` → tokens as usual. Read
  `user.accountStatus` and `user.statusReason` from the login response
  (also in `GET /auth/me`).
- `suspended`, `rejected`, new `pending` → **401** with a readable
  `message`, for example
  `Your store has been suspended: Repeated late deliveries. Please contact support.`
  Show `message` as is; do not retry.

**Delivery app** — `POST /auth/delivery/verify-otp`

- `active` and `need_reupload` → tokens as usual; the rider object carries
  `accountStatus`.
- Anything else → **200 without tokens**:

```json
{
  "pendingApproval": true,
  "isRejected": false,
  "accountStatus": "on_hold",
  "statusReason": "Licence photo is cut off",
  "rejectionReason": "Licence photo is cut off",
  "message": "Your account is pending admin verification. You will be notified once approved."
}
```

`isRejected: true` for `rejected` and `suspended`. Route to a "waiting" or
"not approved" screen using `accountStatus`, and show `statusReason` when
present.

## H3. Read your own status and documents

| App | Method | Path | Auth |
| --- | --- | --- | --- |
| Seller | GET | `/seller/kyc` | SELLER token |
| Delivery | GET | `/delivery/kyc` | DELIVERY_PARTNER token |

Response `data`:

```json
{
  "accountStatus": "need_reupload",
  "statusLabel": "Needs re-upload",
  "statusReason": "Please upload a clear PAN photo",
  "documents": [
    { "key": "pan", "label": "PAN card", "required": true, "present": true,
      "status": "rejected", "reason": "PAN photo is blurred",
      "submittedAt": "2026-12-08T10:01:00.000Z", "reviewedAt": "2026-12-08T10:20:00.000Z" },
    { "key": "bank", "label": "Bank details", "required": true, "present": true,
      "status": "verified", "reason": null, "submittedAt": null, "reviewedAt": "2026-12-08T10:21:00.000Z" }
  ],
  "toFix": [ { "key": "pan", "label": "PAN card", "status": "rejected", "reason": "PAN photo is blurred", "required": true, "present": true } ]
}
```

Document `status`: `missing` (not uploaded), `pending` (uploaded, not
checked), `verified`, `rejected` (`reason` says why). `toFix` lists the
rejected ones and the required ones still missing: show these first.

Document keys:

| App | `key` | Label | Required | Fields that make it up |
| --- | --- | --- | --- | --- |
| Seller | `aadhaar` | Aadhaar card | Always | `aadhaarNumber`, `nameOnAadhaar`, `aadhaarFrontImage`, `aadhaarBackImage` |
| Seller | `pan` | PAN card | Always | `panNumber`, `nameOnPan`, `panImage` |
| Seller | `gst` | GST certificate | When `gstRegistered` is true | `gstNumber`, `gstLegalName`, `gstAddress`, `gstImage` |
| Seller | `fssai` | FSSAI licence | When a number or image is given | `fssaiNumber`, `fssaiExpiry`, `fssaiImage` |
| Seller | `bank` | Bank details | Always | `accountNumber`, `ifscCode`, `accountHolderName`, `upiId`, `upiQrImage` |
| Rider | `aadhaar` | Aadhaar card | Always | `aadharNumber`, `aadharPhoto` |
| Rider | `pan` | PAN card | When given | `panNumber`, `panPhoto` |
| Rider | `licence` | Driving licence | Always | `drivingLicenseNumber`, `drivingLicensePhoto` |
| Rider | `rc` | Vehicle RC | When given | `rcNumber`, `rcPhoto` |
| Rider | `selfie` | Selfie | When given | `selfiePhoto` |
| Rider | `bank` | Bank details | Always | bank account / UPI |

## H4. Re-upload a rejected document

Changing a document's fields resets that document to `pending`. When **every**
rejected document has been replaced, the server moves the account from
`need_reupload` back to `pending` by itself. There is no separate "submit"
call.

**Seller app**

1. Upload the new image: `POST /seller/upload-attachment` (multipart, field
   `file`) → returns the file URL.
2. Save it: `PATCH /seller/profile` (JSON) with the changed fields, e.g.
   `{ "panImage": "<url>", "panNumber": "ABCDE1234F", "nameOnPan": "Ravi Kumar" }`.
   Bank: `accountNumber`, `ifscCode`, `accountHolderName`, `upiId`,
   `upiQrImage`.
3. Call `GET /seller/kyc` again and refresh the screen.

**Delivery app**

1. `PATCH /delivery/profile` (multipart) with the new file in its field
   (`aadharPhoto`, `panPhoto`, `drivingLicensePhoto`, `rcPhoto`,
   `selfiePhoto`, `profilePhoto`) and changed numbers (`aadharNumber`,
   `panNumber`, `drivingLicenseNumber`, `rcNumber`).
2. Bank: `PATCH /delivery/profile/bank-details` (multipart allowed for
   `upiQrCode`).
3. Call `GET /delivery/kyc` again.

Files: JPEG/PNG, max 20 MB each for riders. Compress camera photos to about
1600 px on the long side before upload.

## H5. Push and inbox notifications

When an admin changes the status the server sends a push **and** an inbox
item. Push `data`:

```json
{ "type": "account_need_reupload", "accountStatus": "need_reupload", "reason": "Please upload a clear PAN photo" }
```

`type` is one of `account_active`, `account_on_hold`,
`account_need_reupload`, `account_rejected`, `account_suspended`.

On tap / on receipt:

| `type` | Seller app | Delivery app |
| --- | --- | --- |
| `account_active` | Refresh profile; open home | Ask the rider to log in again if they have no token |
| `account_on_hold` | Open status screen | Open waiting screen |
| `account_need_reupload` | Open documents screen | Ask to log in → documents screen |
| `account_rejected`, `account_suspended` | Clear tokens → status screen | Clear tokens → status screen |

Inbox items have `source: "ACCOUNT_STATUS"` and
`metadata: { accountStatus, reason, documents: ["PAN card"] }`.

## H6. Suspended or rejected while logged in

The server signs the partner out everywhere: refresh tokens are deleted and
the rider is set offline. The next API call returns **401** and refresh fails.

- Treat 401-then-failed-refresh as "signed out": clear tokens, then call the
  login screen, which will show the suspension message from H2.
- Rider app: stop location updates and the online toggle when this happens.

## H7. Checklist

**Seller app**
- [ ] Read `accountStatus` / `statusReason` from login and `/auth/me`.
- [ ] Show the 401 login `message` as is for suspended / rejected / pending.
- [ ] Status screen for `on_hold` and `need_reupload` after login.
- [ ] Documents screen from `GET /seller/kyc`; `toFix` first, reasons in red.
- [ ] Re-upload with `upload-attachment` + `PATCH /seller/profile`, then refresh.
- [ ] Handle push `type` values `account_*`.
- [ ] On 401 with failed refresh: clear session, go to login.

**Delivery app**
- [ ] Handle `pendingApproval: true` (no tokens) using `accountStatus`.
- [ ] `need_reupload` gets tokens: open the documents screen first.
- [ ] Documents screen from `GET /delivery/kyc`.
- [ ] Re-upload with `PATCH /delivery/profile` (multipart) and `/profile/bank-details`.
- [ ] Handle push `type` values `account_*`.
- [ ] On 401 with failed refresh: stop tracking, clear session, go to login.

## H8. Seller's Aadhaar: fields

| Field | Type | Rule |
|---|---|---|
| `aadhaarNumber` | string | 12 digits. Spaces or dashes are allowed and are removed by the server. It must not start with 0 or 1, and must pass the Verhoeff checksum. |
| `nameOnAadhaar` | string | The name as printed on the card. |
| `aadhaarFrontImage` | file **or** URL string | Photo of the front side. |
| `aadhaarBackImage` | file **or** URL string | Photo of the back side (the address side). |

The server rejects a wrong number with HTTP 400 and this body:

```json
{ "success": false, "message": "Invalid Aadhaar number. Check the 12 digits." }
```

### Check the number in the app before sending (Verhoeff)

Use this to show the error while the seller types. The server runs the same check.

```dart
const _d = [
  [0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],
  [3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],
  [6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],
  [9,8,7,6,5,4,3,2,1,0],
];
const _p = [
  [0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],
  [8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],
  [2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8],
];

String aadhaarDigits(String v) => v.replaceAll(RegExp(r'[\s-]'), '');

bool isValidAadhaar(String value) {
  final n = aadhaarDigits(value);
  if (!RegExp(r'^[2-9][0-9]{11}$').hasMatch(n)) return false;
  var c = 0;
  final digits = n.split('').reversed.map(int.parse).toList();
  for (var i = 0; i < digits.length; i++) {
    c = _d[c][_p[i % 8][digits[i]]];
  }
  return c == 0;
}

/// Shows "1234 5678 9012" while typing.
String formatAadhaar(String v) =>
    aadhaarDigits(v).replaceAllMapped(RegExp(r'(\d{4})(?=\d)'), (m) => '${m[1]} ');
```

A number that passes the check (for tests only): `2345 6789 0124`.

## H9. Aadhaar on the onboarding screen (document step)

Put an **"Aadhaar details"** section above "PAN details" in the documents step. It needs:

- **Aadhaar number:** numeric keyboard, `maxLength` 12 digits, shown in groups of 4.
- **Name on Aadhaar:** letters, space and dot.
- **Front photo** and **Back photo:** two upload tiles, camera or gallery.

All four are **required**. Disable "Next" or "Submit" until all four are filled and `isValidAadhaar()` is true.

Error texts (the same as the web app):

- "Aadhaar number is required"
- "Aadhaar number is not valid. Check the 12 digits."
- "Name on Aadhaar is required"
- "Aadhaar front photo is required" / "Aadhaar back photo is required"

### H9a. Upload the photos in the background (recommended)

Upload each photo as soon as it is picked, the same way the app already does for PAN:

```
POST /seller/upload-attachment        (multipart, no login needed)
  file   = <image>
  folder = aadhaar
→ 200 { "success": true, "data": { "url": "https://…/sellers/aadhaar/…jpg" } }
```

Keep the returned URL and send it as `aadhaarFrontImage` / `aadhaarBackImage` in register.

### H9b. Register

`POST /seller/register` (multipart/form-data). Add these to the fields you already send:

```
aadhaarNumber      = 234567890124
nameOnAadhaar      = Ramesh Kumar
aadhaarFrontImage  = https://…/front.jpg   (URL from H9a)  — or the file itself
aadhaarBackImage   = https://…/back.jpg    (URL from H9a)  — or the file itself
```

Both forms are accepted: a URL string, or a file part with the same field name (max 1 file each).

```dart
final form = FormData.fromMap({
  // … existing fields (sellerName, ownerPhone, panNumber, …)
  'aadhaarNumber': aadhaarDigits(aadhaarCtrl.text),
  'nameOnAadhaar': aadhaarNameCtrl.text.trim(),
  'aadhaarFrontImage': frontUrl ?? await MultipartFile.fromFile(frontFile.path),
  'aadhaarBackImage': backUrl ?? await MultipartFile.fromFile(backFile.path),
});
await dio.post('/seller/register', data: form);
```

> The server only checks the number's *format* at registration. The *requirement* is enforced at activation: an admin cannot make the store live until Aadhaar is verified. So the app must make the section mandatory itself.

## H10. Aadhaar in the profile

`GET /seller/current` (seller token) also returns, inside the seller profile:

```json
{
  "aadhaarNumber": "234567890124",
  "nameOnAadhaar": "Ramesh Kumar",
  "aadhaarFrontImage": { "url": "https://…/front.jpg" },
  "aadhaarBackImage":  { "url": "https://…/back.jpg" }
}
```

On the seller's own screens, show the number masked, as `XXXX XXXX 0124`.

To change it: `PATCH /seller/profile` (JSON, seller token). Send only the fields that changed:

```json
{ "aadhaarNumber": "234567890124", "nameOnAadhaar": "Ramesh Kumar",
  "aadhaarFrontImage": "https://…/front.jpg", "aadhaarBackImage": "https://…/back2.jpg" }
```

Changing any Aadhaar field sends the document back to **pending**, and an admin has to verify it again.

## H11. Aadhaar: status and re-upload

`GET /seller/kyc` (seller token) lists every document. Aadhaar is the first one:

```json
{
  "accountStatus": "need_reupload",
  "documents": [
    { "key": "aadhaar", "label": "Aadhaar card", "required": true, "present": true,
      "status": "rejected", "reason": "Back photo is blurry" },
    { "key": "pan", "label": "PAN card", "required": true, "present": true, "status": "verified" }
  ],
  "toFix": [
    { "key": "aadhaar", "label": "Aadhaar card", "status": "rejected", "reason": "Back photo is blurry" }
  ]
}
```

`status` is one of `missing`, `pending` (not checked yet), `verified` or `rejected` (show `reason`).

On the "verification pending" screen, for each item in `toFix` with `key == "aadhaar"`:

- If `status == "missing"`, show an Aadhaar number box with a Save button. Save calls `PATCH /seller/profile {aadhaarNumber}`.
- Show two buttons, **Upload front photo** and **Upload back photo**. Each one:
  1. calls `POST /seller/upload-attachment` with `folder=aadhaar`;
  2. calls `PATCH /seller/profile` with `{aadhaarFrontImage: url}` or `{aadhaarBackImage: url}`;
  3. calls `GET /seller/kyc` again.

The seller also gets a push notification and an in-app notification when an admin rejects a document or asks for a re-upload.

## H12. Seller registration: the other fields

`POST /seller/register`, multipart, after `needsRegistration: true` (A4). No token.

| Group | Fields |
|---|---|
| Store | `sellerName` and `ownerName` (required), `ownerEmail`, `ownerPhone`, `primaryContactNumber` (10 digits, starting with 6 to 9) |
| Channels | `channels`: `quick`, `shop` or `quick,shop` |
| Address | `addressLine1`, `addressLine2`, `area`, `landmark`, `city`, `state`, `pincode`, `formattedAddress`, `latitude`, `longitude`, `zoneId` |
| Timing | `openingTime`, `closingTime` (`09:00` or `9:00 AM`), `openDays` (comma list), `estimatedDeliveryTime` |
| PAN | `panNumber` (`ABCDE1234F`), `nameOnPan`, `panImage` |
| Aadhaar | H8 |
| GST | `gstRegistered` (`true` / `false`), `gstNumber`, `gstLegalName`, `gstAddress`, `gstImage` |
| FSSAI | `fssaiNumber`, `fssaiExpiry`, `fssaiImage` |
| Bank | `accountNumber`, `ifscCode`, `accountHolderName`, `accountType` |
| Photos | `profileImage`, `coverImage`, `menuImages` (up to 10), `galleryImages` (up to 10) |

- For a Shop store, make the full address, PIN code and phone required in the app: without them no courier can
  be booked (E4.2).
- Every image can be a file, or the URL from `POST /seller/upload-attachment`. Several URLs go as a JSON
  list in a string.
- After that the store waits for the admin: login answers 401 `Your store registration is pending approval.`

## H13. Rider registration

`POST /delivery/register`, multipart, no token. First read `GET /delivery/registration-fields`: the admin can
define the form there. **Today `pages` is empty: then show the app's own form** with these fields:

| Group | Fields |
|---|---|
| Rider | `name` and `phone` (required), `email`, `address`, `city`, `state`, `ref` (referral code) |
| Vehicle | `vehicleType`, `vehicleName`, `vehicleNumber` (check with `GET /delivery/check-vehicle/:number`), `rcNumber` |
| Documents | `aadharNumber` (12 digits), `panNumber`, `drivingLicenseNumber` |
| Bank | `bankAccountHolderName`, `bankAccountNumber` (9 to 18 digits), `bankIfscCode`, `bankName`. Account number and IFSC go together |
| Files | `profilePhoto`, `aadharPhoto`, `panPhoto`, `drivingLicensePhoto`, `rcPhoto`, `selfiePhoto`, `upiQrCode` |

Note the spelling: the seller's field is `aadhaarNumber`, the rider's is `aadharNumber`.

---

<a id="part-i"></a>

# Part I. Delivery: trips and photos

[I1. The trip and new offers](#i1-the-trip-and-new-offers) · [I2. Photos at the door: the flow](#i2-photos-at-the-door-the-flow) · [I3. Upload the photos](#i3-upload-the-photos) · [I4. Errors](#i4-errors) · [I5. Read the saved photos](#i5-read-the-saved-photos) · [I6. Dart code](#i6-dart-code) · [I7. Payment and finishing](#i7-payment-and-finishing) · [I8. A server without the endpoint](#i8-a-server-without-the-endpoint) · [I9. Screen checklist](#i9-screen-checklist) · [I10. How to test](#i10-how-to-test) · [I11. When something does not work](#i11-when-something-does-not-work)

At the customer's door the rider takes **1 to 5 photos** of the products. This replaces the old "tick every
product" list at pickup. The customer and the seller never get these photos.

## I1. The trip and new offers

Only **Quick** orders reach riders. Shop orders go by courier and never appear here.

1. Go online: `PATCH /delivery/availability` with `{ status, latitude, longitude }`.
2. While online, send the position every few seconds:
   `emit('update-location', { lat, lng, heading?, speed?, accuracy?, orderId? })`. Send `orderId` during a trip.
3. An offer comes as push `new_order` and as socket event. The rider has **45 seconds**.
4. The trip, all under `/delivery/orders/:orderId`:

| Step | Call |
|---|---|
| Accept or decline | `PATCH …/accept`, `PATCH …/reject` |
| At the store | `PATCH …/reached-pickup` |
| Picked up | `PATCH …/confirm-pickup`, `{ billImageUrl? }` |
| At the customer | `PATCH …/reached-drop` |
| Customer's code | `POST …/verify-drop-otp`, `{ "otp": "…" }` |
| Photos | `POST …/delivery-photos` (I3) |
| Payment, if unpaid | I7 |
| Done | `PATCH …/complete` |

**The offer push is data-only**: `message.notification` is `null` on the phone. Draw the alert yourself from
`message.data`, without any request, because the phone may be asleep. It has `title`, `body`, `orderId`,
`orderDisplayId`, `sellerName`, `pickupAddress`, `dropAddress`, `pickupLat`, `pickupLng`, `dropLat`, `dropLng`,
`tripDistanceKm`, `riderEarning`, `paymentMethod`, `total`, `acceptanceDeadlineAt` and
`acceptTimeoutSeconds`. Count down to `acceptanceDeadlineAt`; if that is already past, use
`acceptTimeoutSeconds`.

`order_taken` (push) or `order_claimed` (socket): another rider took it. Close the alert. After a reconnect,
emit `resync` and wait for `resync_complete`, or load `GET /delivery/orders/current`.

## I2. Photos at the door: the flow

```mermaid
flowchart TD
    A["PATCH .../reached-drop"] --> B["POST .../verify-drop-otp"]
    B --> C[Take 1 to 5 photos]
    C --> D["POST .../delivery-photos"]
    D -- "200" --> E{Order paid?}
    D -- "Network error or 5xx" --> R[Keep the photos, show Try again]
    R --> D
    D -- "400" --> M[Show message]
    M --> C
    D -- "404, endpoint not released" --> E
    E -- Yes --> G["PATCH .../complete"]
    E -- No --> F[Collect cash or show the QR]
    F --> G
    G -- "200" --> H[Delivery finished]
```

All five calls start with `/delivery/orders/:orderId`. For `:orderId` use the order's `_id`
(also sent as `orderMongoId`), not the `ORD-…` number shown to people.

| Step | Call | Body |
| --- | --- | --- |
| 1 | `PATCH /delivery/orders/:orderId/reached-drop` | none |
| 2 | `POST /delivery/orders/:orderId/verify-drop-otp` | `{ "otp": "4321" }` |
| 3 | `POST /delivery/orders/:orderId/delivery-photos` | multipart |
| 4 | Collect payment, only if unpaid (I7) | |
| 5 | `PATCH /delivery/orders/:orderId/complete` | `{}` |

`confirm-pickup` does not change.

## I3. Upload the photos

```http
POST /delivery/orders/:orderId/delivery-photos
Authorization: Bearer <rider accessToken>
Content-Type: multipart/form-data; boundary=...
```

| Rule | Value |
| --- | --- |
| File field | `photos`, repeated once per photo. Not `photos[]`, not `file` |
| How many | 1 to 5 |
| Format | JPEG or PNG. HEIC and WebP are refused |
| Size | Longest side about 1600 px, well under 1 MB each |

Let the HTTP client write the `Content-Type` header. If you set `multipart/form-data`
yourself, the boundary is missing and the upload fails.

Try it with curl:

```bash
curl -X POST "$BASE/delivery/orders/$ORDER_ID/delivery-photos" \
  -H "Authorization: Bearer $TOKEN" \
  -F "photos=@door1.jpg;type=image/jpeg" \
  -F "photos=@door2.jpg;type=image/jpeg"
```

Answer, `200`:

```json
{
  "success": true,
  "message": "Delivery photos saved",
  "data": {
    "photos": [
      "/uploads/delivery/proof/1766900000000-a1b2c3d4e5f60718.webp",
      "/uploads/delivery/proof/1766900000001-b2c3d4e5f6071829.webp"
    ]
  }
}
```

- The URLs are in the order you sent the files.
- The server turns every photo into WebP. Flutter's `Image.network` shows it.
- Depending on the server's settings a URL is `/uploads/...` or a full `https://...`. Handle
  both (I6).

### Sending again

The new set replaces the old one, and **the old files are deleted**, so old URLs stop working.

| Already saved | You send | On the order after |
| --- | --- | --- |
| nothing | A, B | A, B |
| A, B | A, B again (retry) | A, B, not four photos |
| A, B | C | C only |

So a retry is always safe. After each success, replace your list with `data.photos`. The
server accepts new photos until the order is delivered or cancelled.

## I4. Errors

Errors look like `{ "success": false, "message": "..." }`. Show `message` as it is, and ignore
any other field.

| Status | `message` | What the app should do |
| --- | --- | --- |
| 400 | Please add a photo of the products. | Stay on the photo screen. Also check that the field is named `photos` |
| 400 | You can upload up to 5 photos. | Remove some. The app should not allow a sixth |
| 400 | Only JPEG and PNG images are allowed. | Take the photo again. Nothing was saved, not even the good ones |
| 400 | Confirm that you have reached the customer first. | Call `reached-drop`, then upload again |
| 400 | This order is already closed. | Delivered or cancelled. Reload the trips |
| 400 | The order just changed. Please try again. | Reload the order, then try again |
| 400 | The upload was cut off before it finished. Please try again. | Offer "Try again" with the same photos |
| 401 | (varies) | Refresh the token and retry once. See A3 |
| 403 | Not your order | Order moved to another rider. Reload the trips |
| 404 | Order not found | Reload the trips |
| 404 | not our JSON | The endpoint is not released. See I8 |
| 413 | File is too large... (can also be an HTML page) | Make the photos smaller |
| 429 | Too many upload requests, please try again later. | Wait `retryAfterSeconds` from the answer. The normal limit is 60 uploads in 15 minutes |
| 5xx, timeout, no network | may not be JSON | Keep the photos, offer "Try again" |

Never read `message` without checking that the body is a JSON object: a proxy can answer with
HTML.

## I5. Read the saved photos

The rider's order carries two new fields in `deliveryState`:

| Field | Type | Meaning |
| --- | --- | --- |
| `deliveryPhotos` | string[] | The saved URLs. `[]` when there are none |
| `deliveryPhotosAt` | string or `null` | When they were saved, ISO 8601 in UTC |

`GET /delivery/orders/current` (only the fields that matter here):

```json
{
  "success": true,
  "message": "Current trip retrieved",
  "data": {
    "activeOrder": {
      "_id": "6770...",
      "orderId": "ORD-...",
      "deliveryState": {
        "currentPhase": "at_drop",
        "status": "reached_drop",
        "deliveryPhotos": ["/uploads/delivery/proof/1766900000000-a1b2c3d4e5f60718.webp"],
        "deliveryPhotosAt": "2026-12-28T10:15:00.000Z"
      },
      "payment": { "method": "cash", "status": "cod_pending" }
    },
    "activeOrders": ["every active order, same shape"]
  }
}
```

The same fields are in `GET /delivery/orders/:orderId`, in the order returned by
`reached-drop`, `verify-drop-otp` and `complete`, and in the `deliveryState` of the rider's
`order_status_update` socket event when it has one. Uploading photos sends **no** socket event:
use the answer of the upload.

A server without this feature does not send these fields. Read a missing field as "no photos".

### Which screen to open after a restart

`/delivery/orders/current` does **not** say whether the OTP was verified. For an order that is
`at_drop`, also call `GET /delivery/orders/:orderId` and read `data.order`, which has it:

```json
"deliveryVerification": { "dropOtp": { "required": true, "verified": true } }
```

Then check from the top and stop at the first match:

| Check on the order | Open |
| --- | --- |
| `deliveryState.currentPhase` is not `at_drop` | The usual trip screen |
| `deliveryVerification.dropOtp.required` is `true` and `verified` is not | OTP |
| `deliveryPhotos` is empty | Photos |
| `payment.status` is not `paid` | Payment |
| Otherwise | Finish delivery |

A rider can have more than one order in `activeOrders`. Keep picked photos per order `_id`, so
one customer's photos never go to another order.

## I6. Dart code

This is a starting point using `dio`, `http_parser` and `image_picker`. It has not been
compiled against your app. Change the names to fit your project.

### Photo URL

```dart
/// apiBase is for example https://sopovi.com/api/v1
/// Handles both "/uploads/..." and a full "https://...".
String mediaUrl(String apiBase, String url) =>
    Uri.parse(apiBase).resolve(url).toString();
```

### Read the order

```dart
List<String> deliveryPhotosOf(Map<String, dynamic> order) {
  final state = order['deliveryState'];
  final photos = state is Map ? state['deliveryPhotos'] : null;
  return photos is List ? photos.whereType<String>().toList() : const [];
}
```

### Take a photo

```dart
final _picker = ImagePicker();

Future<XFile?> takePhoto() => _picker.pickImage(
      source: ImageSource.camera,
      maxWidth: 1600,
      maxHeight: 1600,
      imageQuality: 80,
    );

/// Android can close the app while the camera is open. Call this when the
/// photo screen starts, to get that photo back.
Future<List<XFile>> recoverLostPhotos() async {
  final lost = await _picker.retrieveLostData();
  return lost.files ?? const [];
}
```

Because the size and quality are set, the picker normally gives a JPEG. Check it on a real
iPhone: a HEIC file is refused by the server.

### Upload

```dart
sealed class PhotoUploadResult {}

class PhotosSaved extends PhotoUploadResult {
  PhotosSaved(this.urls);
  final List<String> urls;
}

/// The server does not have the endpoint yet: let the rider continue.
class PhotosNotAvailable extends PhotoUploadResult {}

class PhotosFailed extends PhotoUploadResult {
  PhotosFailed(this.message, {required this.canRetry});
  final String message;

  /// true: the same photos can be sent again.
  final bool canRetry;
}

/// dio has the base URL and the token interceptor of the app.
Future<PhotoUploadResult> uploadDeliveryPhotos(
  Dio dio,
  String orderId,
  List<XFile> photos, {
  void Function(double progress)? onProgress,
}) async {
  try {
    // Built on every call: a FormData can be sent only once.
    final form = FormData();
    for (var i = 0; i < photos.length; i++) {
      form.files.add(MapEntry(
        'photos', // the same name for every file
        await MultipartFile.fromFile(
          photos[i].path,
          filename: 'photo_$i.jpg',
          contentType: MediaType('image', 'jpeg'),
        ),
      ));
    }

    final res = await dio.post<dynamic>(
      '/delivery/orders/$orderId/delivery-photos',
      data: form,
      onSendProgress: (sent, total) {
        if (total > 0) onProgress?.call(sent / total);
      },
      options: Options(
        sendTimeout: const Duration(seconds: 90),
        receiveTimeout: const Duration(seconds: 60),
      ),
    );
    return PhotosSaved(List<String>.from(res.data['data']['photos'] as List));
  } on DioException catch (e) {
    final status = e.response?.statusCode;
    final body = e.response?.data;
    final message = body is Map && body['message'] is String
        ? body['message'] as String
        : null;

    // Our own 404 is JSON: "Order not found". Anything else means the
    // endpoint is not on this server yet.
    if (status == 404 && message == null) return PhotosNotAvailable();

    final canRetry = status == null || status >= 500 || status == 408 || status == 429;
    return PhotosFailed(
      message ??
          (status == 413
              ? 'These photos are too large. Please take them again.'
              : 'Could not send the photos. Check your internet and try again.'),
      canRetry: canRetry,
    );
  }
}
```

If your token interceptor repeats a request after a 401, it must build a **new** `FormData` for
the repeat. Sending the used one again throws an error. The simplest way is to refresh the token
in the interceptor and call `uploadDeliveryPhotos` again.

### Use it on the screen

```dart
Future<void> submit() async {
  if (_sending || _photos.isEmpty) return; // stops a double tap
  setState(() => _sending = true);
  final result = await uploadDeliveryPhotos(dio, order.id, _photos);
  if (!mounted) return;
  setState(() => _sending = false);

  switch (result) {
    case PhotosSaved(:final urls):
      order.deliveryPhotos = urls; // replace, do not add
      goToPaymentOrFinish();
    case PhotosNotAvailable():
      goToPaymentOrFinish();
    case PhotosFailed(:final message):
      showMessage(message); // keep _photos so the rider can try again
  }
}
```

## I7. Payment and finishing

Payment does not change. It comes **after** the photos.

- `payment.status` is `paid`: skip payment.
- Cash: take the cash. `complete` marks the order as paid.
- QR: `POST .../collect/qr`, then ask `GET .../payment-status` until `data.payment.status` is
  `paid`. Finishing earlier answers 400 "QR payment not verified yet". To change to cash, call
  `POST .../collect/cash`.

### If `complete` asks for a photo

The server has a switch that makes the photo compulsory. It is **off** now and will be turned
on when all riders have the new app. When it is on and there is no photo, `complete` answers:

```json
{ "success": false, "message": "Upload a photo of the products before completing delivery." }
```

with status 400. Open the photo screen, upload, and call `complete` again. Build this now, so
that turning on the switch needs no new app version.

### If `complete` times out

The delivery may have been saved. Before showing an error, call `GET /delivery/orders/:orderId`.
If `orderStatus` is `delivered`, show success. Do not just call `complete` again: on a delivered
order it answers 400. A delivered order is no longer in
`/delivery/orders/current`.

## I8. A server without the endpoint

Live has the endpoint. On a server that does not have it yet, such as staging, the upload gives a 404. Let the rider continue, so deliveries do not stop.
Those photos are **not saved**, so do not show "Photos saved".

There are two different 404s:

| Body | Meaning | App |
| --- | --- | --- |
| Not our JSON (for example an HTML page) | Endpoint not on this server | Continue without photos |
| `{ "success": false, "message": "Order not found" }` | Endpoint works, order does not exist | Show the message, reload the trips |

So **do not treat every 404 as "not available"**. Remove this fallback once the feature is live
and the compulsory switch is on.

## I9. Screen checklist

- [ ] Camera button and small previews, with remove on each photo
- [ ] Counter such as "2 / 5"; the camera button is off at 5
- [ ] "Continue" is off with 0 photos and while sending
- [ ] Progress while sending
- [ ] On failure the photos stay, with a "Try again" button
- [ ] The old "tick every product" list at pickup is removed
- [ ] Camera permission: `NSCameraUsageDescription` in iOS `Info.plist`, and a clear message
      when the rider says no
- [ ] Local photo files are deleted after the delivery is finished

Tell riders to photograph the products, not the customer's face. Anyone who has a photo's link
can open it, so do not share or log the URLs.

## I10. How to test

| # | Do this | Expect |
| --- | --- | --- |
| 1 | Upload before `reached-drop` | 400 "Confirm that you have reached the customer first." |
| 2 | Reach the customer, verify the OTP, upload 2 photos | 200 with 2 URLs, both open in a browser |
| 3 | `GET /delivery/orders/current` | The same 2 URLs in `deliveryState.deliveryPhotos` |
| 4 | Close the app, open it again | Photo screen is skipped |
| 5 | Upload 1 photo | The list has 1, not 3 |
| 6 | Turn the internet off while sending, turn it on, try again | 200, no duplicates |
| 7 | Upload 6 photos (curl) | 400 "You can upload up to 5 photos." |
| 8 | Upload a PDF renamed to `.jpg` (curl) | 400 "Only JPEG and PNG images are allowed." |
| 9 | Use another rider's token | 403 "Not your order" |
| 10 | Finish the delivery | 200, and the photos are still on the order |
| 11 | Upload after finishing | 400 "This order is already closed." |
| 12 | Backend turns the switch on; finish without a photo | 400, and the app opens the photo screen |
| 13 | Two active orders | Each order keeps its own photos |
| 14 | Upload on a real iPhone and a real Android phone | 200 on both |

## I11. When something does not work

| Problem | Usual reason |
| --- | --- |
| "Please add a photo" although photos were sent | Wrong field name, or `Content-Type` was set by hand |
| Status 400 "Unexpected field" | A file field is not named `photos` |
| "Only JPEG and PNG" on iPhone | The file is HEIC. Set `imageQuality` and `maxWidth` in the picker |
| The photo does not load | The URL starts with `/uploads/`. Use `mediaUrl` from I6 |
| Old URL gives 404 | A newer upload replaced it. Use the latest list |
| Retry throws an error in the app | The same `FormData` was sent twice. Build a new one |

When reporting a problem, send the order `_id`, the time, the status code and the answer body.
Do not send the rider's token.

---

<a id="part-j"></a>

# Part J. Customer: resellers

[J1. What it is](#j1-what-it-is) · [J2. Link tracking](#j2-link-tracking) · [J3. Reseller panel endpoints](#j3-reseller-panel-endpoints) · [J4. Joining by referral code or invite link](#j4-joining-by-referral-code-or-invite-link) · [J5. Share link inside the app](#j5-share-link-inside-the-app) · [J6. Rules the app must not work around](#j6-rules-the-app-must-not-work-around) · [J7. Push and inbox](#j7-push-and-inbox) · [J8. Checklist](#j8-checklist)

## J1. What it is

Any customer can become a **reseller** inside the user app. They share links
to products. When someone opens the link and orders within the window
(7 days by default), the reseller earns a commission. Commission is
**pending** until the order's return window is over, then **confirmed**.
Cancel, return or refund **reverses** it. Confirmed money can be withdrawn
as a payout to a verified bank account or UPI ID.

The user app has three jobs:

1. **Track links**: when the app opens from a link with `ref=CODE`, record
   it and send it with the next order.
2. **Reseller panel**: sign-up, PAN and payout details, share link, balance,
   orders, payouts.
3. **Send `x-device-id`** (A5) so the fraud check works.

## J2. Link tracking

Reseller links look like:

```
https://sopovi.com/?ref=RIYA37649
https://sopovi.com/product/<productId>?ref=RIYA37649
```

Do not confuse with the **customer referral** link
`https://sopovi.com/auth/login?ref=<userId>`, which stays as before (`ref`
on `verify-otp`). Rule: `ref` on `/auth/login` = customer referral; `ref` on
any other path = reseller link.

When the app is opened from a reseller link (app link / deep link, or a link
opened inside the app):

1. `POST /reseller-links/click` (no token needed)

   ```json
   { "code": "RIYA37649", "target": "/product/66f0..." }
   ```

   Response `data`:

   ```json
   { "clickId": "6b17e1c2f0a1b2c3d4e5f601", "code": "RIYA37649", "expiresAt": "2026-12-15T10:00:00.000Z" }
   ```

   `clickId: null` means the code is unknown or the programme is off: store
   nothing.
2. Save `{ clickId, expiresAt }` in local storage. A newer click replaces an
   older one.
3. On checkout, if a saved click has not expired, add `resellerRef`:

   ```json
   POST /orders/checkout
   { "items": [...], "deliveryAddress": {...}, "fulfilmentMode": "quick",
     "paymentMethod": "cash", "resellerRef": "6b17e1c2f0a1b2c3d4e5f601" }
   ```

   Same field on `POST /orders` if the app still uses the single-order call.
4. Keep the click after the order: further orders in the window also count.
   Delete it once `expiresAt` has passed.

Attribution never blocks an order: a wrong or expired `resellerRef` is
ignored.

```dart
Future<void> captureResellerLink(Uri uri) async {
  final code = uri.queryParameters['ref'];
  if (code == null || code.isEmpty || uri.path.startsWith('/auth/login')) return;
  final res = await dio.post('/reseller-links/click', data: {'code': code, 'target': uri.path});
  final d = res.data['data'];
  if (d?['clickId'] != null) {
    await prefs.setString('reseller_ref', jsonEncode({'clickId': d['clickId'], 'expiresAt': d['expiresAt']}));
  }
}

String? currentResellerRef() {
  final raw = prefs.getString('reseller_ref');
  if (raw == null) return null;
  final m = jsonDecode(raw);
  if (DateTime.parse(m['expiresAt']).isBefore(DateTime.now())) {
    prefs.remove('reseller_ref');
    return null;
  }
  return m['clickId'];
}
```

## J3. Reseller panel endpoints

All need the customer (USER) token. Base: `/reseller`.

| Method | Path | Body | Purpose |
| --- | --- | --- | --- |
| GET | `/reseller/me` | — | Panel data: reseller, documents, balance, programme rules |
| POST | `/reseller/signup` | see below | Create the reseller ID |
| PATCH | `/reseller/me` | details, `submit?` | Save PAN / payout details; `submit: true` sends a draft for review |
| GET | `/reseller/commissions` | `?status=&limit=` | Orders through the links and their commission |
| GET | `/reseller/payouts` | — | Payout history |
| POST | `/reseller/payouts` | `{ amount, method? }` | Ask for a payout |

**`GET /reseller/me`**, not a reseller yet:

```json
{ "reseller": null,
  "program": { "enabled": true, "signupMode": "open", "defaultRate": 5, "attributionDays": 7 } }
```

Show the "Become a reseller" screen. If `program.enabled` is false, show
"The reseller programme is closed right now". If `signupMode` is
`invite_only`, sign-up needs a referral code or an invite link (J4).

**`GET /reseller/me`**, already a reseller:

```json
{
  "reseller": {
    "id": "6b17...", "name": "Riya Sharma", "code": "RIYA37649", "tier": "standard",
    "joinedVia": "open", "accountStatus": "active", "statusReason": null,
    "panNumber": "••••234F", "nameOnPan": "Riya Sharma", "hasPanImage": false,
    "accountNumber": "••••1012", "ifscCode": "ICIC0004321", "accountHolderName": "Riya Sharma", "upiId": "riya@okicici"
  },
  "kyc": { "accountStatus": "active", "statusLabel": "Active", "statusReason": null, "documents": [ ... ], "toFix": [] },
  "balance": { "pending": 75, "confirmed": 240, "reversed": 60, "paid": 100, "inPayout": 0, "available": 140, "orders": 4 },
  "program": { "enabled": true, "defaultRate": 5, "tierRate": 5, "tierLabel": "Standard", "attributionDays": 7, "minPayout": 100 }
}
```

- `kyc` has the same shape as H3. Reseller document keys: `pan`
  and `bank`.
- Balance: show **Pending**, **Available** and **Paid**. `available` is what
  can be withdrawn now.
- The reseller account status uses the same values as H1. Share
  links and payouts work only when `accountStatus` is `active`.

**`POST /reseller/signup`**

```json
{ "name": "Riya Sharma",
  "panNumber": "ABCDE1234F", "nameOnPan": "Riya Sharma",
  "accountNumber": "987654321012", "ifscCode": "ICIC0004321", "accountHolderName": "Riya Sharma",
  "upiId": "riya@okicici",
  "referralCode": "OPTIONAL_RESELLER_CODE", "inviteToken": "OPTIONAL_INVITE_TOKEN" }
```

- With PAN and (bank account or UPI) the ID goes straight to `pending`
  review; without them it is a `draft`: the user completes details later.
- Rules checked by the server (show its `message` on 400):
  PAN `ABCDE1234F`, IFSC `HDFC0001234`, account number 9–18 digits,
  UPI `name@bank`.
- Response: same shape as `GET /reseller/me`, HTTP 201.

**`PATCH /reseller/me`** — any of the fields above, plus `"submit": true`
to move a draft to review. Changing PAN or bank fields resets that document
to `pending` for the admin to check again.

**`GET /reseller/commissions`** item:

```json
{ "_id": "...", "orderCode": "ORD-5492436717", "orderAmount": 4800, "amount": 240,
  "status": "confirmed", "reason": "", "createdAt": "...", "confirmedAt": "...", "reversedAt": null,
  "items": [ { "name": "Silk Saree", "amount": 4800, "rate": 5, "commission": 240 } ] }
```

| Commission `status` | Show as | Meaning |
| --- | --- | --- |
| `pending` | Pending | Order placed; waits for delivery + return window |
| `confirmed` | Confirmed | Can be withdrawn |
| `reversed` | Reversed | Cancelled, returned or refunded (`reason` says which) |
| `rejected` | Not eligible | e.g. "Own order: no commission" |

**`POST /reseller/payouts`** — `{ "amount": 100 }` (`method: "upi"` to
force UPI; otherwise bank when an account exists). Errors (HTTP 400/403,
show `message`):

- below the minimum (`program.minPayout`, ₹100 by default);
- more than `balance.available`;
- a payout is already in progress;
- bank / UPI details not verified yet;
- reseller ID not active.

| Payout `status` | Show as |
| --- | --- |
| `requested` | Requested |
| `checker_pending` | Awaiting second approval |
| `approved` | Approved, being paid |
| `paid` | Paid (show `reference`, the bank UTR) |
| `rejected` | Rejected (show `reason`) |
| `cancelled` | Cancelled |

## J4. Joining by referral code or invite link

When the owner sets sign-up to invite-only, the user needs one of these:

```
https://sopovi.com/profile/reseller?join=RIYA37649      → referralCode
https://sopovi.com/profile/reseller?invite=<token>      → inviteToken
```

Open the reseller sign-up screen and send the value in `POST /reseller/signup`.
An invite link works once. Error 403 "Sign-up needs a reseller's referral
code or an invite link" means none was given.

## J5. Share link inside the app

Build the links from `reseller.code`:

- Store link: `https://sopovi.com/?ref=<code>`
- Product link: `https://sopovi.com/product/<productId>?ref=<code>` — add a
  "Share and earn" button on the product page when the user is an active
  reseller.
- "Invite resellers" link: `https://sopovi.com/profile/reseller?join=<code>`

Use `share_plus` for the share sheet.

## J6. Rules the app must not work around

- A reseller's **own** orders earn nothing (the server records them as
  `rejected`). Do not hide this in the UI; show "Not eligible".
- Many orders from one phone or address in 7 days are flagged for the admin.
  The app needs no logic for this, only the `x-device-id` header.
- Commission rates and the link window can change; always read them from
  `program` in `GET /reseller/me`, never hard-code 5 % or 7 days.

## J7. Push and inbox

When the admin changes the reseller account status, the user gets a push
with the same `data.type` values as H5 and an inbox item linking to
`/reseller`. On tap, open the reseller panel.

## J8. Checklist

- [ ] App links / deep links for `sopovi.com` paths with `ref=`.
- [ ] `POST /reseller-links/click`, store `clickId` + `expiresAt`.
- [ ] Add `resellerRef` to `POST /orders/checkout` (and `POST /orders`).
- [ ] `x-device-id` on every request.
- [ ] Profile → "Resell & Earn" entry.
- [ ] Sign-up screen (open / referral / invite), PAN + bank or UPI form.
- [ ] Panel: status, code, share links, balance (pending / available / paid).
- [ ] Orders list with commission status; payouts list with status and UTR.
- [ ] Payout request with server error messages shown as is.
- [ ] "Share and earn" on the product page for active resellers.

---

<a id="part-k"></a>

# Part K. All endpoints

[K1. Customer app](#k1-customer-app) · [K2. Seller app](#k2-seller-app) · [K3. Delivery app](#k3-delivery-app)

Every path is under `/api/v1`. Auth `—`: no token. The parts above win where they say more.

## K1. Customer app

### Login

| Method | Path | Auth | |
|---|---|---|---|
| POST | `/auth/user/request-otp` | — | `{ phone }`; sends the SMS (A4) |
| POST | `/auth/user/verify-otp` | — | `{ phone, otp, name?, ref?, fcmToken?, platform? }` → tokens, `user`, `isNewUser` |
| POST | `/auth/refresh-token` | — | `{ refreshToken }` → new `accessToken` |
| POST | `/auth/logout` | any | `{ refreshToken, fcmToken?, platform? }` |
| GET | `/auth/me` | any | The logged-in account |

`isNewUser: true` means the account has no name yet; ask for one and save it
with `PATCH /user/profile`. `ref` is a referral code from a share link.

### Location and zones

The store only serves inside delivery zones, so resolve the location first.

| Method | Path | Auth | |
|---|---|---|---|
| GET | `/content/zones/detect` | — | Which zone a `lat`/`lng` falls in |
| GET | `/content/zones/nearby` | — | Zones near a point |
| GET | `/content/zones/public` | — | All active zones |

Pass the resulting `zoneId` to catalog and order calls. Outside every zone,
show the out-of-zone screen.

### Home and content

| Method | Path | Auth | |
|---|---|---|---|
| GET | `/content/hero-banners/public` | — | Home hero banners |
| GET | `/content/hero-banners/home-promotion/public` | — | Promotion banners |
| GET | `/content/top-banners/public` | — | Top strip banners |
| GET | `/content/explore-icons/public` | — | "Explore" shortcut icons |
| GET | `/content/landing/settings/public` | — | Which home sections are on |
| GET | `/content/pages/:key` | — | CMS page (about, terms, privacy, refund, shipping, cancellation, help) |
| GET | `/content/referral-settings` | — | Referral rewards to show |
| GET | `/settings/business` | — | Company name, logo, support email and phone; `payments.online` / `payments.cashOnDelivery`: the ways to pay to offer at checkout |
| GET | `/settings/fees` | — | Delivery / platform fee rules (display only; the server prices orders) |
| GET | `/settings/features` | — | Feature flags |
| GET | `/settings/cashback` | — | Cashback rules |
| GET | `/settings/power-scanning` | — | Power-scanning settings |

### Catalog

All public and cached; send the token anyway on `/catalog/offers` to get
offers personalised (first-order offers, for example).

| Method | Path | |
|---|---|---|
| GET | `/catalog/categories` | Category tree |
| GET | `/catalog/products` | Product listing |
| GET | `/catalog/products/:id` | One approved product for its page: all `variants` (inactive and sold-out ones included, so the picker can grey them out), `options` (the attributes its variants use, in category order, with swatch `hex`), and the `seller`. 404 for unapproved products or stores |
| GET | `/catalog/products/:id/recommendations` | Recommended products for a product page |
| GET | `/catalog/delivery-estimate` | Courier dates for a PIN code (E3.1) |
| GET | `/catalog/products/:id/reviews` | Reviews |
| GET | `/catalog/stores` | Approved stores |
| GET | `/catalog/stores/:id` | One store |
| GET | `/catalog/stores/:id/products` | A store's products, grouped by category |
| GET | `/catalog/stores/:id/timings` | Opening hours |
| GET | `/catalog/offers` | Coupons the customer can use |
| GET | `/catalog/search/products` | Product search; parameters below |
| GET | `/catalog/search/unified` | Stores matching a query, each with its matching product: `q`, `lat`, `lng`, `radiusKm`, `zoneId`, `strictZone`, `categoryId`, `minRating`, `maxDeliveryTime`, `isVeg`, `page`, `limit`. Results are marked `matchType: 'seller'` or `'product'` |
| GET | `/catalog/search/categories/admin` | Admin-defined search categories (`zoneId`) |
| GET | `/catalog/stores/nearby` | Approved stores nearest first: `lat`, `lng`, `radiusKm` (default 5, max 50), `limit`. Each has `distanceKm` |
| GET | `/catalog/attributes` | Attributes offered as filters (Size, Color…), with their values and colour swatches |
| GET | `/catalog/categories/:id/attributes` | The attributes a category's products vary by, in display order |

**Product search parameters** (`/catalog/search/products`):

| Parameter | |
|---|---|
| `q` | Words to find. Each must appear in the name, brand, tags or category (as a prefix or inside a word). When nothing has every word, word forms are matched instead ("shirts" → "Shirt"); `matchedBy` says which (`'words'` or `'text'`) |
| `zoneId`, `categoryId` | Scope |
| `minPrice`, `maxPrice` | Against an active variant's price, or the product's |
| `brand` | Comma list, any case |
| `attr[Name]` | Comma list of values, e.g. `attr[Size]=M,L&attr[Color]=Red`. All chosen attributes must be on the same variant |
| `isVeg`, `inStockOnly`, `quickOnly` | `true` to filter |
| `sort` | `relevance` (default), `price_asc`, `price_desc`, `rating`, `newest` |
| `facets` | `true` adds `facets: { brands, priceRange, attributes }` with counts, for the filter sheet |
| `page`, `limit` | `limit` up to 50 |

Each product carries `displayPrice` (the cheapest active variant's price, for "from ₹X"), `quickEligible`, `inStock` and its `variants`.

**Products and variants.** A product has `price`, optional `mrp`, `image`/`images`, `isAvailable`, `quickEligible`, `tags`, stock fields and the optional `foodType` mark, and may have `variants`. Each variant has `_id`, `name`, `price`, `mrp`, `attributes: [{ name, value }]`, `images` (empty means use the product's), `isActive` and `inStock`. When a product has variants, the customer must pick one: send its `_id` as the cart line's `variantId`. Grey out variants where `inStock` is false.

### Profile and account

| Method | Path | Auth | |
|---|---|---|---|
| GET | `/user/profile` | USER | |
| PATCH | `/user/profile` | USER | name, email, etc. |
| POST | `/user/profile/profile-image` | USER | multipart `file` |
| DELETE | `/user/profile` | USER | Delete the account |
| GET | `/user/notification-preferences` | USER | Marketing push opt-out |
| PATCH | `/user/notification-preferences` | USER | Change it |

### Addresses

| Method | Path | Auth | |
|---|---|---|---|
| GET | `/user/addresses` | USER | |
| POST | `/user/addresses` | USER | `{ label, street, additionalDetails?, city, state, zipCode?, phone?, latitude, longitude }` |
| PATCH | `/user/addresses/:addressId` | USER | Any of the same fields |
| PATCH | `/user/addresses/:addressId/default` | USER | Make default |
| DELETE | `/user/addresses/:addressId` | USER | |

`label` is `Home`, `Office` or `Other`. Adding an address with a label the
customer already has **replaces** that address rather than adding a second
one.

### Cart

| Method | Path | Auth | |
|---|---|---|---|
| GET | `/user/cart` | USER | The saved server copy of the cart |
| PUT | `/user/cart` | USER | Save the whole cart: `{ items: [...], pricing? }` → `{ synced, itemCount }` |

The cart lives on the device; `PUT` keeps a server copy in step so it
survives reinstalls and powers abandoned-cart reminders.
Quick and Shop have separate carts: add `?mode=quick` or `?mode=shop` (default) to both calls. `GET` checks prices and
stock again. Each item carries its `sellerId`; a cart can hold items of several stores (split checkout below).

### Placing an order

1. **Price it.** `POST /orders/calculate`

   ```json
   {
     "sellerId": "…",
     "items": [{ "itemId": "…", "name": "Milk 1L", "variantId": "…", "price": 64, "quantity": 2, "isVeg": true }],
     "deliveryAddressId": "…",
     "zoneId": "…",
     "couponCode": "WELCOME50",
     "deliveryMode": "quick",
     "paymentMethod": "cash"
   }
   ```

   Returns `{ items, priceChanges, pricing }`. `pricing` holds the subtotal,
   tax, fees, discount and total, plus `quickDeliveryFee` and
   `deliveryPromiseMinutes` to show before the customer commits.
   `priceChanges` lists lines whose price differs from what the app sent.
   **The server always reprices**, so show the returned numbers, not your own.

2. **Place it.** `POST /orders`

   ```json
   {
     "sellerId": "…",
     "items": [ …same as calculate… ],
     "address": { "label": "Home", "street": "…", "city": "…", "state": "…", "latitude": 12.97, "longitude": 77.59 },
     "pricing": { "subtotal": 128, "total": 147, "couponCode": "WELCOME50" },
     "paymentMethod": "razorpay",
     "deliveryMode": "quick",
     "note": "…",
     "deliveryInstructions": "…",
     "scheduledAt": "2026-09-22T10:30:00Z"
   }
   ```

   `paymentMethod` is one of `razorpay`, `razorpay_qr`, `card`, `wallet`,
   `cash`. `cash` and `razorpay_qr` are paid at the door; `cash` returns a
   clear error when COD is switched off.

3. **Pay (online methods).** The response is `{ order, razorpay }`; for an
   online method `razorpay` holds the Razorpay order. Open the
   Razorpay checkout with it, then call `POST /orders/verify-payment` with
   `{ orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature }`.
   Until then the order is `pending_payment`. If the customer backs out, call
   `DELETE /orders/:orderId/pending-payment` to release the stock.

### Split checkout

One cart, one payment, one order per store.

| Method | Path | Auth | |
|---|---|---|---|
| POST | `/orders/checkout/calculate` | USER | Price a cart across its stores |
| POST | `/orders/checkout` | USER | Place the checkout; returns `razorpay` for an online payment |
| GET | `/orders/checkout/:checkoutId` | USER | One checkout |
| POST | `/orders/checkout/:checkoutId/verify-payment` | USER | Confirm the online payment |
| POST | `/orders/checkout/:checkoutId/retry-payment` | USER | Retry the payment |
| POST | `/orders/checkout/:checkoutId/abandon` | USER | Drop a checkout that wasn't completed |

### Orders

| Method | Path | Auth | |
|---|---|---|---|
| GET | `/orders` | USER | My orders |
| GET | `/orders/:orderId` | USER | One order |
| GET | `/orders/:orderId/route` | USER | Route for the live tracking map |
| GET | `/orders/:orderId/drop-otp` | USER | OTP to give the rider at handover |
| GET | `/orders/:orderId/payments` | USER | Payment attempts for the order |
| PATCH | `/orders/:orderId/cancel` | USER | `{ reason }`, required |
| GET | `/orders/:orderId/shipment/track` | USER | Courier tracking of a Shop order (E7) |
| PATCH | `/orders/:orderId/instructions` | USER | `{ instructions }` for the rider |
| GET | `/orders/:orderId/returns` | USER | Returns on the order |
| POST | `/orders/:orderId/returns` | USER | Request a return |
| GET | `/payments/orders/:orderId/payments` | any | Payment history (order parties only) |
| GET | `/payments/orders/:orderId/transactions` | any | Transactions (order parties only) |
| GET | `/payments/orders/:orderId/refunds` | any | Refunds (order parties only) |
| PATCH | `/orders/:orderId/ratings` | USER | `{ sellerRating, sellerComment?, deliveryPartnerRating?, deliveryPartnerComment?, itemRatings?: [{ itemId, rating, comment? }] }`, ratings 1–5 |

For live tracking, also join the order's socket room (`join-tracking`) and
listen for `order_status_update`, `location-update` and `delivery_drop_otp`.

### Wallet, refunds and cashback

| Method | Path | Auth | |
|---|---|---|---|
| GET | `/user/wallet` | USER | Balance and history |
| POST | `/user/wallet/topup/order` | USER | `{ amount }` → a Razorpay order |
| POST | `/user/wallet/topup/verify` | USER | The Razorpay handler's response; the wallet is credited with what Razorpay actually captured, once |
| GET | `/payments/wallet/balance` | any | Balance only |
| GET | `/payments/wallet/transactions` | any | Transactions |
| GET | `/user/refunds` | USER | Refunds on my orders |
| GET | `/user/cashback` | USER | Cashback earned |

### Coins and spin wheel

| Method | Path | Auth | |
|---|---|---|---|
| GET | `/user/coins/balance` | USER | Promotional coin balance |
| GET | `/user/coins/ledger` | USER | Coin history |
| GET | `/user/coins/expiring` | USER | Coins about to expire |
| GET | `/user/spin/status` | USER | Spin wheel status |
| POST | `/user/spin/play` | USER | Spin the wheel |

### Saved for later and reviews

| Method | Path | Auth | |
|---|---|---|---|
| GET, POST | `/user/saved-for-later` | USER | Per storefront: `mode` is `quick` or `shop` |
| POST | `/user/saved-for-later/:id/move-to-cart` | USER | |
| DELETE | `/user/saved-for-later/:id` | USER | |
| GET | `/user/reviews/` | USER | My reviews |
| GET | `/user/reviews/eligibility/:productId` | USER | May this customer review it? |
| PUT, DELETE | `/user/reviews/products/:productId` | USER | Write, change or delete my review |
| POST, DELETE | `/user/reviews/:reviewId/helpful` | USER | |
| POST | `/user/reviews/:reviewId/report` | USER | |

### Favourites

| Method | Path | Auth |
|---|---|---|
| GET | `/user/favorites` | USER |
| POST / DELETE | `/user/favorites/products/:productId` | USER |
| POST / DELETE | `/user/favorites/sellers/:sellerId` | USER |

### Referrals

| Method | Path | Auth |
|---|---|---|
| GET | `/user/referrals/details` | USER |
| GET | `/user/referrals/stats` | USER |

### Support and safety

| Method | Path | Auth | |
|---|---|---|---|
| POST | `/user/support/ticket` | USER | Raise a ticket |
| GET | `/user/support/my-tickets` | USER | My tickets |
| GET | `/user/safety-emergency-reports` | USER | |
| POST | `/user/safety-emergency-reports` | USER | Report a safety emergency on an order |
| GET | `/chat/conversations` | any | |
| POST | `/chat/conversations` | any | Open a conversation (e.g. with the rider for an order) |
| GET | `/chat/messages` | any | |
| POST | `/chat/messages` | any | |
| PATCH | `/chat/conversations/:conversationId/read` | any | |
| PATCH | `/chat/conversations/:conversationId/status` | any | Change a conversation's status |
| POST | `/ai/chat` | — | Shopping assistant; token optional |
| POST | `/ai/handoff` | — | Record a hand-off from the assistant to support (signed-in customer) |

### Push and inbox

See A6.

## K2. Seller app

### Login and registration

| Method | Path | |
|---|---|---|
| POST | `/auth/seller/request-otp` | `{ phone }` |
| POST | `/auth/seller/verify-otp` | `{ phone, otp, fcmToken?, platform? }` |
| POST | `/seller/register` | **public**. Multipart: store details plus documents, for a phone that came back `needsRegistration: true` |
| POST | `/seller/onboarding-fee/order` | **public**. Razorpay order for the onboarding fee, when the admin charges one |
| POST | `/seller/upload-attachment` | **public**. Single `file` upload used by the registration form |
| POST | `/seller/unregistered` | **public**. "Notify me" lead from a seller who isn't ready to register |

Login outcomes:

- tokens and `user` → signed in
- `needsRegistration: true` → verified phone with no store; go to registration
- 401 *"Your store registration is pending approval."* or *"…has been rejected…"*
  → show the message; the admin approves stores in the admin panel

### Store profile and status

| Method | Path | |
|---|---|---|
| GET | `/seller/current` | The logged-in store |
| GET | `/seller/kyc` | Status and documents (H3) |
| PATCH | `/seller/profile` | Store details. A live store stays live; a changed document (bank, PAN, GST…) is checked on its own: `profileUpdateApprovalStatus` |
| PATCH | `/seller/availability` | Open / close for orders |
| POST | `/seller/reverify` | Resubmit a rejected application for approval |
| POST | `/seller/channels/:channel/apply` | Ask to sell in Quick or Shop |
| GET | `/seller/outlet-timings` | Opening hours |
| PUT | `/seller/outlet-timings` | Replace opening hours |
| DELETE | `/seller/current` | Delete the store account |
| POST | `/seller/profile/profile-image` | Multipart `file` |
| POST | `/seller/profile/cover-images` | Multipart |
| POST | `/seller/profile/menu-image`, `/seller/profile/menu-images` | Catalogue photos (multipart) |
| GET | `/seller/media` | Cover image and gallery |
| POST | `/seller/media/cover-image` | Multipart `file` |
| POST | `/seller/media/gallery` | Multipart `files` (up to 10) |
| DELETE | `/seller/media/gallery` | Remove a gallery image |

### Products

| Method | Path | |
|---|---|---|
| GET | `/seller/menu` | All the store's products, grouped by category |
| POST | `/seller/products` | Create; goes to admin approval |
| PATCH | `/seller/products/:id` | Update; a changed product may go back to approval |
| DELETE | `/seller/products/:id` | |
| PATCH | `/seller/products/stock` | Bulk stock update (below) |
| GET | `/seller/products/low-stock` | Products at or under their threshold |
| GET | `/seller/bulk-upload/template` | XLSX template |
| POST | `/seller/bulk-upload` | Multipart `file`: the filled template (below) |

**Excel upload:** returns `{ success, failed, details: [{ row, item, error }] }`;
`success` counts only rows that were saved. A row whose item name the store
already has updates that product: blank cells keep the current value, variants
are matched by name (else size/colour, else SKU) and keep their stock, photos
and ids, and variants not in the sheet stay. It goes back for approval only if
something customers see changed (price, variants, description, photo, category,
veg mark, preparation time). Optional columns: `Brand`, `MRP`, `GST %`, `SKU`,
and for each variant `MRP`, `SKU`, `Size`, `Colour`. The template has 10
variants; add `Variant 11 Name` and so on for more. Up to 500 items a file.

Product fields accepted on create and update:

| Field | |
|---|---|
| `name` | Required on create, up to 200 characters |
| `price`, `otherPrice` | Selling price, optional strike-through price |
| `mrp` | Printed MRP; `price` may not exceed it |
| `variants` | See below |
| `categoryId` or `categoryName` | A category marked as needing FSSAI (groceries, food) refuses the product unless the store's FSSAI number is on file and not expired |
| `tags` | Search keywords, list or comma string, up to 20 |
| `quickEligible` | `false` for items that can't go by quick delivery (bulky, made to order). Default `true` |
| `description`, `brand`, `packSize`, `sku`, `barcode`, `expiryDate` | |
| `gstRate` | `null` (normal): the category's rate. A number: only this product (C3) |
| `image`, `images` | URLs from an upload |
| `foodType` | `'Veg'`, `'Non-Veg'` or `null` (not applicable) |
| `isAvailable`, `isRecommended`, `preparationTime` | |
| `stockQty`, `lowStockThreshold`, `maxQtyPerOrder` | Leave `stockQty` unset for "not tracked" |

The create and update responses return the product under `data.product`.

**Variants.** Each entry of `variants`:

```json
{
  "attributes": [{ "name": "Size", "value": "M" }, { "name": "Color", "value": "Red" }],
  "price": 399, "mrp": 499, "sku": "TEE-M-RED", "stockQty": 12, "lowStockThreshold": 3,
  "images": ["https://…/red.jpg"], "isActive": true
}
```

- `attributes` can also be an object: `{ "Size": "M", "Color": "Red" }`. `name`
  defaults to the values joined ("M / Red").
- If the category has attributes (`GET /catalog/categories/:id/attributes`),
  only those attributes and their listed values are accepted, respelled as the
  admin wrote them.
- Two variants with the same options are refused. A variant's `price` may not
  exceed its own `mrp`, or the product's when it has none.
- `stockQty: null` (or leaving it out) means the variant shares the product's
  `stockQty`, as pack sizes of one item do. A number counts it separately.
- Send the variant's `_id` back when editing, or it is treated as a new
  variant (and orders that point at the old id can no longer find it).

**Bulk stock:** `PATCH /seller/products/stock` takes an array (or
`{ items: [...] }`) of up to 500 entries:

```json
[{ "itemId": "…", "channel": "quick", "qty": 40, "lowStockThreshold": 5, "maxQtyPerOrder": 6, "isAvailable": true }]
```

`channel` (`quick` or `shop`) is required with `qty` or `lowStockThreshold`; `qty`
is the new count, `null` for not counted. Add `variantId` to set that variant
instead (`qty: null` hands it back to the shared count), or its `isActive`.

It returns per-item `updated` and `failed` lists (`failed` entries carry
`itemId`, `variantId`, `channel` and `reason`), so one bad id doesn't reject
the rest. A product is hidden from customers automatically once nothing on it
can be sold, and comes back on restock unless you switched it off by hand. The
low-stock list includes variants counted on their own (with `variantId`).

### Categories

| Method | Path | |
|---|---|---|
| GET | `/seller/categories` | Global categories plus the store's own |
| POST | `/seller/categories` | Create a store category |
| PATCH | `/seller/categories/:id` | |
| DELETE | `/seller/categories/:id` | |

### Orders

| Method | Path | |
|---|---|---|
| GET | `/seller/orders` | The store's orders (paginated) |
| GET | `/seller/orders/:orderId` | One order |
| PATCH | `/seller/orders/:orderId/status` | `{ orderStatus, note?, reason? }` |
| POST | `/seller/orders/:orderId/resend-notification` | Re-alert riders for an order nobody has accepted |
| POST | `/seller/orders/:orderId/shipment` | Create a shipment for the order |
| GET | `/seller/orders/:orderId/shipment/label/pdf` | **Sopovi label**, 6×4 inch PDF (G1) |
| POST | `/seller/orders/:orderId/shipment/label` | The courier's own label (`{ refresh? }`); never books |
| POST, GET | `/seller/orders/:orderId/invoice` | Make or read the tax invoice (G4) |
| GET | `/seller/orders/:orderId/invoice/pdf` | The invoice as PDF |
| GET | `/seller/orders/:orderId/shipment/track` | Track the shipment |
| GET | `/seller/returns` | Return requests on the store's orders |

`orderStatus` a seller can set: `confirmed` (accept), `preparing`,
`ready_for_pickup`, or `cancelled_by_seller` (reject). The rider moves the
order on from pickup. A Shop order (`fulfilmentMode: "standard"`) goes
`created` → `confirmed` → `preparing`, and rejecting it while `created` needs
`reason`: `out_of_stock`, `size_unavailable`, `cannot_ship` or `other` (with
`note`). See F2.

New orders arrive as a push notification and as the `new_order` socket event
in the store's room. Status changes arrive as `order_status_update`.

### Offers and banners

| Method | Path | |
|---|---|---|
| GET | `/seller/my-offers` | The store's coupons |
| POST | `/seller/my-offers` | Create a coupon for this store |
| PATCH | `/seller/my-offers/:id/status` | Enable / disable |
| DELETE | `/seller/my-offers/:id` | |
| GET | `/seller/banners` | Store page banners |
| POST | `/seller/banners` | Multipart `files`, up to 10 (55 MB in all) |
| PATCH | `/seller/banners/order` | Reorder |
| DELETE | `/seller/banners` | |
| GET | `/seller/app-banners` | Announcements from the admin for the seller app |

### Money

| Method | Path | |
|---|---|---|
| GET | `/seller/finance` | Earnings, commission, settlements. `wallet.payoutDate` and `wallet.lastPayout` (`amount`, `transactionId`, `paidAt`) are the last paid withdrawal; each order has `isSettled` / `settledAt` |
| GET | `/seller/commission-preview` | `?categoryId=&price=&mrp=` → `{ type, value, sellerPrice, commission, customerPrice, youReceive }`. For the product form |
| GET | `/seller/analytics` | Sales dashboard, by order date. Sales are item value, without tax and fees; `totalCustomerPaid` includes them |
| POST | `/seller/withdraw` | Request a payout |
| GET | `/seller/withdrawals` | Payout history |
| GET | `/payments/seller/:sellerId/wallet` | Wallet (own `sellerId` only) |
| GET | `/seller/subscription/overview` | Subscription plan and status |
| GET | `/seller/subscription/invoices` | |
| GET | `/seller/subscription/invoices/:invoiceId` | |
| GET | `/seller/subscription/transactions` | |
| GET | `/seller/subscription-history` | |
| GET | `/settings/seller-subscription` | Plans on offer (public) |

**Commission is added on top of the seller's price.** The seller sends and reads their own
price on products (₹500); customers see and pay ₹550 at 10%. A product is refused with 400
when the customer price would be above its MRP; the message gives the highest price allowed.
On orders, item `price` is the customer price; `sellerPrice` and `commissionAmount` are the
split of one unit. In `finance`: `itemTotal` − `commission` = `netPayout` (before discounts the
seller funds), `sellerSubtotal` is the seller's own total, `returned` is the value of refunded
items. Older orders have no `sellerSubtotal`: their commission was taken
out of the seller's price.

### Support and reviews

| Method | Path | |
|---|---|---|
| GET | `/seller/reviews/` | Reviews of the store's products |
| POST | `/seller/reviews/:reviewId/reply` | Answer a review once: `{ text }` |
| POST | `/seller/reviews/:reviewId/report` | Report a review to the admin |
| GET | `/seller/complaints` | Customer complaints about the store |
| POST | `/seller/support/tickets` | Raise a ticket |
| GET | `/seller/support/tickets` | My tickets |
| POST | `/seller/feedback-experience` | App feedback |

### Push, inbox and chat

See A6. The seller
uses the same `/notifications/*`, `/chat/*` and `/fcm-tokens/*` endpoints as
the other apps.

## K3. Delivery app

### Login and registration

| Method | Path | |
|---|---|---|
| POST | `/auth/delivery/request-otp` | `{ phone }` |
| POST | `/auth/delivery/verify-otp` | `{ phone, otp, fcmToken?, platform? }` |
| GET | `/delivery/registration-fields` | **public**. The sign-up form, as configured by the admin |
| GET | `/delivery/check-vehicle/:number` | **public**. Whether a vehicle number is already registered |
| POST | `/delivery/register` | **public**. Multipart: the registration form plus documents |

Login outcomes:

- tokens and `user` → signed in
- `needsRegistration: true` → verified phone with no rider account; go to sign-up
- `pendingApproval: true` → registered but not approved. When `isRejected` is
  true, show `rejectionReason`; otherwise show `message` and wait for approval

`POST /delivery/reverify` (rider token) puts a rejected application back in
the admin's queue.

### Profile

| Method | Path | |
|---|---|---|
| GET | `/delivery/kyc` | Status and documents (H3) |
| PATCH | `/delivery/profile` | Profile and documents (multipart) |
| PATCH | `/delivery/profile/details` | Profile fields (JSON) |
| POST | `/delivery/profile/photo-base64` | Profile photo as base64 |
| PATCH | `/delivery/profile/bank-details` | Bank / UPI details (multipart, for a UPI QR image) |
| DELETE | `/delivery/profile/account` | Delete the account |

### Going online

`PATCH /delivery/availability` with `{ status, latitude, longitude }`
(`lat`/`lng` are also accepted) takes the rider on or off duty. Only online
riders get offers.

While online, send the position over the socket every few seconds:

```
emit('update-location', { lat, lng, heading?, speed?, accuracy?, orderId? })
```

Include `orderId` during a trip so the customer's tracking map and the seller
see the rider move.

### Trips

Offers arrive as a push notification and the `new_order` socket event. They
expire if nobody accepts them in time, and the order goes to the next rider.

| Method | Path | |
|---|---|---|
| GET | `/delivery/orders/available` | Offers open to this rider |
| GET | `/delivery/orders/current` | The active trip, if any |
| GET | `/delivery/orders/:orderId` | One order |
| GET | `/delivery/orders/:orderId/route` | Route for the map |
| PATCH | `/delivery/orders/:orderId/accept` | Accept an offer |
| PATCH | `/delivery/orders/:orderId/reject` | Decline an offer |
| PATCH | `/delivery/orders/:orderId/reached-pickup` | At the store |
| PATCH | `/delivery/orders/:orderId/confirm-pickup` | Picked up; `{ billImageUrl? }` |
| PATCH | `/delivery/orders/:orderId/reached-drop` | At the customer |
| POST | `/delivery/orders/:orderId/verify-drop-otp` | `{ otp }` from the customer |
| POST | `/delivery/orders/:orderId/delivery-photos` | Multipart `photos`, 1–5 JPEG/PNG; replaces any earlier set. Answers `{ photos: [url] }` |
| PATCH | `/delivery/orders/:orderId/complete` | Delivered |
| PATCH | `/delivery/orders/:orderId/status` | Generic status update |
| PATCH | `/delivery/orders/:orderId/rate-customer` | `{ rating, comment? }`, rating 1–5 |

The usual trip: accept → reached-pickup → confirm-pickup → reached-drop →
verify-drop-otp → delivery-photos → complete.

The photos are on the rider's order as `deliveryState.deliveryPhotos` (URLs that
may start with `/uploads/`: put the site's address in front). Customers and sellers
never receive them. With `REQUIRE_DELIVERY_PHOTO=true` on the server, finishing
without a photo is refused.

Socket events during a trip: `order_ready` (the store has packed it),
`order_claimed` (another rider took the offer), `order_deassigned` (the admin
took the order away) and `order_status_update`. After a reconnect, emit
`resync` and wait for `resync_complete` to get the active trip back.

### Collecting payment at the door

For cash-on-delivery and pay-at-door orders:

| Method | Path | |
|---|---|---|
| GET | `/delivery/orders/:orderId/payment-status` | Whether the order is paid yet |
| POST | `/delivery/orders/:orderId/collect/qr` | Show a Razorpay QR for the customer to pay |
| POST | `/delivery/orders/:orderId/collect/cash` | Switch the order to cash payment |

Cash collected counts against the rider's cash limit (below).

### Wallet, cash and earnings

| Method | Path | |
|---|---|---|
| GET | `/delivery/wallet` | Balance, cash in hand |
| GET | `/delivery/cash-limit` | How much cash the rider may hold before depositing |
| POST | `/delivery/wallet/deposit/order` | Start a cash deposit: a Razorpay order |
| POST | `/delivery/wallet/deposit/verify` | Confirm the deposit payment |
| POST | `/delivery/wallet/withdraw` | Request a payout |
| GET | `/delivery/earnings` | Earnings summary |
| GET | `/delivery/pocket-details` | Earnings breakdown ("pocket") |
| GET | `/delivery/trip-history` | Past trips |
| GET | `/delivery/earning-addons/active` | Active incentive targets |
| GET | `/delivery/referrals/stats` | Referral stats |
| GET | `/payments/delivery/:deliveryPartnerId/wallet` | Wallet (own id only) |

### Safety and support

| Method | Path | |
|---|---|---|
| GET | `/delivery/emergency-help` | Emergency contacts |
| GET | `/delivery/order-emergency-requests` | My emergency requests |
| POST | `/delivery/order-emergency-requests` | Raise one for an order |
| GET | `/delivery/order-emergency-requests/:id` | |
| GET | `/delivery/support-tickets` | |
| POST | `/delivery/support-tickets` | |
| GET | `/delivery/support-tickets/:id` | |

### Push, inbox and chat

See A6. The rider
uses the same `/notifications/*`, `/chat/*` and `/fcm-tokens/*` endpoints as
the other apps.

### Standard (courier) orders

Orders sent by courier never reach a rider, so they never appear in
this app.

---

<a id="part-l"></a>

# Part L. Release order and problem reports

[L1. Release order](#l1-release-order) · [L2. Testing on live](#l2-testing-on-live) · [L3. When something is wrong](#l3-when-something-is-wrong)

## L1. Release order

1. **Customer app first**: the address form (E3) and `paymentMethod` in the bill (D3). Without the address
   check, Shop orders with an old address stop at checkout with an error.
2. **Seller app**: two-step accept, booking and label.
3. **Delivery app**: photos. When all riders have the new version, tell the backend team to make the photo
   compulsory.

Old app versions keep working: no field was removed and no request became invalid because of the changes of
29 and 30 December.

## L2. Testing on live

- **A Shop booking on live is a real Shiprocket parcel.** It costs money and can bring a courier. Book only
  your own test orders, after asking the backend team.
- Before you test online payment, ask the owner if Razorpay is in test mode. Read `payments` from
  `GET /settings/business` for what is switched on.
- Every OTP request sends a real SMS. For a test login, ask the owner.
- Tell the admin before you send a withdrawal from a test store.
- The checklists are at the end of the parts: B10, C4, D9, E12, F15, G6, G7, H7, I9, I10 and J8.

## L3. When something is wrong

Send: app and version, the `ORD-…` number, the time, the request path and body, the HTTP status and the full
JSON answer. For a missing push, say if the app was open, in the background or closed. **Leave out** tokens,
OTPs, passwords and customers' phone numbers.

**How this guide was checked.** The endpoints were compared with the server's route list, and the
rules, limits and messages in the new parts were read from the server code that is live on 30 December. Most
JSON examples come from the backend running locally; long ids and links were shortened.

---

<a id="part-m"></a>

# Part M. Pincodes, delivery choice, cash, pickup code, bulk labels

Built on 31 December 2026. **Ask the backend team if it is live before you build on it.** Nothing here breaks
old app versions as long as the pickup code (M4) stays off.

## M1. Customer: Quick or Shop at my place

`GET /catalog/service-options?pincode=452001&lat=22.7196&lng=75.8577` (token optional; send it when signed in,
because cash can be stopped for one customer)

```json
{
  "pincode": "452001",
  "quick": { "available": true, "etaMinutes": 15, "reason": "" },
  "shop": {
    "available": true, "reason": "", "minDays": 2, "maxDays": 4,
    "fromDate": "2027-01-02", "toDate": "2027-01-04",
    "preference": { "from": "2027-01-02", "to": "2027-01-11" }
  },
  "cod": { "available": false, "message": "Cash on Delivery is not available at this pincode. Please pay online." }
}
```

- Show a Quick card ("In 15 minutes") and a Shop card (`fromDate` to `toDate`). Hide a service whose
  `available` is false; if the customer is in it, show its `reason` and a button to the other one.
- `quick.needsLocation: true` means the server needs `lat` and `lng`. Ask for the location; don't hide Quick.
- Send `pincode` to `/catalog/stores`, `/catalog/stores/nearby`, `/catalog/products`,
  `/catalog/search/products` and `/catalog/search/unified` with `fulfilmentMode`. Stores that don't deliver
  there are then left out.
- Call it again when the address changes. Use the **delivery address** in the cart, not the browsing place.

## M2. Customer: Cash on Delivery

- Offer cash only when `cod.available` is true. Otherwise show it disabled with `cod.message`.
- `POST /orders/calculate` and `POST /orders/checkout/calculate` also return `cod` and `serviceIssue`
  (`{ "message": "…" }` or `null`). When `serviceIssue` is set, show it: the order would be refused.
- Placing the order can fail with status 400 and `data.code`: `COD_NOT_AVAILABLE` or `PINCODE_NOT_SERVED`. Show
  `message`.

## M3. Customer and seller: preferred delivery time (Shop only)

Add to `POST /orders` or `POST /orders/checkout`; both fields are optional:

```json
{ "deliveryPreference": { "date": "2027-01-05", "slot": "evening" } }
```

`date` must be inside `shop.preference`. `slot` is `morning` (9 to 12), `afternoon` (12 to 4) or `evening`
(4 to 8). It is a wish: tell the customer that the courier decides. The order returns `deliveryPreference`;
the seller app shows it on the order.

## M4. Seller and delivery: pickup code (Quick orders)

An admin turns this on. Both apps must support it **before** that.

- **Seller app**: `GET /seller/orders/:id` returns `pickupOtp: { "required": true, "code": "4821" }`. Show the
  code large. `code` is `null` until a rider is assigned and after the pickup. Load the order again when the
  screen opens: the code can change.
- **Delivery app**: `GET /delivery/orders/current`, `GET /delivery/orders/:id` and
  `PATCH /delivery/orders/:id/reached-pickup` return `pickupOtpRequired`. When it is true, ask for 4 digits and
  send them:

```
PATCH /delivery/orders/:id/confirm-pickup
{ "otp": "4821", "billImageUrl": "…" }
```

| `data.code` (status 400) | What to do |
|---|---|
| `PICKUP_OTP_REQUIRED` | Show the code box |
| `PICKUP_OTP_WRONG` | Clear the box, ask again |
| `PICKUP_OTP_NOT_READY` | Ask the store to open the order again; it then has a new code. Also after 5 wrong tries |

This is not the customer's delivery OTP. That one stays as it is.

## M5. Seller: labels and Excel for many orders

| Request | Body | Answer |
|---|---|---|
| `POST /seller/orders/labels/pdf` | `{ "orderIds": ["…"], "layout": "roll" }` | One PDF. `roll`: 6×4 inch, one label a page. `a4`: three on a page. At most 100 orders |
| `POST /seller/orders/export` | `{ "orderIds": ["…"] }` or `{ "from": "2026-12-01", "to": "2026-12-31", "status": "delivered" }` | An `.xlsx` file. At most 2000 orders |

Read both as bytes. Labels: header `X-Label-Count` is the number printed, `X-Label-Skipped` names the rest as
`ORD-1:NOT_BOOKED,ORD-2:LABEL_TEXT_UNSUPPORTED`. `NOT_BOOKED` needs a courier booking first; for
`LABEL_TEXT_UNSUPPORTED` use the courier's own label. Excel: `X-Order-Count`, `X-Order-Truncated`.
