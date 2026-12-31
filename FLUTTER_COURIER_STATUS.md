# Flutter guide: courier status, tracking and cancelled parcels (Shop orders)

**29 Dec 2026.** How the apps follow a parcel after it is booked with Shiprocket, and what they
must do when that parcel is cancelled or changed in the Shiprocket panel.

> **Status: built and tested, NOT on live yet.** Until the backend team says it is released,
> `GET /orders/:orderId/shipment/track` answers 404 (an HTML page) on live, and none of the new notices below
> are sent. You can build now. Section 10 shows how to tell that it is released.

| App | Work |
|---|---|
| Customer app | **Must:** tracking screen (section 3), status texts (section 5). **Should:** notices (section 6) |
| Seller app | **Must:** cancelled parcel and changed courier (section 4), status texts (section 5), notices (section 6) |
| Delivery app | **None.** Riders only carry Quick orders |

This applies only to orders with `fulfilmentMode: "standard"`.

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) first for the base URL, tokens and sockets. All paths
are under `/api/v1`. `:orderId` can be the order's `_id` or its `ORD-…` number.

**This guide replaces** these parts of [FLUTTER_SHOP_COURIER.md](FLUTTER_SHOP_COURIER.md):
section 4 where it says that tracking does not change the order, and in section 6 "There is no
separate tracking endpoint for customers", the status text table and "Which updates reach the app".
Booking, labels and returns there still apply.

**The short version**

1. Customer app: call the new tracking endpoint and show `events` as a timeline.
2. A parcel exists only when `shipment?.awb` is not empty. Check that **before** anything else.
3. Seller app: when `awb` is empty and `cancelledAwb` is filled, show "Courier cancelled, book
   again" and the Book button.
4. Handle the push types `shipment_cancelled` and `shipment_changed` in the seller app.
5. Treat an unknown `shipment.status` as "In progress". Never crash on it.

---

## 1. What changes

| # | Before | After the release |
|---|---|---|
| 1 | A parcel cancelled in the Shiprocket panel blocked the order: Book gave the dead number, nobody could cancel | The order is freed; it can be booked again or cancelled |
| 2 | Changing the courier in the panel left the old number on the order | The order gets the new number and a new label |
| 3 | No tracking endpoint for customers | `GET /orders/:orderId/shipment/track` |
| 4 | Opening the seller's tracking screen did not change the order | The answer is saved, and the order moves on at once |
| 5 | Notices for "packed" and "shipped" only | Also out for delivery, failed attempt, going back, problem, cancelled, courier changed |
| 6 | Lost, damaged and hub scans were not understood | They have their own status |
| 7 | `etd` was almost always `null` | Filled when Shiprocket gives a date |

The booking, label, cancel and return requests do not change.

---

## 2. The flow

```mermaid
sequenceDiagram
    participant C as Customer app
    participant B as Sopovi backend
    participant S as Seller app
    participant R as Shiprocket
    S->>B: POST /seller/orders/:id/shipment (book)
    B->>R: Create order, get tracking number
    B-->>S: shipment with awb
    B-->>C: Push "Your order is packed"
    loop Every 30 minutes, or when an app opens tracking
        B->>R: Where is the parcel?
        R-->>B: Status and scans
        B-->>C: Push once per step
    end
    alt Parcel cancelled in the Shiprocket panel
        B->>B: awb is removed, order stays ready_for_pickup
        B-->>S: Push shipment_cancelled
        S->>B: Book again, or cancel the order
    else Courier changed in the panel
        B->>B: awb is replaced
        B-->>S: Push shipment_changed (print the new label)
    end
```

### Two statuses, do not mix them up

| Field | What it is | Values |
|---|---|---|
| `orderStatus` | Where the order is in Sopovi. Decides which buttons to show | `created`, `confirmed`, `preparing`, `ready_for_pickup`, `picked_up`, `delivered`, `cancelled_by_…` |
| `shipment.status` | What the courier said last. Only for text and icons | Section 5 |

---

## 3. Customer app: tracking screen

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
| `shipment.status` | No | Section 5. `manifested` just after booking |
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

---

## 4. Seller app

### 4.1 Tracking

`GET /seller/orders/:orderId/shipment/track`. The path and shape are as before; `etd` is new.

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

### 4.2 The parcel was cancelled in the Shiprocket panel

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

### 4.3 The courier was changed in the panel

Same order, still booked, but `awb` and `courierName` are new and `cancelledAwb` is the old number.
`labelUrl` is `""` until the new label is ready, at most about 30 minutes. To get it now, call
`POST /seller/orders/:orderId/shipment/label`.

Show: "Courier changed. Print the new label." Do not book again.

---

## 5. All values of `shipment.status`

Go through the table from top to bottom. The first match wins.

| Check | Customer app | Seller app |
|---|---|---|
| `orderStatus` is `delivered` | Delivered | Delivered |
| `orderStatus` starts with `cancelled` | Cancelled | Cancelled |
| `shipment?.awb` is empty | Text for `orderStatus` | Section 4.2 |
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

## 6. Push and socket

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
| `shipment_cancelled` | `awb` = the **old** number | Order ORD-…: courier cancelled | Order screen, section 4.2 |
| `shipment_changed` | `awb` = the **new** number | Order ORD-…: courier changed | Order screen, section 4.3 |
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

## 7. Dart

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

## 8. If the current apps are not updated

- Nothing breaks: no request changed and no field was removed.
- Customers see the new pushes, but no timeline.
- A seller app that shows Book only when `shipment` is `null` will **not** offer it after a panel
  cancel. That is why section 4.2 is a must.
- A seller app that keeps an old label in memory may print the dead one after a cancel.

---

## 9. Checklist

**Shiprocket bookings on live are real, cost money and bring a courier to the store.** Do cases
marked **R** only together with the backend team, with your own test order. Test the others with
sample JSON from this guide.

| # | App | Do | Expect |
|---|---|---|---|
| 1 | Customer | Open tracking before booking | 200, `shipment: null`, text "Packed" or "Accepted" |
| 2 | Customer | **R** Open tracking just after booking | Number, courier, no scans, no crash |
| 3 | Customer | JSON with two events | Newest on top, Indian time (09:00Z shows as 2:30 PM) |
| 4 | Customer | `etd: null`, `location: ""`, `at: null` | Lines hidden, no "null" on screen |
| 5 | Customer | `refreshed: false` | Last status stays, small notice, no error page |
| 6 | Customer | Another customer's order id | 404, back to the list |
| 7 | Customer | Every status in section 5, plus `"abc"` and `null` | Right text, no crash |
| 8 | Customer | Tap an "out for delivery" push, app closed | That order's tracking opens |
| 9 | Seller | **R** Book, then cancel in the Shiprocket panel, then open tracking (wait 2 minutes if it was just open) | Parcel gone, "Courier cancelled", Book button back |
| 10 | Seller | **R** Same, but only wait about 30 minutes | Push `shipment_cancelled`, no new-order ringtone |
| 11 | Seller | **R** Book again after 9 | A different `awb`, and its label |
| 12 | Both | **R** Cancel the order after 9 instead | Works for the seller and for the customer |
| 13 | Seller | `awb: null`, `status: null`, `cancelledAwb` filled | Same screen as in 9 |
| 14 | Seller | `awb` **and** `cancelledAwb` filled | Shown as booked |
| 15 | Seller | **R** Change the courier in the panel | Push `shipment_changed`, new number, new label |

---

## 10. Answers to your request of 29 Dec 2026

**How to tell that it is released:** call `GET /orders/:orderId/shipment/track` with your own Shop
order and token. Before the release the answer is 404 with an **HTML** page `Cannot GET …`, not JSON.
After it you get 200 with JSON, also when nothing is booked yet.

| Your point | Answer |
|---|---|
| 1. Panel cancel frees the order | Done, not released yet |
| 2. All Shiprocket statuses | Done, not released yet |
| 3. Times in Indian time | Done, not released yet. Live was already right, because the server runs on Indian time |
| 4. Valid phone when booking | The check was already on live. New: a wrong account number no longer hides a good number in the address |
| 5. Webhook | Done, not released yet. It also needs an address and a token set in the Shiprocket panel; until then parcels are checked every 30 minutes. Nothing for the apps |
| 6. Save the status when an app asks | Done, not released yet. The customer's endpoint did not exist on live, so it is new |
| 7. Notices for each step | Done, not released yet |
| 8. Pickup address per store | Already on live |

**What Shiprocket really answers for a cancelled number:** tracking has an **empty** status and only
the text `Ohh! This AWB has been cancelled.` The order endpoint says `CANCELED`. The backend reads
both.

**Not tried yet on a real active parcel:** a panel cancel and a courier change. The reading of a
cancelled number was checked against a real cancelled parcel; the rest with a simulated Shiprocket.

---

## 11. When you report a problem

Send: the `ORD-…` number, the app and version, the time, the request path, and the full JSON answer.
For a missing push, also say whether the app was open, in the background or closed. Leave out
tokens and customer phone numbers.
