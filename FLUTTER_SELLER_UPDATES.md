# Flutter integration: seller app updates (22 December 2026)

What changed in the seller backend, and what the **seller app** has to do about
it. The customer app and the delivery app do not change.

Everything here is **live** on `https://sopovi.com/api/v1`.
Staging does not have it yet.

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) first for tokens, headers and the
response envelope. Every path below is under `/api/v1` and needs the seller's
access token (`Authorization: Bearer <token>`), except `/seller/register`.

## Contents

1. [What to do, in order](#1-what-to-do-in-order)
2. [Shop orders: accept and reject](#2-shop-orders-accept-and-reject)
3. [Live orders list](#3-live-orders-list)
4. [Withdraw](#4-withdraw)
5. [Payouts: last payment and settled orders](#5-payouts-last-payment-and-settled-orders)
6. [Analytics](#6-analytics)
7. [Order search](#7-order-search)
8. [Stock update](#8-stock-update)
9. [Low stock notification](#9-low-stock-notification)
10. [Photo uploads](#10-photo-uploads)
11. [Excel upload](#11-excel-upload)
12. [Product weight](#12-product-weight)
13. [Editing store details](#13-editing-store-details)
14. [Dart code](#14-dart-code)
15. [Test checklist](#15-test-checklist)
16. [Commission on top of the price](#16-commission-on-top-of-the-price)

---

## 1. What to do, in order

| Priority | Task | If you skip it |
|---|---|---|
| **Must** | Shop orders: accept in two steps, send a reason code on reject (2) | Accept and reject both fail with 400 |
| **Must** | Load unfinished orders on their own, all pages (3) | Old pending orders disappear once newer orders fill the page |
| **Must** | Withdraw: show the server's message, refresh the balance (4) | The seller taps Withdraw and nothing seems to happen |
| **Must** | Weight field on the product form (12) | The courier is booked at a guessed weight, 500 g at worst |
| Should | Show last payout and settled orders (5) | The seller cannot see which orders were paid |
| Should | Analytics labels (6) | The sales figure is lower than before and the seller asks why |
| Should | Search hint, stock errors, `/stock` route (7, 8, 9) | Small gaps |
| Should | Photo limits and messages (10) | Confusing upload errors |
| Should | "Pending" on the edited section only (13) | The app says the store is under review when it is live |
| **Must** | Product form: show the customer price (16) | The seller does not know what customers will pay |
| Optional | Excel upload screen (11) | Only if the app has bulk upload |

No field was removed. One number changed meaning: `totalSales` in analytics
(section 6).

---

## 2. Shop orders: accept and reject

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

A new-order push may not say which channel it is for. If the app does not know
`fulfilmentMode`, load the order (`GET /seller/orders/:orderId`) before showing
Accept / Reject.

---

## 3. Live orders list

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

---

## 4. Withdraw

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

---

## 5. Payouts: last payment and settled orders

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

---

## 6. Analytics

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

---

## 7. Order search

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

---

## 8. Stock update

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

---

## 9. Low stock notification

The push data now carries a link. All values are strings:

```json
{ "type": "low_stock", "link": "/stock", "channel": "quick", "productId": "…", "variantId": "", "stock": "2" }
```

On tap, open the app's stock screen, on the `channel` tab, at `productId` if you
can. Handle `/stock` in the app's router.

The seller gets it once when the count reaches the limit; it is sent again only
after a restock.

> **Not arriving yet:** the live server has no Firebase key at the moment, so no
> push is delivered at all. Build it now and test it once the key is added.
> Until then the low-stock screen can use `GET /seller/products/low-stock`.

---

## 10. Photo uploads

Multipart. The field name for lists is `files`, repeated.

| Endpoint | Photos in one request | Kept in all |
|---|---|---|
| `POST /seller/media/gallery` | 10 (was 5) | 10 |
| `POST /seller/banners` | 10 (was 5) | 10 |
| `POST /seller/profile/cover-images`, `/seller/profile/menu-images` | 20 (was 5) | 20 |
| `POST /seller/register` | All its photos together (was 5) | – |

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

A live store stays live when it changes photos (see section 13). For everyday
banner changes use `/seller/banners`.

---

## 11. Excel upload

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
- **New:** `Brand`, `MRP`, `GST %`, `SKU`.
- `Sell in Quick (Yes/No)`, `Sell in Shop (Yes/No)`, `Quick stock`, `Shop stock`.
- **10 variants** (was 3), each with `Name`, `Price`, and new `MRP`, `SKU`,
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

---

## 12. Product weight

Not new, but **no product on live has a weight yet**. Couriers charge by
weight, so the app needs this field.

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

---

## 13. Editing store details

**Before:** saving bank, UPI, name, email, PAN, GST or photos took the whole store
off the site until an admin approved it again.
**Now:** a live store **stays live** (`status` stays `approved`). Name, contact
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

---

## 14. Dart code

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

---

## 15. Test checklist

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

---

## 16. Commission on top of the price

New on 22 Dec 2026 (works on live once the owner releases it). Commission is **added to** the
seller's price instead of being taken out of it.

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
