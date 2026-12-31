# Sopovi: cancel, return and refund for Flutter

**31 December 2026.** How an order ends early or comes back, for **Quick** and **Shop**, in the customer,
seller and delivery apps. Written from the backend code. For these topics, follow this file if an older guide
says something else.

> **[NEW]** marks backend changes of 31 December. They are live. Part 14 lists what was different before.

| | |
|---|---|
| API base | `https://sopovi.com/api/v1` |
| Login | `Authorization: Bearer <access token>` on every call here except the photo upload |
| `:orderId` | Use the order's `_id` (called `orderMongoId` in order answers), not `ORD-…` |

## Contents

| Part | For |
|---|---|
| [1. The whole picture](#1-the-whole-picture) | All |
| [2. Customer: cancel](#2-customer-cancel) | Customer |
| [3. Customer: return](#3-customer-return-shop-only) | Customer |
| [4. Customer: problem with a Quick order](#4-customer-problem-with-a-quick-order) | Customer |
| [5. Refunds](#5-refunds) | Customer |
| [6. Seller: reject, cancel, returns](#6-seller-reject-cancel-returns) | Seller |
| [7. Delivery app](#7-delivery-app-quick-only) | Delivery |
| [8. Shop parcel that could not be delivered](#8-shop-parcel-that-could-not-be-delivered) | Customer, Seller |
| [9. Push and socket](#9-push-and-socket) | All |
| [10. Dart code](#10-dart-code) | All |
| [11. What does not exist](#11-what-does-not-exist) | All |
| [12. Test list](#12-test-list) | All |
| [13. What the admin does](#13-what-the-admin-does) | To understand the flow |
| [14. What changed on 31 December](#14-what-changed-on-31-december) | All |

---

# 1. The whole picture

Look at `fulfilmentMode` on the order: `quick` (a rider brings it) or `standard` (Shop, by courier).

| | Quick | Shop |
|---|---|---|
| Customer can cancel | Until the rider picks it up | Until a courier is booked |
| Seller can reject or cancel | Until the rider picks it up | Until a courier is booked |
| Not accepted in time | Cancelled automatically | Never cancelled automatically; the store is reminded |
| Return after delivery | **No** | **Yes**, inside the return window |
| Replacement (other size) | **No** | **Yes** |
| Delivery fails | Support handles it | Courier tries again, then sends it back to the store |

## 1.1 How an order can end

| `orderStatus` | Meaning |
|---|---|
| `delivered` | Delivered. It stays `delivered` after a return too |
| `cancelled_by_user` | The customer cancelled |
| `cancelled_by_seller` | The store rejected or cancelled, **or** a Quick order was not accepted in time |
| `cancelled_by_admin` | Support cancelled, **or** a Shop parcel came back to the store |

For any cancelled order, test `orderStatus.startsWith('cancelled')`. A cancelled order never becomes active again.

These fields are on every cancelled order:

| Field | Values |
|---|---|
| `cancelledBy` | `customer`, `seller`, `admin` |
| `cancellationReason` | Text to show. Can be `""` |
| `cancelledAt` | UTC time |

A Quick order that ran out of time has `cancelledBy: "seller"` and
`cancellationReason: "Not accepted by seller"`. Show the customer "The store didn't respond in time".

## 1.2 Errors

```json
{ "success": false, "message": "This order is already cancelled" }
```

Show `message`. For every 400 or 409 in this file, also **load the order again**: the reason is nearly always
that the order has moved on.

---

# 2. Customer: cancel

## 2.1 When to show the Cancel button

| `orderStatus` | Quick | Shop |
|---|---|---|
| `pending_payment` | See 2.4 | See 2.4 |
| `created`, `confirmed`, `preparing` | Show | Show, if `shipment?.awb` is empty |
| `ready_for_pickup` | Show | Show, if `shipment?.awb` is empty |
| `reached_pickup` | Show | - |
| `picked_up`, `reached_drop` | Hide | Hide |
| `delivered` | Hide | Hide. Show **Return** (part 3) |
| `cancelled_…` | Hide | Hide |

- Test `shipment?.awb`, not `shipment != null`.
- The button can come back: when the courier booking is cancelled, `awb` is empty again.
- **Hide Cancel when `replacementOf?.orderId` is set.** That is a free replacement (3.8). **[NEW]** The backend refuses
  it too.

## 2.2 Cancel

`PATCH /orders/:orderId/cancel`

```json
{ "reason": "Ordered by mistake" }
```

`reason` is required, 1 to 300 characters. It is free text, there are no codes. Suggested choices:

- Ordered by mistake
- Want to change size, colour or address
- Found a better price
- Delivery takes too long
- Other (then ask for text and send that text)

**Answer 200**

```json
{
  "success": true,
  "message": "Order cancelled",
  "data": {
    "order": {
      "_id": "6b3366bf8106d793682e9665",
      "orderId": "ORD-1234567890",
      "orderStatus": "cancelled_by_user",
      "cancelledBy": "customer",
      "cancellationReason": "Ordered by mistake",
      "cancelledAt": "2026-12-31T09:00:00.000Z",
      "payment": {
        "method": "razorpay",
        "status": "refunded",
        "refund": { "status": "processed", "amount": 990, "refundId": "rfnd_…", "processedAt": "2026-12-31T09:00:01.000Z" }
      }
    }
  }
}
```

(The order has many more fields.) The refund has already been tried when this answer comes. Show the text from 5.3.

**The customer can't choose where a cancel refund goes.** Only a return has that choice.

## 2.3 Errors

| Code | Message | Do |
|---|---|---|
| 400 | `Tell us why you are cancelling` | Ask for a reason. (If `reason` is missing completely, the text can be a short technical one such as `Required`) |
| 400 | `This order is already cancelled` | Reload |
| 400 | `This order has been delivered. You can return it instead.` | Reload. For Quick, see part 4 |
| 400 | `This order is already with the courier. Once it arrives you can return it.` | Reload, hide Cancel |
| 400 | `This order has left the store and can no longer be cancelled.` | Reload, hide Cancel |
| 400 | `The store is handing this order to the courier right now. Please check again in a minute.` | Keep the button, let them try again after a minute |
| 400 | `Your order just moved on and can no longer be cancelled. Please refresh.` | Reload |
| 400 | `This is a free replacement, so it can't be cancelled here. Please contact support.` **[NEW]** | Hide Cancel, show Contact support |
| 404 | `Order not found` | Back to the order list |

Disable the button while the call runs. After a timeout load the order first; do not send it again blindly.

## 2.4 Online payment not finished

`pending_payment` means the customer has not paid yet. Offer **Pay now** and **Remove order**, not "Cancel":

| | Call |
|---|---|
| Single order | `DELETE /orders/:orderId/pending-payment` |
| Order with an `orderGroupId` (placed through the cart checkout) | `POST /orders/checkout/<orderGroupId>/abandon` |

**Use `orderGroupId` (`CHK-…`), not `checkoutId`.** The order has both:

```json
{ "checkoutId": "6b3628ce57ec3c1e12356415", "orderGroupId": "CHK-MYBEDY0H-YD20" }
```

`checkoutId` in an order is a database id, and gives 404 `Checkout not found` in these calls. All four take the `CHK-…` number:

| Call | For |
|---|---|
| `GET /orders/checkout/<orderGroupId>` | The checkout with its orders |
| `POST /orders/checkout/<orderGroupId>/retry-payment` | Pay again |
| `POST /orders/checkout/<orderGroupId>/verify-payment` | After Razorpay |
| `POST /orders/checkout/<orderGroupId>/abandon` | Remove the unpaid orders |

`orderGroupId` is `""` on an order that was not placed through a checkout. Use the single-order call then. `abandon`
removes **all** unpaid orders of that checkout: say so when there is more than one.

The order is **deleted**, not cancelled: it disappears from the list. Coins used on it come back. Unpaid orders are
also removed automatically after about 30 minutes, so handle a 404 there.

## 2.5 One checkout, several stores

A cart with several stores becomes several orders with the same `orderGroupId`. Each one is cancelled and refunded
**on its own**. To cancel everything, call cancel for each order, and show the result for each: one can succeed
while another is already with the courier.

---

# 3. Customer: return (Shop only)

## 3.1 The flow

```
requested ──> approved ──> received ──> refunded
    │             │                └──> replaced
    └─────────────┴──> rejected
```

| `status` | Meaning | Show the customer |
|---|---|---|
| `requested` | Sent, support has not looked yet | Return requested. We'll review it soon |
| `approved` | Accepted | Approved. With an AWB: "A courier will pick it up" |
| `rejected` | Not accepted, see `rejectionReason` | Not accepted: *reason* |
| `received` | The items are back; the refund is running or failed | Items received. Your refund is being processed |
| `refunded` | Money given back | Refunded ₹… (5.4) |
| `replaced` | A free replacement order was made | Replacement order *ORD-…* (tap opens it) |

Support (the admin) decides everything. **The seller cannot approve or reject a return.** Handle an unknown status with a
neutral text.

## 3.2 Where to show it

- **Order list:** every order in `GET /orders` has `latestReturn`: `null`, or
  `{ "status": "approved", "resolution": "refund", "requestedAt": "…" }`. Use it for a small badge.
- **Order screen:** call 3.3 only when `fulfilmentMode == "standard"` and `orderStatus == "delivered"`.

## 3.3 Can it be returned?

`GET /orders/:orderId/returns`

```json
{
  "success": true,
  "message": "Returns retrieved",
  "data": {
    "eligible": true,
    "reason": "",
    "windowDays": 7,
    "deliveredAt": "2026-12-29T10:00:00.000Z",
    "windowEndsAt": "2027-01-05T10:00:00.000Z",
    "paymentMethod": "razorpay",
    "items": [
      {
        "itemId": "66f0…a1",
        "variantId": "66f0…b1",
        "name": "Plain Tee",
        "variantName": "M / Black",
        "image": "https://…/tee.jpg",
        "price": 500,
        "ordered": 2,
        "returnable": 2,
        "replacementOptions": [
          { "variantId": "66f0…b1", "name": "M / Black", "inStock": true },
          { "variantId": "66f0…b2", "name": "L / Black", "inStock": true },
          { "variantId": "66f0…b3", "name": "XL / Black", "inStock": false }
        ]
      }
    ],
    "returns": []
  }
}
```

| Field | Use |
|---|---|
| `eligible` | Show **Return items** only when `true` |
| `reason` | Why not. Show it in small text when `eligible` is `false` |
| `windowDays` | Set by the admin (0 to 90, normally 7). **Never write "7 days" in the app** |
| `windowEndsAt` | "Returns accepted until 5 Jan 2027". `null` when not delivered |
| `items[].returnable` | Highest quantity for the picker. At `0` hide or grey out the line |
| `items[].replacementOptions` | The same variant first. `[]`: this item can't be replaced |
| `returns` | All earlier requests, newest first (3.6). Show them also when `eligible` is `false` |

All values of `reason`:

| `reason` |
|---|
| `Only courier-shipped orders can be returned` (Quick) |
| `Only delivered orders can be returned` |
| `The 7-day return window has closed` (the number changes) |
| `A return for this order is already in progress` |
| `Every item has already been returned` |

## 3.4 The return form

1. **Items and quantity**, from the lines with `returnable > 0`. Not every unit has to go back.
2. **Reason** (required). The website uses: Wrong item received, Item damaged or defective, Size or fit issue, Not as
   described, Changed my mind, Other.
3. **Comment** (optional), and **photos** (optional, up to 5). Ask clearly for photos when the item is wrong or damaged.
4. **What do you want?** Refund or Replacement. Offer Replacement only when **every** chosen item has at least one
   option with `inStock: true`.
5. For a replacement: pick the option for each item. Disable those with `inStock: false`.
6. **Refund to** (for a refund):

| `refundTo` | Label for an online or wallet order | Label for a cash order |
|---|---|---|
| `original` | Original payment method | Sopovi wallet |
| `coins` | Sopovi coins | Sopovi coins |

Only a **part** of refund coins can be spent (80% unless the admin changed it). Say so next to the coins choice, and
keep `original` selected by default.

Under a replacement, add: "If the item sells out before we get your parcel, we'll refund you instead." `refundTo` is
then used, so send it with a replacement too.

### Upload a photo

`POST /uploads/image?folder=returns`, multipart, field name **`file`**, one photo per call.

- JPEG, PNG, WebP or GIF, normally up to 5 MB. **Convert iPhone HEIC to JPEG** and make it smaller first (for
  example 1600 px, quality 80). Another type gives a 500, too big gives a 413.
- Set the file's content type (`image/jpeg`), otherwise it is refused.
- Take `data.url` from the answer and put it in `photos`.

## 3.5 Send the request

`POST /orders/:orderId/returns`

**Refund**

```json
{
  "items": [{ "itemId": "66f0…a1", "variantId": "66f0…b1", "quantity": 1 }],
  "reason": "Item damaged or defective",
  "comment": "Hole near the collar",
  "photos": ["https://…/returns/1.jpg"],
  "resolution": "refund",
  "refundTo": "original"
}
```

**Replacement with another size**

```json
{
  "items": [{ "itemId": "66f0…a1", "variantId": "66f0…b1", "quantity": 1, "replacementVariantId": "66f0…b2" }],
  "reason": "Size or fit issue",
  "resolution": "replacement",
  "refundTo": "original"
}
```

| Field | Required | Rule |
|---|---|---|
| `items[].itemId` | Yes | From 3.3 |
| `items[].variantId` | Yes when the line has one | Exactly as in 3.3; `""` when it has none |
| `items[].quantity` | Yes | Whole number, 1 to `returnable`. Lines with 0 are ignored |
| `items[].replacementVariantId` | No | `variantId` of the chosen option. Left out: the same variant |
| `reason` | Yes | Up to 500 characters are kept |
| `comment` | No | Up to 1000 characters are kept |
| `photos` | No | First 5 links are kept. Local file paths do not work |
| `resolution` | No | `refund` (default) or `replacement` |
| `refundTo` | No | `original` (default) or `coins` |

**Answer 201**: message `Return requested`, and the return itself is directly in `data` (3.6). Then load 3.3 again.

| Code | Message | Do |
|---|---|---|
| 400 | One of the texts in 3.3 | Reload |
| 400 | `Tell us why you are returning these items` | Ask for the reason |
| 400 | `Pick at least one item to return` | Ask for a quantity |
| 400 | `An item to return is not part of this order` | Wrong `itemId` or `variantId`: an app bug |
| 400 | `Only 1 of "Plain Tee" can be returned` | Reload, lower the quantity |
| 400 | `"Plain Tee" can't be replaced; choose a refund instead` | Offer the refund |
| 400 | `L / Black is out of stock right now; pick another option or a refund` | Reload the options |
| 404 | `Order not found` | |
| 409 | `A return for this order is already in progress` | Reload and show that return |

**Only one return can be open per order.** To send back two things for different reasons, put both in one request, or
wait until the first is finished. After `rejected` the customer can ask again while the window is open.

## 3.6 The return object

```json
{
  "_id": "6b33…f1",
  "orderId": "6b33…65",
  "orderReadableId": "ORD-1234567890",
  "items": [
    {
      "itemId": "66f0…a1", "variantId": "66f0…b1", "name": "Plain Tee", "image": "https://…",
      "price": 500, "quantity": 1, "replacementVariantId": "", "replacementVariantName": ""
    }
  ],
  "reason": "Item damaged or defective",
  "comment": "Hole near the collar",
  "photos": ["https://…/returns/1.jpg"],
  "resolution": "refund",
  "refundTo": "original",
  "status": "approved",
  "amounts": { "itemsValue": 500, "refundAmount": 458.6, "OfferOnline": 13.9, "coinsBack": 0 },
  "rejectionReason": "",
  "reverseShipment": { "awb": "1412…", "courierName": "Delhivery", "bookedAt": "…" },
  "refund": { "status": "none", "method": "", "amount": 0, "refundId": "", "processedAt": null },
  "replacementOrder": { "orderId": null, "orderReadableId": "", "createdAt": null },
  "createdAt": "…", "approvedAt": "…", "receivedAt": "…", "refundedAt": "…", "replacedAt": "…", "rejectedAt": "…"
}
```

- `history` is the timeline: `[{ "at": "…", "status": "approved", "byRole": "ADMIN", "note": "" }]`. **[NEW]** `note` is
  safe to show, and is often `""`: hide the line then.
- The dates after `createdAt` exist only once that step happened. Use them for a timeline.
- `items` has the name but not the old variant's name. Take `variantName` from `items` in 3.3 by matching
  `itemId` and `variantId`.
- `amounts.refundAmount` is fixed when the customer asks. Before that there is **no call that gives the amount**: write
  "You'll see the refund amount after you send the request". Do not calculate it in the app.

## 3.7 Pickup of the return

After approval, support can book a courier pickup. Then:

| `reverseShipment` | Show |
|---|---|
| `awb` filled | Pickup by `courierName`, AWB … (with Copy) |
| `null` or `awb: ""` | "Our support team will contact you about the pickup" |

- **[NEW]** A failed booking is `null` here.
- There is no tracking call for a return pickup and no pickup date. The next news is `received` or later.
- Tell the customer to keep the item unused, with its tags, in its packing.

## 3.8 Replacement

When support has the item back, a **new, free Shop order** is made at once: total ₹0, same address, status `confirmed`.
It goes through packing, courier and tracking like any Shop order, and is in the customer's order list.

On the new order:

```json
"replacementOf": { "orderId": "6b33…65", "orderReadableId": "ORD-1234567890", "returnId": "6b33…f1" }
```

- Test `replacementOf?.orderId != null`. Show "Free replacement for ORD-…", hide the bill, hide **Cancel**.
- If the item can't be sent any more, the return becomes `refunded` although `resolution` is `replacement`. Always go by
  `status`.
- There is no price difference to pay or get back when another size costs more or less.
- A replacement can itself be returned, but has a refund value of ₹0: offer only Replacement there.

---

# 4. Customer: problem with a Quick order

A delivered Quick order **cannot be returned** in the app. The backend refuses it. Hide "Return" and show **Report a problem**:

`POST /user/support/ticket`

```json
{
  "type": "order",
  "orderId": "6b3366bf8106d793682e9665",
  "issueType": "Wrong item received",
  "description": "I ordered size M and got L"
}
```

| Field | Rule |
|---|---|
| `type` | `order` |
| `orderId` | The order's `_id`. `ORD-…` gives 400 `orderId required` |
| `issueType` | Required, free text |
| `description` | Optional. A ticket has no photo field: put uploaded photo links in this text |

Answer 201, `data.ticket`. Earlier tickets: `GET /user/support/my-tickets?page=1&limit=20` gives `data.tickets`, each with
`status` (`open`, `in-progress`, `resolved`) and `adminResponse`.

Support can refund a Quick order by hand. It then shows as in part 5.

---

# 5. Refunds

## 5.1 Where the money goes

| Paid by | Order cancelled, or parcel came back | Return, `original` | Return, `coins` |
|---|---|---|---|
| Online (`razorpay`) | Same card, UPI or bank | Same card, UPI or bank | Coins |
| Wallet (`wallet`) | Wallet, at once | Wallet, at once | Coins |
| Cash (`cash`) | Nothing was paid, no refund | **Wallet** | Coins |

- An online refund starts at once. The bank usually needs 5 to 7 working days.
- A cancelled order gives back the **full** amount paid, with delivery and platform fee.
- **Coins spent** on a cancelled order come back as well, also for a cash order. They are not in `refund.amount`.
- For a parcel that came back, see the note about coins in 8.3.

## 5.2 What a return gives back

Only the returned items: their price, less their share of the coupon, plus their share of the GST. **Delivery,
platform and packing fees are not given back**, also when everything is returned. If the order had the online payment
offer, its share is left out too. Coins used on the order come back in the same share (`amounts.coinsBack`).

Example, one of two shirts sent back:

| | |
|---|---|
| Items 2 × ₹500 | ₹1,000 |
| Coupon | − ₹100 |
| GST | + ₹45 |
| Delivery ₹40 and platform fee ₹35 | + ₹75 |
| Online offer | − ₹30 |
| **Paid** | **₹990** |
| Paid for the goods: 1,000 − 100 + 45 | ₹945 |
| Half of it, for one shirt | ₹472.50 |
| Less its share of the online offer | − ₹13.90 |
| **`refundAmount`** | **₹458.60** |

Show the number from the backend. The table is only there so that you can explain it.

## 5.3 Refund text for a cancelled order

Use `payment` of the order. Take the first row that fits:

| Check | Text |
|---|---|
| `payment.method` is `cash` | No payment was taken |
| `refund.status` is `processed`, `payment.method` is `wallet` | ₹*amount* is back in your wallet |
| `refund.status` is `processed` | ₹*amount* refunded to your original payment method. It can take 5 to 7 working days |
| `refund.status` is `failed` | Your refund needs a check. Our support team can help (button to support) |
| `payment.status` is `paid` | Your refund is being processed |
| Anything else | Show nothing |

Use `payment.refund.amount`. When `coinsUsed` is above 0 and the customer, the store or support cancelled, add
"*n* coins returned".

`processed` means that Sopovi has sent the money. It does not mean the bank has paid it out.

## 5.4 Refund text for a return

Use `refund` of the **return**, not of the order:

| `status` | `refund` | Text |
|---|---|---|
| `received` | `status: "processing"` | Your refund is being processed |
| `received` | `status: "failed"` | Same text. Support tries again |
| `refunded` | `method: "razorpay"` | ₹*amount* refunded to your original payment method |
| `refunded` | `method: "wallet"` | ₹*amount* added to your wallet |
| `refunded` | `method: "coins"` | ₹*amount* refunded as coins |
| `refunded` | `status: "not_applicable"` | Return complete |
| `replaced` | `status: "not_applicable"` | Replacement order … |

Add `amounts.coinsBack` when it is above 0. After a return, the order's own `payment.refund.amount` is the **sum** of all
returns on it and `payment.status` stays `paid`. So do not write "Order refunded" on it.

## 5.5 Refund list

`GET /user/refunds?page=1&limit=20`

```json
{
  "success": true,
  "message": "Refund history fetched",
  "data": {
    "totalRefunded": 990,
    "refunds": [
      {
        "orderId": "6b33…65", "orderDisplayId": "ORD-1234567890", "sellerName": "City Style",
        "amount": 990, "status": "processed", "method": "razorpay", "refundId": "rfnd_…",
        "reason": "Ordered by mistake", "creditedToWallet": false,
        "processedAt": "…", "orderStatus": "cancelled_by_user", "createdAt": "…", "updatedAt": "…"
      }
    ],
    "pagination": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
  }
}
```

- `status`: `pending`, `processed` or `failed`. `orderId` here is the `_id`.
- **`totalRefunded` counts only the page you loaded.** Do not show it as the total unless there is one page.
- `method` is how the **order was paid**, not where the refund went. When `orderStatus` is `delivered`, the money
  came from a return or from support: show "Refunded" and open the order, where 3.3 has the details.
- One row per order. Two returns on one order are added up.

Wallet: `GET /user/wallet`, refund rows have `type: "refund"`. Coins: `GET /user/coins/balance` and
`GET /user/coins/ledger`.

**Do not use `GET /payments/orders/:orderId/refunds`** for this. It reads another table, which cancels and returns do not
fill, so it is normally empty.

---

# 6. Seller: reject, cancel, returns

## 6.1 Reject or cancel an order

Same call for both channels, before and after accepting:

`PATCH /seller/orders/:orderId/status`

```json
{ "orderStatus": "cancelled_by_seller", "reason": "out_of_stock" }
```

```json
{ "orderStatus": "cancelled_by_seller", "reason": "other", "note": "Shop closed for a family function" }
```

| `reason` | Show the seller | The customer reads |
|---|---|---|
| `out_of_stock` | Out of stock | Out of stock |
| `size_unavailable` | Size not available | Size not available |
| `cannot_ship` | Can't ship to this address | Can't ship to this address |
| `other` | Other reason | The text in `note` |

| Rule | Quick | Shop |
|---|---|---|
| Rejecting a `created` order | Reason optional for the backend | Reason **required** |
| Cancelling after accepting | Reason optional | Reason optional |
| `reason: "other"` | `note` required | `note` required |

**Always ask for a reason, on both channels.** The customer sees it. `note` is at most 300 characters, more gives a 400.
With another code, `note` is added after it: "Out of stock: back on Monday".

Warn before sending: "The customer will be told and refunded. This can't be undone." The refund, the stock and the
coins are handled by the backend.

## 6.2 When to show the button

| `orderStatus` | Quick | Shop |
|---|---|---|
| `created` | **Reject** | **Reject** |
| `confirmed`, `preparing`, `ready_for_pickup` | **Cancel order** | **Cancel order**, if `shipment?.awb` is empty |
| `reached_pickup` | **Cancel order** | - |
| `picked_up`, `reached_drop` | Hide | Hide |
| `delivered`, `cancelled_…` | Hide | Hide |

Answer 200, message `Order status updated`, order in `data.order`.

| 400 message | Do |
|---|---|
| `Choose why you are rejecting this order` | Ask for the reason |
| `Tell the customer why you are rejecting this order` | Ask for the text |
| `A courier is already booked for this order. Cancel the shipment first.` | The seller can't do that: "Contact support to cancel the parcel" |
| `A courier is being booked for this order right now. Please try again in a minute.` | Try again after a minute |
| `The rider has already picked up this order, so it can't be cancelled. Please contact support.` **[NEW]** | Reload, hide the button |
| `This is a free replacement and can't be cancelled by the store. Please contact support.` **[NEW]** | Hide the button, show Contact support |
| `A Shop order can't be moved from '…' to '…' by the store.` | Reload |
| `Current order status '…' is further ahead than '…'. Order cannot be moved backwards.` | It is already cancelled or delivered. Reload |
| `This order was just updated by someone else. Refresh to see its current status.` | Reload |
| `Order acceptance window has expired` | Accepting a Quick order too late. Reload |
| `This order is not payable yet and cannot be updated` | Reload |

## 6.3 Quick order not answered

`acceptanceDeadlineAt` is the end of the countdown (4 minutes unless the admin changed it, 1 to 20). After it, the order becomes
`cancelled_by_seller` and the customer is refunded. When the countdown reaches zero, stop the ringtone, close the
alert and reload. The cancel can come a little later than the clock. **[NEW]** A push comes too.

Shop orders have no deadline. Show no countdown.

## 6.4 The customer cancelled

The seller gets a push and a socket event (part 9). Stop the ringtone if it still rings, close the accept
screen, and show "Cancelled by the customer" with `cancellationReason`. If it was being packed: "Stop packing this order". Stock
goes back by itself.

## 6.5 Returns list (read only)

`GET /seller/returns?page=1&limit=20`

| Query | |
|---|---|
| `status` | One of the six in 3.1. Only one at a time |
| `search` | Part of the order number |
| `limit` | At most 100 |

```json
{ "success": true, "message": "Returns retrieved", "data": { "data": [ { "…": "as in 3.6" } ], "meta": { "total": 3, "page": 1, "limit": 20, "totalPages": 1 } } }
```

| `status` | Show the seller |
|---|---|
| `requested` | Return asked. Support is checking it |
| `approved` | Approved. The parcel is coming back (AWB if there is one) |
| `received` | Received. Refund running |
| `refunded` | Refunded to the customer. Taken off your payout |
| `replaced` | Replacement order ORD-… to send |
| `rejected` | Not accepted: *rejectionReason* |

- Show items, quantity, reason, comment and photos.
- **No buttons.** If the parcel reaches the store, the seller tells support, who marks it received.
- The seller gets **no push** for a new return or a refund. Load the list when the screen opens and on pull-to-refresh.
- `amounts.refundAmount` is what the **customer** gets. It is not what the seller loses. Do not show it as a deduction.

## 6.6 Effect on the payout

When a return is refunded or a sale is cancelled, the backend corrects the payout. In `GET /seller/orders/:orderId`:

| Field | |
|---|---|
| `finance.returned` | Value of the refunded items. Show "Returned items" when above 0 |
| `finance.netPayout` | What the seller earns now, after the return |

A **replacement** does not lower the payout of the first order, and the replacement order itself pays ₹0.

## 6.7 Replacement order

It arrives with the `new_order` push titled "Replacement order to send". It is already `confirmed`: do not show Accept or
Reject. The seller packs it and books the courier as usual. Show "Free replacement for ORD-…" from `replacementOf`.

**Hide "Cancel order" on it.** The customer has already sent the item back and would get neither goods nor money. If
the store cannot send it, the seller must contact support.

---

# 7. Delivery app (Quick only)

A rider never handles Shop orders, returns or refunds.

## 7.1 The rider gives an order back, before pickup

| Situation | Call |
|---|---|
| Offer or assigned order the rider does not want | `PATCH /delivery/orders/:orderId/reject` (no body) |
| Accepted order, but something happened (breakdown, accident) | `POST /delivery/order-emergency-requests` |

**Reject** works for an order that is on this rider. The order is not cancelled: another rider is looked for.

| Code | Message | Do |
|---|---|---|
| 403 | `Not your order` | Close it. Also comes for an offer that was never assigned to this rider: just close the offer |
| 400 | `This order has already been picked up and cannot be rejected. Please call support.` **[NEW text]** | Show Call support. The emergency request does **not** work after pickup |
| 400 | `This order is already closed` | Reload |

**Emergency request**

```json
{ "orderId": "6b3366bf8106d793682e9665", "reason": "My bike broke down near Palasia" }
```

`reason` needs at least 10 characters. Answer 201, `data.request`, with `status: "open"`. The rider **keeps the order** until an
admin takes it away: then `order_deassigned` arrives (socket and push).

| 400 message | |
|---|---|
| `Emergency reason must be at least 10 characters` | |
| `Emergency reassignment is available only for an accepted order before pickup` | Too late, call support |
| `An active reassignment request already exists for this order` | Show "Waiting for support" |

## 7.2 The order is cancelled while the rider has it

| Who cancelled | Socket `order_status_update` | Push |
|---|---|---|
| Customer | Yes | Yes **[NEW]** |
| Store | Yes | Yes |
| Support | Yes | Yes |
| Not accepted in time | - | - (no rider has it yet) |

When `orderStatus` starts with `cancelled`: play a sound, show "Order ORD-… was cancelled. No pickup needed", close the
trip, load `GET /delivery/orders/current`.

A push can be late or lost. So also load `/delivery/orders/current`:

- when the app comes to the front and when the socket reconnects,
- before "Reached store" and before the pickup screen.

If the order is no longer there, close the trip.

**[NEW] An offer that is still ringing** is withdrawn with the same two signals as when another rider takes it:

| | |
|---|---|
| Socket | `order_claimed` with `{ "orderId", "orderMongoId", "claimedBy": "", "reason": "cancelled" }` |
| Push | `data.type` = `order_taken`, data only (nothing is shown by the phone), also with `reason: "cancelled"` |

If your app already closes the offer on these two, nothing more is needed. With `reason == "cancelled"` say
"This order was cancelled" instead of "Taken by another rider". Compare `orderId` first: it can arrive for an offer that
is no longer on the screen.

Accepting too late gives 400 `Order was cancelled`, `Order is no longer available to accept`, or 403
`Order already accepted by another partner`. Close the offer in each case.

## 7.3 After pickup: customer absent or refuses

There is **no call** for "customer not available", "refused" or "bring it back". Show this in the trip screen:

1. Call the customer (button).
2. Wait a few minutes.
3. **Call support** (button). Support cancels the order. The rider then gets the cancel notice.
4. Bring the goods back to the store.

- The rider must **not** press Delivered and must not collect money.
- Never send `cancelled_by_seller` to `PATCH /delivery/orders/:orderId/status`. The backend accepts the value there but refunds
  nobody. The delivery app needs no cancel status at all.

---

# 8. Shop parcel that could not be delivered

Not a return: the customer never got it.

## 8.1 What happens

```
out_for_delivery ──> undelivered ──> out_for_delivery (next try) ──> delivered
                          └──> rto_initiated ──> rto_in_transit ──> rto_delivered ──> rto_received
```

These are values of `shipment.status`. RTO means "back to the store".

| `shipment.status` | Customer app | Seller app |
|---|---|---|
| `undelivered` | Delivery attempt failed. Keep your phone on for the next try | Attempt failed: `shipment.ndr.lastReason` |
| `rto_initiated`, `rto_in_transit` | Could not be delivered. It is going back to the store | Coming back to your store |
| `rto_delivered` | Back at the store. Your refund will follow (not for cash) | Back at your store. Tell support if it has not arrived |
| `rto_received` | See `orderStatus` and `refund` | Received |
| `lost`, `damaged`, `destroyed` | Problem with the parcel. Our support team is on it | Parcel lost or damaged. Contact support |

While this goes on, `orderStatus` is `picked_up`. No Cancel and no Return button. Show **Contact support**.

## 8.2 The end

When support confirms that the store has the parcel, `shipment.status` becomes `rto_received` and `orderStatus` becomes
`cancelled_by_admin`. An online or wallet payment is refunded in full (texts in 5.3).

`cancellationReason` is then a technical text, "Returned to origin (AWB …) and received at seller". When
`shipment?.status == "rto_received"`, show "The parcel could not be delivered and came back to the store" instead.

**No push and no socket event is sent for this last step.** The app learns it on the next load.

## 8.3 Coins

For a **cash** order that came back this way, coins used on it are not given back automatically today. Do not
write "coins returned" here; let the customer contact support.

For a **lost** parcel, nothing is refunded automatically. Support does it.

---

# 9. Push and socket

Push `data` values are strings. In all of these `orderId` is the order's **`_id`**; the number is in the title.

## 9.1 Customer

| What | Push `data.type` | Other data | Title | Socket |
|---|---|---|---|---|
| I cancelled | `order_cancelled` | `orderId`, `orderMongoId` | Order … cancelled | `order_status_update` |
| Store rejected a Shop order | `order_status_update` | `orderStatus` | *Store* couldn't accept order … | `order_status_update` |
| Store cancelled | `order_status_update` | `orderStatus` | Order … cancelled | `order_status_update` |
| Support cancelled | `order_status_update` | `orderStatus` | Order … cancelled | `order_status_update` |
| Quick order not accepted in time | `order_status_update` **[NEW]** | `orderStatus` | Order … was not accepted | `order_status_update` |
| Return approved | `return_update` | `returnId`, `orderId`, `status` | Return approved | None |
| Return rejected | `return_update` | same | Return not accepted | None |
| Refunded | `return_update` | same | Refund processed | None |
| Replaced | `return_update` | same | Replacement on its way | None |
| Delivery attempt failed | `order_status_update` | `shipmentStatus: "undelivered"` | Order … could not be delivered | `order_status_update` |
| Support asks about a failed attempt | `ndr` | `orderId`, `awb` | Delivery attempt failed | None |
| Going back to the store | `order_status_update` | `shipmentStatus: "rto_…"` | Order … is going back | `order_status_update` |

- Tap on `return_update`: open the order's return section with `orderId` and load 3.3. For a replacement it is the
  **first** order, not the new one.
- Asking for a return sends no push: show the answer yourself.
- While the customer waits on a Quick order, also load it when the app comes to the front and when
  `acceptanceDeadlineAt` has passed.

## 9.2 Seller

| What | Push `data.type` | Title |
|---|---|---|
| Customer cancelled | `order_cancelled` | Order … cancelled by the customer **[NEW text]** |
| Support cancelled | `order_status_update` | Order … cancelled |
| Own reject or cancel | `order_status_update` | Order … cancelled (a copy of your own action) |
| Quick order ran out of time | `order_status_update` **[NEW]** | Order … cancelled |
| Replacement order to send | `new_order` | Replacement order to send |
| Parcel coming back, lost, damaged | `order_status_update` with `shipmentStatus` | Order … is going back / Problem with order … |

None of the cancel notices is a new order: do not play the ringtone, and stop it if it is ringing for that `orderId`.

## 9.3 Delivery

| What | Push `data.type` | Socket |
|---|---|---|
| Customer cancelled | `order_status_update` **[NEW]** | `order_status_update` |
| Ringing offer cancelled | `order_taken`, `reason: "cancelled"` **[NEW]** | `order_claimed`, `reason: "cancelled"` |
| Store or support cancelled | `order_status_update` | `order_status_update` |
| Taken off the rider | `order_deassigned` | `order_deassigned` |

## 9.4 The socket event

`order_status_update` always has `orderId` and `orderMongoId`. It usually has `orderStatus`, and often `message`, `title`
and `note`. **Treat it as "load this order again".** At a store's or support's cancel it can be sent before the refund is
written, so a refund missing in the first load is not an error: show "Your refund is being processed".

---

# 10. Dart code

A starting point; it was not compiled in your app.

```dart
bool isCancelled(String status) => status.startsWith('cancelled');

String _s(dynamic v) => '${v ?? ''}';

bool isShop(Map<String, dynamic> o) => o['fulfilmentMode'] == 'standard';

bool hasCourier(Map<String, dynamic> o) => _s((o['shipment'] as Map?)?['awb']).isNotEmpty;

bool isReplacement(Map<String, dynamic> o) => (o['replacementOf'] as Map?)?['orderId'] != null;

const _beforePickup = {'created', 'confirmed', 'preparing', 'ready_for_pickup', 'reached_pickup'};

/// Same rule for the customer's Cancel and the seller's Reject / Cancel.
bool canCancel(Map<String, dynamic> o) =>
    _beforePickup.contains(_s(o['orderStatus'])) && !hasCourier(o) && !isReplacement(o);

/// Then ask GET /orders/:id/returns; only the backend knows the window.
bool mayHaveReturn(Map<String, dynamic> o) => isShop(o) && o['orderStatus'] == 'delivered';

/// Null: show nothing.
String? cancelledRefundText(Map<String, dynamic> o) {
  if (!isCancelled(_s(o['orderStatus']))) return null;
  final p = (o['payment'] as Map?) ?? const {};
  final r = (p['refund'] as Map?) ?? const {};
  final method = _s(p['method']);
  final amount = '₹${r['amount'] ?? 0}';
  if (method == 'cash') return 'No payment was taken.';
  if (r['status'] == 'processed') {
    return method == 'wallet'
        ? '$amount is back in your wallet.'
        : '$amount refunded to your original payment method. It can take 5 to 7 working days.';
  }
  if (r['status'] == 'failed') return 'Your refund needs a check. Our support team can help.';
  if (p['status'] == 'paid') return 'Your refund is being processed.';
  return null;
}

String returnText(Map<String, dynamic> r) {
  final refund = (r['refund'] as Map?) ?? const {};
  switch (_s(r['status'])) {
    case 'requested':
      return "Return requested. We'll review it soon.";
    case 'approved':
      final awb = _s((r['reverseShipment'] as Map?)?['awb']);
      return awb.isEmpty
          ? 'Approved. Our support team will contact you about the pickup.'
          : 'Approved. A courier will pick it up (AWB $awb).';
    case 'rejected':
      return 'Not accepted: ${_s(r['rejectionReason'])}';
    case 'received':
      return 'Items received. Your refund is being processed.';
    case 'replaced':
      return 'Replacement order ${_s((r['replacementOrder'] as Map?)?['orderReadableId'])}';
    case 'refunded':
      if (refund['status'] == 'not_applicable') return 'Return complete.';
      final to = {'wallet': 'added to your wallet', 'coins': 'refunded as coins'}[refund['method']] ??
          'refunded to your original payment method';
      return '₹${refund['amount']} $to.';
    default:
      return 'Return in progress.';
  }
}

/// Body for POST /orders/:id/returns.
Map<String, dynamic> returnBody({
  required List<({String itemId, String variantId, int quantity, String? swapTo})> items,
  required String reason,
  String comment = '',
  List<String> photos = const [],
  bool replacement = false,
  bool toCoins = false,
}) =>
    {
      'items': [
        for (final i in items)
          if (i.quantity > 0)
            {
              'itemId': i.itemId,
              'variantId': i.variantId,
              'quantity': i.quantity,
              if (replacement && i.swapTo != null) 'replacementVariantId': i.swapTo,
            },
      ],
      'reason': reason,
      if (comment.isNotEmpty) 'comment': comment,
      if (photos.isNotEmpty) 'photos': photos,
      'resolution': replacement ? 'replacement' : 'refund',
      'refundTo': toCoins ? 'coins' : 'original',
    };
```

---

# 11. What does not exist

Do not build a button for these. Each would need new work in the backend first.

| Not there | Instead |
|---|---|
| Return or replacement of a Quick order | Report a problem (part 4) |
| Cancelling only some items of an order | Cancel the whole order |
| Changing size or address after ordering | Cancel and order again |
| Customer withdrawing or editing a return | Contact support |
| Customer choosing a pickup date, or tracking the pickup | Text from 3.7 |
| Refund amount before the request is sent | It is in the answer |
| Refund to a bank account for a cash order | Wallet or coins |
| Seller approving, rejecting or receiving a return | Support does it |
| Seller cancelling a booked parcel | Support does it |
| Push to the seller about a return | Reload the list |
| Rider: "customer not available", "refused", "bring it back" | Call support |
| Choosing the refund destination when cancelling | Always the original method |

---

# 12. Test list

**Customer, cancel**

- [ ] Quick, cash, `created`: cancel. No refund text except "No payment was taken"
- [ ] Quick with a rider on the way, `ready_for_pickup`: cancel works
- [ ] Quick, `picked_up`: no Cancel button. An old screen gets the 400 and reloads
- [ ] Shop, courier booked: no Cancel button. It returns after the booking is cancelled
- [ ] Online paid: `refund.status` is `processed` in the answer
- [ ] Wallet paid: wallet balance is back at once
- [ ] Order with coins: coins are back
- [ ] Two stores in one checkout: cancel one, the other goes on
- [ ] Unpaid cart order: Pay again and Remove both work with `orderGroupId`
- [ ] Quick, not accepted in time, app closed: right text after opening

**Customer, return**

- [ ] Quick delivered: no Return, but Report a problem
- [ ] Shop delivered: Return with the right last date
- [ ] Return 1 of 2, then again: only 1 is offered
- [ ] Second request while one is open: 409, the open one is shown
- [ ] Replacement with an option that is out of stock: disabled
- [ ] iPhone HEIC photo uploads
- [ ] Cash order: label says wallet, refund arrives there
- [ ] Refund as coins: method `coins`
- [ ] Rejected: the reason shows and a new request is possible
- [ ] Replacement: new order shows "Free replacement", no bill, no Cancel
- [ ] Each `return_update` push opens the right order

**Seller**

- [ ] Reject a Shop order without a reason: asks for one
- [ ] "Other" without text: asks for text
- [ ] Cancel after accepting, both channels
- [ ] Customer cancels while the new-order alert rings: it stops
- [ ] Courier booked: no Cancel, hint to contact support
- [ ] Returns list has no buttons, and `finance.returned` shows after a refund
- [ ] Replacement order: no Accept, Reject or Cancel

**Delivery**

- [ ] Customer cancels, app open: trip closes
- [ ] Customer cancels, app closed: push arrives, trip is gone after opening
- [ ] Order is cancelled while the offer rings, app open and closed: it stops
- [ ] Accepting a cancelled offer: message, offer closes
- [ ] Emergency request with 5 letters: message
- [ ] After pickup: no Reject, but Call support

---

# 13. What the admin does

Not for the apps. It explains where the changes come from. All paths start with `/admin`.

| Step | Call | Effect |
|---|---|---|
| Return window | `PATCH /returns/settings` `{ "returnWindowDays": 7 }` | 0 to 90 days, at once for all orders |
| Approve | `POST /returns/:id/approve` `{ "bookPickup": true }` | `approved`; tries to book the pickup |
| Reject | `POST /returns/:id/reject` `{ "reason": "…" }` | `rejected`; possible until the item is received |
| Item is back | `POST /returns/:id/receive` | Stock back, then refund or replacement order |
| Cancel an order | `PATCH /orders/:orderId/reject` `{ "reason": "…" }` | `cancelled_by_admin`, refund |
| Refund by hand | `POST /orders/:orderId/refund` `{ "amount": 200 }` | Online and wallet orders only |
| Cancel a parcel | `POST /shipments/:orderId/cancel` | `awb` empty, order can be cancelled or booked again |
| Parcel is back | `POST /shipments/rto/:orderId/receive` | `cancelled_by_admin`, refund if prepaid |

To test the return flow you need someone with an admin login for approve and receive.

---

# 14. What changed on 31 December

| | Before | Now |
|---|---|---|
| Customer cancels, rider has the order | Socket only | Socket and push |
| Quick order not accepted in time | Socket only | Socket, and push to customer and seller |
| Cancelled while an offer rings | No signal | `order_claimed` and `order_taken` with `reason: "cancelled"` |
| Seller cancels a Quick order after pickup | Accepted | 400 |
| Seller or customer cancels a free replacement | Accepted, customer got nothing | 400 |
| Seller's push when the customer cancels | The customer's text | Its own text, with the reason |
| "Delivered" push of a Quick order | Said returns are easy | No longer mentions returns |
| Return: `refund.error`, `reverseShipment.error`, admin notes in `history` | Sent to the customer and seller | Not sent |
| Rider rejects after pickup | "Use emergency reassignment" | "Please call support" |
| `orderGroupId` for the checkout calls | - | Not changed in the backend. The first version of this guide wrongly said `checkoutId` |
