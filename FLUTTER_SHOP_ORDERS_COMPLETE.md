# Flutter guide: Shop orders from start to end (complete)

**29 Dec 2026.** Everything the customer app and the seller app need for a **Shop** order, in one
file: address, order, courier booking, label, tracking, cancelled parcels, notices and returns.
You do not need the older courier guides for this.

| App | Work |
|---|---|
| Customer app | Sections 3, 7, 8, 9, 10 |
| Seller app | Sections 4, 5, 6, 8, 9 |
| Delivery app | **None.** Riders only carry Quick orders |

> **Everything in this guide is on live since 29 Dec 2026** (`https://sopovi.com/api/v1`). Parts marked
> **[NEW]** were added that day, so the apps do not have them yet. Staging was not updated.

> **Careful when testing.** Live books **real** Shiprocket parcels: each booking costs money and can
> bring a courier to the store. Book only your own test orders, and only after asking the backend
> team.

### The short version

1. Customer: PIN code, full address and a valid phone are required for a Shop order.
2. Seller: accept, then **Book courier**, then print the label. Booking sets `ready_for_pickup`.
3. A parcel exists only when `shipment?.awb` is not empty. Check that before anything else.
4. Customer: tracking screen with a timeline from the new tracking endpoint. **[NEW]**
5. Seller: when `awb` is empty and `cancelledAwb` is filled, show "Courier cancelled, book again". **[NEW]**
6. Treat an unknown `shipment.status` as "In progress". Never crash on it.

---

## 1. The flow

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
| `shipment.status` | What the courier said last. Only for text and icons | Section 8 |

---

## 2. For all requests

- Base URL `https://sopovi.com/api/v1`, header `Authorization: Bearer <token>`. More in
  [API_CONVENTIONS.md](API_CONVENTIONS.md).
- `:orderId` can be the order's `_id` or its `ORD-…` number.
- This guide is only for orders with `fulfilmentMode: "standard"` (Shop). For `quick`, hide
  everything about couriers.
- Times are UTC. Convert with `.toLocal()`.
- An AWB is text, not a number.

Every error looks like this. `data` is there only where this guide says so:

```json
{ "success": false, "message": "Text to show", "error": "Text to show" }
```

Show `message` as it is. There is no error code.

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

  /// Wrong address fields (section 3); empty for every other error.
  List<String> get missing {
    final m = data?['missing'];
    return m is List ? m.whereType<String>().toList() : const [];
  }
}
```

---

## 3. Customer app: before and while ordering

### 3.1 Delivery dates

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

### 3.2 The address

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

### 3.3 Price quote

`POST /orders/calculate` and `POST /orders/checkout/calculate` answer 200 with the prices and
`addressIssue`: `null`, or

```json
{ "message": "Complete your delivery address for a Shop order. Missing or wrong: pincode.", "missing": ["pincode"] }
```

Show `message` above the Pay button with "Edit address", and turn Pay off. Send the full address
in `deliveryAddress`, else nothing is checked. `null` is not a promise: handle 3.4 too.

### 3.4 Place the order

`POST /orders` (one store) or `POST /orders/checkout` (several), with
`"fulfilmentMode": "standard"`. Full bodies: [USER_APP_API.md](USER_APP_API.md). Paying online
and its discount: [FLUTTER_ONLINE_OFFER.md](FLUTTER_ONLINE_OFFER.md).

| 400 message | Do |
|---|---|
| `Complete your delivery address for a Shop order. Missing or wrong: …` | Open the address form. `data.missing` holds `pincode` (your field `zipCode`), `street`, `city`, `state`, `phone` |
| `Street required`, `City required`, `State required` | The same, but without `data` |
| `Delivery is not available at this pincode.` | Ask for another address. Keep the cart |
| `Cash on Delivery is not available at this pincode. Please pay online.` | Open the payment choice |

---

## 4. Seller app: accept, book, print

### 4.1 Accept or reject

`PATCH /seller/orders/:orderId/status`

| Body | When |
|---|---|
| `{ "orderStatus": "confirmed" }` | Accept |
| `{ "orderStatus": "preparing" }` | Packing started |
| `{ "orderStatus": "cancelled_by_seller", "reason": "out_of_stock" }` | Reject. `reason` is `out_of_stock`, `size_unavailable`, `cannot_ship` or `other` |

Never send `ready_for_pickup`, `picked_up` or `delivered` for a Shop order. Booking and the courier
set them.

### 4.2 Book the courier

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

### 4.3 Label

Show **Print label** whenever `shipment.awb` is there, also when `labelUrl` is empty.

`POST /seller/orders/:orderId/shipment/label`. No body: the saved label, or a new one if it is
missing. `{ "refresh": true }`: a new link, when the saved one does not open. It never books
anything and costs nothing.

```json
{ "success": true, "message": "Label ready", "data": { "awb": "14123456789012", "labelUrl": "https://…/label.pdf" } }
```

| Status | Message | Do |
|---|---|---|
| 400 | `No courier shipment generated for this order yet` | Hide the button |
| 400 | `This shipment was cancelled. Book the courier again.` | Reload the order, show Book |
| 400 | `The label is not ready yet. Please try again in a minute.` | Let the seller try again |
| 502 | `The courier service is not answering. Please try again.` | Let the seller try again |

The label has the customer's address and phone: keep its link out of logs and analytics.

### 4.4 Cancelling after booking

Nobody can cancel the order while `awb` is filled. The seller gets 400
`A courier is already booked for this order. Cancel the shipment first.` (the customer's text is in
section 10). Only an admin can cancel the parcel. After that `awb` is empty and the order can be booked again or cancelled.

---

## 5. Seller app: tracking

`GET /seller/orders/:orderId/shipment/track`

**[NEW]** It also fills `etd`, and opening it moves the order on at once instead of within 30 minutes.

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

---

## 6. Seller app: parcel cancelled or changed in the Shiprocket panel **[NEW]**

### 6.1 The parcel was cancelled in the Shiprocket panel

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

### 6.2 The courier was changed in the panel

Same order, still booked, but `awb` and `courierName` are new and `cancelledAwb` is the old number.
`labelUrl` is `""` until the new label is ready, at most about 30 minutes. To get it now, call
`POST /seller/orders/:orderId/shipment/label`.

Show: "Courier changed. Print the new label." Do not book again.

---

## 7. Customer app: tracking screen **[NEW]**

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
| `shipment.status` | No | Section 8. `manifested` just after booking |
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

---

## 8. All values of `shipment.status`

Go through the table from top to bottom. The first match wins.

| Check | Customer app | Seller app |
|---|---|---|
| `orderStatus` is `delivered` | Delivered | Delivered |
| `orderStatus` starts with `cancelled` | Cancelled | Cancelled |
| `shipment?.awb` is empty | Text for `orderStatus` | Section 6.1 |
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

- **[NEW]** `lost`, `damaged` and `destroyed` also move the order to `picked_up`, and hub scans count as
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

---

## 9. Push and socket

"Packed" and "shipped" existed before. **[NEW]**: all other courier notices below.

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
| `shipment_cancelled` | `awb` = the **old** number | Order ORD-…: courier cancelled | Order screen, section 6.1 |
| `shipment_changed` | `awb` = the **new** number | Order ORD-…: courier changed | Order screen, section 6.2 |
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

---

## 10. Customer app: cancel and return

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

---

## 11. Dart for tracking and status texts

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

---

## 12. Checklist

**Shiprocket bookings on live are real, cost money and bring a courier to the store.** Do cases
marked **R** only together with the backend team, with your own test order. Test the others with
sample JSON from this guide.

Numbers 1 to 8 worked before; from 9 on they test the **[NEW]** parts.

| # | App | Do | Expect |
|---|---|---|---|
| 1 | Customer | Order with PIN `45201` | 400 naming `pincode`, form opens, cart stays |
| 2 | Customer | Order from a saved address without PIN | The same |
| 3 | Seller | Book before accepting | 400 `Accept the order before booking a courier.` |
| 4 | Seller | Book with weight `10`, then with only `length` | 400 with the reason, both times |
| 5 | Seller | **R** Book with 700 g, then press Book again | `awb`, label, `ready_for_pickup`; the second answer has the **same** `awb` |
| 6 | Seller | **R** Print the label, then again with `refresh` | PDF opens, right name, address and cash amount |
| 7 | Customer | **R** Cancel after booking | 400 `This order is already with the courier…` |
| 8 | Both | A Quick order | No courier button, no parcel text |
| 9 | Customer | Open tracking before booking | 200, `shipment: null`, text "Packed" or "Accepted" |
| 10 | Customer | **R** Open tracking just after booking | Number, courier, no scans, no crash |
| 11 | Customer | JSON with two events | Newest on top, Indian time (09:00Z shows as 2:30 PM) |
| 12 | Customer | `etd: null`, `location: ""`, `at: null` | Lines hidden, no "null" on screen |
| 13 | Customer | `refreshed: false` | Last status stays, small notice, no error page |
| 14 | Customer | Another customer's order id | 404, back to the list |
| 15 | Customer | Every status in section 8, plus `"abc"` and `null` | Right text, no crash |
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
  cancel. That is why section 6.1 is a must.
- A seller app that keeps an old label in memory may print the dead one after a cancel.

---

## 13. Answers to your request of 29 Dec 2026

**Live since:** 29 Dec 2026.

| Your point | Answer |
|---|---|
| 1. Panel cancel frees the order | Done |
| 2. All Shiprocket statuses | Done |
| 3. Times in Indian time | Done. Live was already right, because the server runs on Indian time; now it no longer depends on that |
| 4. Valid phone when booking | The check was already on live. New: a wrong account number no longer hides a good number in the address |
| 5. Webhook | The address is ready but **not switched on**: a token must still be set on the server and in the Shiprocket panel. Until then parcels are checked every 30 minutes. Nothing for the apps |
| 6. Save the status when an app asks | Done. The customer's endpoint did not exist before |
| 7. Notices for each step | Done |
| 8. Pickup address per store | Already on live |

**What Shiprocket really answers for a cancelled number:** tracking has an **empty** status and only
the text `Ohh! This AWB has been cancelled.` The order endpoint says `CANCELED`. The backend reads
both.

**Not tried yet on a real active parcel:** a panel cancel and a courier change. The reading of a
cancelled number was checked against a real cancelled parcel; the rest with a simulated Shiprocket.

---

## 14. When you report a problem

Send: the `ORD-…` number, the app and version, the time, the request path, and the full JSON answer.
For a missing push, also say whether the app was open, in the background or closed. Leave out
tokens and customer phone numbers.
