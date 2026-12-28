# Flutter guide: Shop orders by courier (Shiprocket)

**28 Dec 2026.** How a Shop order travels from checkout to delivery, what the customer and
seller apps must call and show, and a test checklist.

| App | Work |
|---|---|
| Seller app | Accept, book the courier, show the label and tracking (sections 3 and 4) |
| Customer app | Show delivery dates, courier and status; cancel and return rules (sections 5 and 6) |
| Delivery app | **None.** Riders only carry Quick orders |

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) for the base URL, tokens and token refresh.
All paths are under `/api/v1`. `:orderId` can be the order's `_id` or its `ORD-…` number.

**The app never talks to Shiprocket.** It has no Shiprocket login or key. The backend does all
of that; the app only calls the Sopovi endpoints below.

> **Before testing: which courier is on?**
> As of 28 Dec 2026 live uses the **test courier**: bookings are fake, cost nothing, and nobody
> collects the parcel. Once real booking is switched on, every booking is **real and charges
> the Shiprocket wallet**. Ask the backend team which one is on before you press Book, and use
> only your own test orders: booking also sends the customer a push.
>
> The booking response shows which it was: `courierName: "MockExpress"` is the test courier.
> `provider: "shiprocket"` is real; if you get that by accident, ask an admin to cancel it.

> **New in the backend code, not on live yet** (28 Dec 2026). Marked **[new]** below: the label
> endpoint, saved weight and size, the address and pincode checks at checkout, and the "shipped"
> notice. Until the backend team says it is released, live still behaves the old way: the label
> endpoint answers 404 and an address without a PIN is accepted.

---

## 1. The whole flow

```mermaid
sequenceDiagram
    participant C as Customer app
    participant B as Sopovi backend
    participant S as Seller app
    participant R as Shiprocket
    C->>B: Place order (fulfilmentMode: standard)
    B-->>S: New order (created)
    S->>B: confirmed, then preparing
    S->>B: POST /seller/orders/:id/shipment
    B->>R: Create order, get AWB, ask for pickup, get label
    R-->>B: AWB, courier name, label PDF
    B-->>S: shipment (order is ready_for_pickup)
    B-->>C: Push "Your order is packed"
    Note over S,R: Seller sticks the label on; courier collects
    loop About every 30 minutes
        B->>R: Where is it?
        R-->>B: Courier status
    end
    B-->>C: Order becomes picked_up, later delivered
```

### Two different statuses

Do not mix these up:

- `orderStatus`: where the order is in Sopovi. Use it for tabs and buttons.
- `shipment.status`: what the courier last said. Use it for the detailed tracking line.

| What happened | `orderStatus` | `shipment.status` |
|---|---|---|
| Order placed | `created` | `shipment` is empty |
| Seller accepted | `confirmed`, then `preparing` | empty |
| Courier booked | `ready_for_pickup` | **missing** until the first tracking check |
| Pickup scheduled | `ready_for_pickup` | `manifested` |
| Courier collected it | `picked_up` | `picked_up` or `in_transit` |
| Out for delivery | `picked_up` | `out_for_delivery` |
| Delivery attempt failed | `picked_up` | `undelivered` |
| Delivered | `delivered` (COD becomes `paid`) | `delivered` |
| Going back to the seller | `picked_up` | `rto_initiated`, `rto_in_transit`, `rto_delivered`, `rto_received` |
| Shipment cancelled by admin | `ready_for_pickup` | `cancelled`, and `awb` is `null` |

`shipment.status` can also hold a courier word that is not in this table. Show a neutral
"With the courier" for any value you do not know. Never crash on it.

---

## 2. Which orders this covers

Check `fulfilmentMode` on the order:

| `fulfilmentMode` | Channel | Delivered by |
|---|---|---|
| `standard` | Shop | Courier: this guide applies |
| `quick` | Quick | Rider: hide every courier button |

When placing a Shop order, send `"fulfilmentMode": "standard"` and `"deliveryMode": "basic"` to
`POST /orders/calculate` and `POST /orders`, or `"fulfilmentMode": "standard"` to
`POST /orders/checkout/calculate` and `POST /orders/checkout`.
[USER_APP_API.md](USER_APP_API.md) has the full checkout bodies.

**The address needs a 6-digit PIN code (`zipCode`), street, city, state and a valid phone.**
Make the app require them for Shop orders.

**[new]** The backend refuses a Shop order without them. Quick orders do not change.

| 400 on `POST /orders` and `POST /orders/checkout` | Do |
|---|---|
| `Complete your delivery address for a Shop order. Missing or wrong: pincode.` | Open the address form. `data.missing` lists the fields: `pincode`, `street`, `city`, `state`, `phone` |
| `Delivery is not available at this pincode.` | Ask for another address |
| `Cash on Delivery is not available at this pincode. Please pay online.` | Offer online payment |

The phone may be `customerPhone`, the address's `phone` or the account's own; one valid mobile
number is enough.

**[new]** `POST /orders/calculate` and `POST /orders/checkout/calculate` never refuse for this. For
Shop they return `addressIssue`: `null`, or `{ "message": "…", "missing": ["pincode"] }`. Show it in
the cart, before the customer pays.

---

## 3. Seller app: accept and book

### Step 1: accept

`PATCH /seller/orders/:orderId/status`

```json
{ "orderStatus": "confirmed" }
```

Then, when packing starts, `{ "orderStatus": "preparing" }`. Rejecting needs a reason; see
section 2 of [FLUTTER_SELLER_UPDATES.md](FLUTTER_SELLER_UPDATES.md).

### Step 2: book the courier

Show **Book courier** when all of these are true:

- `fulfilmentMode == "standard"`
- `orderStatus` is `confirmed`, `preparing` or `ready_for_pickup`
- `shipment?.awb` is empty

`POST /seller/orders/:orderId/shipment`

```json
{ "weightGrams": 700, "dimensions": { "length": 25, "breadth": 20, "height": 5 } }
```

Both fields are optional, and both are for the **whole packed parcel**.

| Field | Rule | If not sent |
|---|---|---|
| `weightGrams` | 50 to 50000 | Product weights, else pack size, else 500 g a unit |
| `dimensions` | cm, 0.5 to 300; all three or none | Product sizes, else 20 × 15 × 10 |

Ask the seller to check the weight. Couriers charge by weight.

**200 response** (`order` shortened):

```json
{
  "success": true,
  "message": "Shipment created successfully",
  "data": {
    "order": { "orderStatus": "ready_for_pickup" },
    "shipment": {
      "shipmentId": "201",
      "providerOrderId": "101",
      "awb": "14123456789012",
      "courierName": "Xpressbees Air",
      "labelUrl": "https://…/label.pdf",
      "etd": null,
      "provider": "shiprocket"
    }
  }
}
```

Do **not** send `ready_for_pickup` yourself; booking sets it.

| Field | Note |
|---|---|
| `awb` | Tracking number. Treat it as text, not a number |
| `labelUrl` | PDF. **Can be an empty string**; then hide the button and tell the seller to ask support |
| `etd` | Expected delivery date. **Can be `null`** |
| `weightGrams`, `dimensions` | **[new]** What the courier was told. Also in `GET /seller/orders/:orderId` |
| `pickupRequestedAt` | **[new]** When the pickup was asked for. If missing, the server tries again by itself |
| `cancelledAwb` | **[new]** The last cancelled number, kept after booking again |

**While it is booking**

- The server makes several calls to Shiprocket, so it can take some seconds. Show a loader,
  disable the button, and allow a timeout of about 60 seconds.
- **On a timeout, do not press Book again straight away.** Load
  `GET /seller/orders/:orderId` first. If `shipment.awb` is there, the booking worked.
- Booking an already booked order is safe: it answers 200 with the **same** AWB.
- If the error starts with "The courier did not accept this booking", show the message.
  **[new]** Pressing Book again is safe: it continues the same booking and never makes a second
  order. A new `weightGrams` or `dimensions` in the retry is used. (On live, until this is
  released, do not retry again and again.)

### Step 3: label and handover

Open `labelUrl` so the seller can print it and stick it on the parcel. The backend has already
asked for the pickup, so there is no pickup button.

The label is also in `GET /seller/orders/:orderId` as `shipment.labelUrl`, for printing later.

**[new] Label missing or the link no longer opens:** `POST /seller/orders/:orderId/shipment/label`

- No body: returns the saved label, or makes it if it is missing.
- `{ "refresh": true }`: makes a new link. Use it when the saved one does not open.
- It never books anything and costs nothing.

```json
{ "success": true, "message": "Label ready", "data": { "awb": "14123456789012", "labelUrl": "https://…/label.pdf" } }
```

| Status | Message |
|---|---|
| 400 | `No courier shipment generated for this order yet` |
| 400 | `This shipment was cancelled. Book the courier again.` |
| 400 | `The label is not ready yet. Please try again in a minute.` |
| 404 | `Order not found` (also for another store's order) |
| 502 | `The courier service is not answering. Please try again.` |

### Booking errors (all 400)

Show the server's `message` as it is.

| Message | Meaning |
|---|---|
| `Accept the order before booking a courier.` | Still `created` |
| `Quick orders are delivered by a rider, not a courier.` | Wrong channel |
| `A courier can't be booked for an order that is '…'.` | Cancelled, delivered and so on |
| `A courier is already being booked for this order.` | Pressed twice; wait, then reload |
| `Parcel weight must be between 50 g and 50 kg` | Fix the weight |
| `Length, breadth and height must all be provided in cm` | One or two sides are missing |
| `The customer's delivery details are not complete. Missing or wrong: pincode.` | Names what is wrong in the customer's address |
| `Complete the store's pickup details before booking a courier. Missing or wrong: …` | Seller must fix the store's address, PIN or phone |
| `The courier did not accept this booking: …` | Shiprocket refused; the reason follows |

---

## 4. Seller app: tracking and cancelling

`GET /seller/orders/:orderId/shipment/track`

```json
{
  "data": {
    "awb": "14123456789012",
    "shipment": { "courierName": "Xpressbees Air", "status": "manifested" },
    "tracking": {
      "currentStatus": "in_transit",
      "ndr": null,
      "trackingEvents": [
        {
          "status": "in transit",
          "activity": "Shipment picked up",
          "location": "Indore",
          "timestamp": "2026-12-29T05:50:00.000Z"
        }
      ]
    }
  }
}
```

- This asks the courier live. `currentStatus` can therefore be **ahead** of `orderStatus`, and
  calling it does **not** change the order. The order follows at the next check, about every
  30 minutes. That gap is not a bug.
- Just after booking, `currentStatus` can be `""` and `trackingEvents` can be `[]`. Show
  "Waiting for the courier".
- Before booking it answers 400 `No courier shipment generated for this order yet`.
- After a failed attempt, `ndr` is
  `{ "attempts": 1, "reason": "Customer not available", "at": "…" }`. Support decides the next
  step in the admin panel; there is no seller action.
- Load it when the screen opens and on pull-to-refresh. Do not poll every few seconds.

**The seller cannot move a Shop order past `ready_for_pickup`.** Trying gives
`A Shop order can't be moved from 'confirmed' to 'delivered' by the store.` Hide such buttons.

**Cancelling after booking** gives
`A courier is already booked for this order. Cancel the shipment first.` Only an admin can cancel
a shipment. After that `awb` is `null`, the old number is in `cancelledAwb`, and the seller can
book again or cancel the order.

---

## 5. Customer app: before ordering

`GET /catalog/delivery-estimate?pincode=452010&cod=1` (no login needed)

```json
{
  "data": {
    "pincode": "452010",
    "serviceable": true,
    "minDays": 2,
    "maxDays": 4,
    "fromDate": "2026-12-30",
    "toDate": "2027-01-01",
    "source": "default"
  }
}
```

| `source` | Meaning |
|---|---|
| `default` | The days set by the admin; the courier was not asked or did not know |
| `courier` | The courier's own estimate |

- **[new]** Add `sellerId=…` when you know the store (product page, single-store cart): the courier
  then answers from that store's pincode.
- Send `cod=1` when the customer picks cash on delivery; some PIN codes take only prepaid.
- `serviceable: false` means no courier delivers there. Say so before checkout.
- Same `fromDate` and `toDate`: show one date, not a range.
- A PIN that is not 6 digits gives 400 `pincode must be 6 digits`.

---

## 6. Customer app: after ordering

There is **no separate tracking endpoint for customers**. Both `GET /orders` and
`GET /orders/:orderId` carry `shipment`:

```json
{
  "orderStatus": "picked_up",
  "shipment": {
    "awb": "14123456789012",
    "courierName": "Xpressbees Air",
    "status": "in_transit",
    "lastTrackedAt": "2026-12-28T10:41:33.383Z"
  }
}
```

The list of courier scans (place and time) is not in it. Suggested text:

| Condition (check from top to bottom) | Show |
|---|---|
| `orderStatus` is `delivered` | Delivered |
| `orderStatus` starts with `cancelled` | Cancelled |
| `shipment.status` starts with `rto_` | Returning to the seller. Contact support |
| `shipment.status` is `undelivered` | Delivery attempt failed. Reason: `shipment.ndr.lastReason` |
| `shipment.status` is `out_for_delivery` | Out for delivery |
| `orderStatus` is `picked_up` | Shipped with `courierName` |
| `orderStatus` is `ready_for_pickup` | Packed, waiting for the courier |
| `orderStatus` is `confirmed` or `preparing` | Accepted, being packed |
| `orderStatus` is `created` | Waiting for the store |

Hide the rider map, rider phone and delivery OTP for Shop orders.

**[new]** The customer no longer gets `labelUrl`, and `shipment` is `null` until there is an AWB.
On live, `labelUrl` is still in this object until the release: **do not show it.**

### Which updates reach the app

| Moment | Socket `order_status_update` | Push |
|---|---|---|
| Seller accepts | Yes | See the note |
| Courier booked | **No** | Yes: "Your order is packed", `data.type` = `shipment_booked`, with `orderId` and `awb` |
| Courier collects (`picked_up`) | **[new]** Yes | **[new]** "Order … shipped", `data.type` = `order_status_update` |
| Out for delivery, failed attempt | **No** | **No** |
| Delivered | Yes | See the note |

Note: only the booking push was confirmed for this guide. For the others, rely on the socket
event. Because some steps send nothing, **reload the order when the screen opens, when the
app returns to the front, and on pull-to-refresh.**

### Cancel

`PATCH /orders/:orderId/cancel` with `{ "reason": "…" }` (required). Show **Cancel** only while
`shipment?.awb` is empty and the order is not `picked_up`, `delivered` or cancelled. After booking the server answers:

`This order is already with the courier. Once it arrives you can return it.`

**[new]** In the few seconds while the courier is being booked it answers
`The store is handing this order to the courier right now. Please check again in a minute.` Reload
the order after that.

### Return

Only for delivered Shop orders, inside the return window.

`GET /orders/:orderId/returns` tells you everything the screen needs: `eligible`, `reason` (why
not), `windowEndsAt`, and `items` with `returnable` and `replacementOptions`.

`POST /orders/:orderId/returns`

```json
{
  "items": [{ "itemId": "…", "variantId": "", "quantity": 1 }],
  "reason": "Wrong size",
  "comment": "Too small",
  "photos": [],
  "resolution": "refund",
  "refundTo": "original"
}
```

| Field | Values |
|---|---|
| `resolution` | `refund` or `replacement`. For another size, add `replacementVariantId` on the item |
| `refundTo` | `original` or `coins` |
| `photos` | Up to 5 URLs |

An admin approves the return and arranges the pickup. Only one return can be open per order.

---

## 7. Test checklist

Use your own customer account, a test store and a cheap product. Before you start, the store needs
a full address, 6-digit PIN and valid phone, and must be approved for Shop.

### A. Safe with either courier (nothing is booked)

| # | Do | Expect |
|---|---|---|
| 1 | Estimate for a real PIN, then for `45` | Dates; then `pincode must be 6 digits` |
| 2 | Place a Shop COD order | `created`, `fulfilmentMode: standard` |
| 3 | Seller: try to book before accepting | 400 `Accept the order before booking a courier.` |
| 4 | Seller: open tracking before booking | 400 `No courier shipment generated…` |
| 5 | Seller: accept | `confirmed`; customer app updates by socket |
| 6 | Seller: book with weight `10` | 400 about 50 g to 50 kg |
| 7 | Seller: book with only `length` | 400 about all three sides |
| 8 | Customer: cancel a second, unbooked order | `cancelled_by_user` |
| 9 | Open a Quick order in the seller app | No courier button |

### B. Booking (confirm the test courier is on)

| # | Do | Expect |
|---|---|---|
| 10 | Seller: book with a correct weight | 200, an `awb`, `ready_for_pickup`, `courierName: MockExpress` |
| 11 | Customer phone | Push "Your order is packed" with the AWB |
| 12 | Seller: book again | 200 with the **same** AWB |
| 13 | Customer: cancel | 400 `This order is already with the courier…` |
| 14 | Seller: cancel | 400 `A courier is already booked…` |
| 15 | Seller: open tracking | A status and at least one event |
| 16 | Wait about 30 minutes, reload the customer app | The order may turn `picked_up` by itself |
| 17 | Book a fresh order and have the admin cancel its shipment **at once** (not possible after `picked_up`) | `awb` is `null`; Book appears again |
| 18 | Admin marks another test order delivered | `delivered`, COD `paid`, Return button appears |
| 19 | Customer: request a return | Return is `requested`; a second one is refused |

**What the test courier cannot show**

- `labelUrl` starts with `https://shipping.mock/` and **will not open**. That is expected.
- Tracking usually goes to `in_transit` and **stays there**. It never becomes `delivered`.
- Failed delivery and return-to-seller screens: check these with sample JSON in the app.

### New checks, after the release

| # | Do | Expect |
|---|---|---|
| N1 | Shop order with PIN `45201` | 400 naming `pincode`; nothing is charged |
| N2 | Quick order without a PIN | Works as before |
| N3 | Label endpoint before booking | 400 |
| N4 | Book with `weightGrams: 700`, open the order again | `shipment.weightGrams` is `700` |
| N5 | Customer order after booking | No `labelUrl` |

On the test courier the label endpoint returns the same `https://shipping.mock/…` link.

### C. One real booking (only with the owner's approval)

It costs money. The owner chooses the order and does it with the backend team.

| # | Check |
|---|---|
| 20 | `provider` is `shiprocket`, and the same AWB is in the Shiprocket panel |
| 21 | The label PDF opens and shows the right name, address, PIN and COD amount |
| 22 | The pickup appears in the Shiprocket panel |
| 23 | After collection, the order becomes `picked_up` within about 30 minutes of the courier's scan |
| 24 | After delivery, the order is `delivered` and COD is `paid` |

---

## 8. Known limits on 28 Dec 2026

1. There is no push or socket event for out for delivery or a failed attempt.
2. The test courier's tracking always ends at `in_transit`.

Fixed in the code, **waiting for the release**: a retry making a second Shiprocket order, and
`SHIPPED` leaving the order at `ready_for_pickup`.

## 9. When you report a problem

Send: the `ORD-…` number, the AWB, the time, the endpoint, the HTTP status and the full response
body. **Remove the token**, and never send a password or a Shiprocket login.

---

**How this guide was checked:** the accept, booking, tracking, cancel and estimate answers were
taken from the backend running locally with a **simulated** Shiprocket. The return rules come from
the code. No real Shiprocket booking has been made yet, so real courier names, status words and
label links may look different.
