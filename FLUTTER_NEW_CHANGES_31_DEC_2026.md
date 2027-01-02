# Flutter: new changes of 31 December 2026

Only what is **new** in the backend and what each app must change. Everything here is live on
`https://sopovi.com/api/v1`.

| # | Change | Customer app | Seller app | Delivery app |
|---|---|---|---|---|
| [1](#1-cancel-push-to-the-rider) | Push to the rider when a customer cancels | - | - | **Must** |
| [2](#2-a-ringing-offer-is-withdrawn) | A ringing offer stops when the order is cancelled | - | - | **Must** |
| [3](#3-quick-order-not-accepted-in-time) | Push when a Quick order is not accepted in time | **Must** | **Must** | - |
| [4](#4-when-cancel-is-refused) | More cases where cancel is refused | **Must** | **Must** | - |
| [5](#5-new-texts) | New texts | - | Should | Should |
| [6](#6-returns-clean-history) | Return history is safe to show | Should | Should | - |
| [7](#7-pay-again-use-ordergroupid) | Pay again: use `orderGroupId` | **Must** | - | - |
| [8](#8-quick-or-shop-at-a-pincode) | Quick or Shop at a pincode, with delivery time | **Must** | - | - |
| [9](#9-cash-on-delivery-rules) | Cash on Delivery per pincode and customer | **Must** | - | - |
| [10](#10-preferred-delivery-time) | Preferred delivery day and time (Shop) | Should | Should | - |
| [11](#11-pickup-code) | Pickup code for riders (Quick) | - | **Must** | **Must** |
| [12](#12-labels-and-excel-for-many-orders) | Labels and Excel for many orders | - | Should | - |

**Must**: without it the app shows something wrong or blocks the user.

More detail: [FLUTTER_RETURNS_AND_CANCEL.md](FLUTTER_RETURNS_AND_CANCEL.md) for 1 to 7,
[FLUTTER_COMPLETE_GUIDE.md](FLUTTER_COMPLETE_GUIDE.md) Part M for 8 to 12.

**Three basics**

- `fulfilmentMode` is `quick` (rider) or `standard` (Shop, courier).
- An error is `{ "success": false, "message": "…", "data": { "code": "…" } }`. `data.code` is only there where this file
  names it. `message` can be shown to the user.
- Push `data` values are strings. A push can be late or lost: always load the order from the API when the app opens or
  comes to the front.

---

# Cancelling

## 1. Cancel push to the rider

Before, only a socket event was sent, so a closed delivery app did not hear of it. Now a push comes too:

```json
{ "type": "order_status_update", "orderId": "6b36…", "orderMongoId": "6b36…", "orderStatus": "cancelled_by_user" }
```

**Delivery app:** if `orderStatus` starts with `cancelled_` and `orderId` is the current trip:

1. Stop the ringtone and location updates for this trip.
2. Close the trip screen and say "This order was cancelled".
3. Load `GET /delivery/orders/current`.

The socket event `order_status_update` still comes as well. Handling the same order twice must do nothing.

## 2. A ringing offer is withdrawn

When the customer, store or admin cancels while the offer still rings, each rider who has the offer gets:

| | |
|---|---|
| Socket | `order_claimed` → `{ "orderId": "…", "orderMongoId": "…", "claimedBy": "", "reason": "cancelled" }` |
| Push, data only | `{ "type": "order_taken", "orderId": "…", "orderMongoId": "…", "reason": "cancelled" }` |

These are the same two signals as when another rider takes the order. Only `reason` is new.

**Delivery app:** close the offer and stop the ringtone. This must also work in the **background handler**, because the
phone shows nothing by itself for a data-only push.

```dart
/// Call from the socket and from both push handlers.
void onOfferWithdrawn(Map<String, dynamic> data) {
  final id = '${data['orderId'] ?? ''}';
  if (id.isEmpty) return;
  offerQueue.removeWhere((o) => o.id == id);
  if (currentOffer?.id != id) return; // Another offer is on the screen: leave it.
  stopRingtone();
  closeOffer();
  showMessage(data['reason'] == 'cancelled'
      ? 'This order was cancelled'
      : 'Another rider took this order');
}
```

`offerQueue`, `currentOffer`, `stopRingtone`, `closeOffer` and `showMessage` stand for your own code.

## 3. Quick order not accepted in time

The order becomes `cancelled_by_seller`. Before, only a socket event was sent. Now the customer and the seller get a push:

```json
{ "type": "order_status_update", "orderId": "6b36…", "orderMongoId": "6b36…", "orderStatus": "cancelled_by_seller" }
```

| App | Notification | What to do |
|---|---|---|
| Customer | "Order ORD-… was not accepted" / "The store didn't respond in time, so your order was cancelled." and the refund, if any | Open the order, stop the waiting screen |
| Seller | "Order ORD-… cancelled" / "It was not accepted in time." | **Stop the new-order ringtone** for this order, close its alert, reload the list. Do not ring for this push |

## 4. When cancel is refused

All are status `400`. Hide the button in these cases, and still show `message` if the call fails.

| Who | Request | Case | `message` |
|---|---|---|---|
| Customer | `PATCH /orders/:orderId/cancel` | Free replacement order | `This is a free replacement, so it can't be cancelled here. Please contact support.` |
| Seller | `PATCH /seller/orders/:orderId/status` | Free replacement order | `This is a free replacement and can't be cancelled by the store. Please contact support.` |
| Seller | same | Quick order after pickup | `The rider has already picked up this order, so it can't be cancelled. Please contact support.` |

A replacement order has `replacementOf.orderId`. For a normal order it is empty.

```dart
bool isReplacement(Map<String, dynamic> order) =>
    '${(order['replacementOf'] as Map?)?['orderId'] ?? ''}'.isNotEmpty;

/// Seller app, Quick orders: extra checks on top of your present ones.
bool sellerMayCancelQuick(Map<String, dynamic> order) {
  if (isReplacement(order)) return false;
  if ((order['deliveryState'] as Map?)?['pickedUpAt'] != null) return false;
  return !const {'picked_up', 'reached_drop', 'delivered'}.contains(order['orderStatus']);
}
```

## 5. New texts

They come from the backend. If your app has its own copy of these texts, change it.

| Where | Now |
|---|---|
| Seller, customer cancelled (`type: order_cancelled`) | "Order ORD-… cancelled by the customer" / "Stop packing this order. Reason: …" |
| Customer, Quick order delivered | No longer says that returns are easy. **Quick orders cannot be returned**: show no Return button |
| Rider rejects after pickup (`400`) | `This order has already been picked up and cannot be rejected. Please call support.` Show a Call support button |

## 6. Returns: clean history

In `GET /orders/:orderId/returns` and `GET /seller/returns`:

| Field | Now |
|---|---|
| `history[]` | `{ "at", "status", "byRole", "note" }`. `note` is safe to show and is often `""`: hide the line then |
| `history[].byId` | No longer sent |
| `refund.error` | No longer sent. `refund.status: "failed"` still is: show "Your refund is being processed" |
| `reverseShipment` | `null` when a pickup could not be booked. It was an object with `error` before: **check for `null`** |

## 7. Pay again: use `orderGroupId`

The backend did not change here. An older guide was wrong. An order has both:

```json
{ "checkoutId": "6b3628ce57ec3c1e12356415", "orderGroupId": "CHK-MYBEDY0H-YD20" }
```

Use **`orderGroupId`** in these four. With the order's `checkoutId` they give 404 `Checkout not found`.

| Request | For |
|---|---|
| `GET /orders/checkout/<orderGroupId>` | The checkout and its orders |
| `POST /orders/checkout/<orderGroupId>/retry-payment` | Pay again |
| `POST /orders/checkout/<orderGroupId>/verify-payment` | After Razorpay |
| `POST /orders/checkout/<orderGroupId>/abandon` | Remove the unpaid orders |

If `orderGroupId` is `""`, the order was not placed through a checkout: use the single-order calls.

---

# Pincode and delivery

## 8. Quick or Shop at a pincode

`GET /catalog/service-options?pincode=452001&lat=22.7196&lng=75.8577`

The token is optional. Send it when the customer is signed in, because cash can be stopped for one customer.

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

This is the `data` part of the answer.

**Customer app:**

- Show a Quick card ("In 15 minutes") and a Shop card ("2 to 4 January").
- `available: false`: disable the card and show its `reason`.
- `quick.needsLocation: true`: the server needs `lat` and `lng`. Ask for the location, do not hide Quick.
- When Shop is not available, its days, dates and `preference` are `null`.
- Send `pincode` and `fulfilmentMode` also to `/catalog/stores`, `/catalog/stores/nearby`, `/catalog/products`,
  `/catalog/search/products` and `/catalog/search/unified`. Stores that do not deliver there are then left out.
- An empty list can mean "not delivered here". Then show the `reason` from this call, not only "No products".
- In the cart use the pincode of the **delivery address**, and call again when the address changes.

**Placing the order** (`POST /orders`, `POST /orders/checkout`) can fail with `400` and `data.code`
`PINCODE_NOT_SERVED`:

| `message` | What to offer |
|---|---|
| `Quick delivery is not available at this pincode.` | Change to Shop, or another address |
| `Delivery is not available at this pincode.` | Another address |
| `This store does not deliver to this pincode.` | Another address |
| `One of the stores in your cart does not deliver to this pincode.` | Another address, or remove that store's items |
| `Add the pincode to your delivery address.` | Edit the address |

To know it earlier, use the price quote. `POST /orders/calculate` and `POST /orders/checkout/calculate` now also return:

```json
{ "serviceIssue": { "message": "This store does not deliver to this pincode." }, "cod": { "available": true, "message": "" } }
```

`serviceIssue` is `null` when all is fine. When it is set, show the message and **disable Place order**.

## 9. Cash on Delivery rules

- Offer cash only when `cod.available` is true (from the quote). Otherwise show it disabled, with `cod.message`.
- Placing a cash order can fail with `400`, `data.code` = `COD_NOT_AVAILABLE`. Show `message`, load the quote again and let
  the customer pay online.
- Cash is now possible in the cart checkout (`POST /orders/checkout`, `"paymentMethod": "cash"`), when `cod.available` is true.

## 10. Preferred delivery time

Only Shop. Add it to `POST /orders` or `POST /orders/checkout`. Both fields are optional:

```json
{ "deliveryPreference": { "date": "2027-01-05", "slot": "evening" } }
```

| `slot` | Show |
|---|---|
| `morning` | Morning (9 AM - 12 PM) |
| `afternoon` | Afternoon (12 - 4 PM) |
| `evening` | Evening (4 - 8 PM) |
| `any`, or left out | Any time |

- Let the customer pick a date from `shop.preference.from` to `shop.preference.to`.
- Send the date as `YYYY-MM-DD`. A wrong date or slot gives `400` with a `message`.
- Say: "We'll share this with the courier. The day can change." It is a wish, not a promise.
- For Quick it is ignored.
- **Seller app:** show `deliveryPreference` on the order when it is there.

---

# Pickup and seller tools

## 11. Pickup code

Quick orders only. The store shows a 4-digit code, and the rider types it to confirm the pickup.

> It is **off** until an admin turns it on. Release both apps first: a delivery app without the code box cannot
> confirm a pickup once it is on.

**Seller app:** `GET /seller/orders/:orderId` returns:

```json
{ "pickupOtp": { "required": true, "code": "4821" } }
```

- `required: false`: show nothing.
- `code: null`: "The code appears when a rider is assigned". It is also `null` after the pickup.
- Load the order each time the screen opens, and give it a Refresh button: the code changes after 5 wrong tries.

**Delivery app:** `GET /delivery/orders/current`, `GET /delivery/orders/:orderId` and
`PATCH /delivery/orders/:orderId/reached-pickup` return `pickupOtpRequired`. When it is true, show a box for 4 digits:

```
PATCH /delivery/orders/:orderId/confirm-pickup
{ "otp": "4821", "billImageUrl": "https://…" }
```

| `data.code` (`400`) | What to do |
|---|---|
| `PICKUP_OTP_REQUIRED` | Show the code box |
| `PICKUP_OTP_WRONG` | Clear the box, ask again |
| `PICKUP_OTP_NOT_READY` | "Ask the store to open the order again", then ask for the new code |

Show the box on `PICKUP_OTP_REQUIRED` even if `pickupOtpRequired` was false: the admin can turn it on during a trip.
This is **not** the customer's delivery OTP. That one is unchanged.

## 12. Labels and Excel for many orders

**Seller app**, with `Authorization: Bearer <token>`:

| Request | Body | Answer |
|---|---|---|
| `POST /seller/orders/labels/pdf` | `{ "orderIds": ["…"], "layout": "roll" }` | One PDF. `roll`: 6×4 inch, one label a page. `a4`: three on a page. At most 100 orders |
| `POST /seller/orders/export` | `{ "orderIds": ["…"] }` or `{ "from": "2026-12-01", "to": "2026-12-31", "status": "delivered" }` | An `.xlsx` file. At most 2000 orders |

Read them as **bytes**. An error is JSON as usual, so check the status first.

| Header | Meaning |
|---|---|
| `X-Label-Count` | Labels in the PDF |
| `X-Label-Skipped` | The rest: `ORD-1:NOT_BOOKED,ORD-2:LABEL_TEXT_UNSUPPORTED`. Tell the seller which ones |
| `X-Order-Count` | Orders in the Excel file |
| `X-Order-Truncated` | `1`: there were more than 2000. Ask for a shorter period |

If none of the orders has a booked courier: `400`, `data.code` = `NO_LABELS`.

```dart
Future<Uint8List> downloadLabels(Dio dio, List<String> ids) async {
  final res = await dio.post<List<int>>(
    '/seller/orders/labels/pdf',
    data: {'orderIds': ids, 'layout': 'roll'},
    options: Options(responseType: ResponseType.bytes, validateStatus: (_) => true),
  );
  final body = Uint8List.fromList(res.data ?? const []);
  if (res.statusCode == 200) return body;
  String message = 'Could not make the labels';
  try {
    message = (jsonDecode(utf8.decode(body)) as Map)['message'] as String? ?? message;
  } catch (_) {}
  throw Exception(message);
}
```

---

# Test list

**Customer app**

- [ ] Quick order, store does not accept: push arrives with the app closed, order shows cancelled
- [ ] Free replacement order: no Cancel button
- [ ] Quick order delivered: no Return button
- [ ] Unpaid cart order: Pay again and Remove work
- [ ] Return without a pickup (`reverseShipment: null`): the screen opens
- [ ] Pincode without Quick: card disabled with the reason
- [ ] Address with a pincode that is not served: message in the cart, Place order disabled
- [ ] Cash not allowed: shown disabled with the message
- [ ] Shop order with a preferred day and time

**Seller app**

- [ ] Customer cancels: "cancelled by the customer" push, no ringtone
- [ ] Quick order not accepted in time: ringtone stops, push arrives
- [ ] Quick order after pickup, and replacement order: no Cancel button
- [ ] Pickup code on: code shows after a rider is assigned, new code after 5 wrong tries
- [ ] Labels for three orders, one without a courier: PDF opens, the skipped order is named
- [ ] Excel for a date range opens

**Delivery app**

- [ ] Customer cancels during the trip, app closed: push arrives, trip is gone
- [ ] Order cancelled while the offer rings, app open **and** closed: ringtone stops
- [ ] Two offers waiting, one is cancelled: only that one goes away
- [ ] Reject after pickup: "Please call support"
- [ ] Pickup code on: box shows, wrong code, right code
- [ ] Pickup code off: pickup works as before
