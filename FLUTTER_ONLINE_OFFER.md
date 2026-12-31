# Flutter integration: online payment offer, `OfferOnline` (customer app)

**24 Dec 2026.** A customer who pays online gets money off the final bill, for example
**₹30**. Cash on Delivery and wallet orders pay the full bill.

| | COD | Online |
| --- | --- | --- |
| Items | 1,100.00 | 1,100.00 |
| GST | 220.00 | 220.00 |
| Platform fee | 12.00 | 12.00 |
| Delivery, GST included | 29.50 | 29.50 |
| **`OfferOnline`** | 0.00 | **−30.00** |
| **To pay (`grandTotal`)** | **1,361.50** | **1,331.50** |

The server does all the maths. The app sends the chosen payment method, shows the lines it
gets back, and opens Razorpay with the amount from the server.

> **Status on live, 24 Dec 2026** (`https://sopovi.com/api/v1`): the server code is released,
> but **online payment is off because the Razorpay keys are not added yet**. So today
> `payments.online` is `false`, `OfferOnline` is `0` and `onlineOffer` is `null`. That is the
> correct answer, not an error in the app. Everything appears by itself once the owner adds
> the keys. Staging does not have these fields. Your live report is answered in section 11.

This touches only the **customer app**. The seller and delivery apps do not change.

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) for the base URL, response envelope and
tokens. Every path below is under `/api/v1` and needs the customer's token.

**The short version**

1. Show only the payment options that are on: `payments` in `GET /settings/business`
   (section 4).
2. Send `paymentMethod` in every bill request, and ask for the bill again when the customer
   changes the method.
3. Show a line "Online payment offer −₹30" when `OfferOnline` is more than 0.
4. Show the offer next to the "Pay online" option, from `onlineOffer`.
5. Send the `OfferOnline` you showed when placing the order, and handle the 409 answer.
6. Never subtract ₹30 in the app, and never write "30" in the code. The admin can change
   the amount, set a minimum order or turn the offer off at any time.

---

## 1. The flow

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

---

## 2. The two fields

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

---

## 3. Get the bill

```http
POST /orders/checkout/calculate
```

```json
{
  "items": [
    { "itemId": "<productId>", "sellerId": "<sellerId>", "name": "Demo Kurta", "price": 1100, "quantity": 1 }
  ],
  "deliveryAddress": { "...": "as today" },
  "fulfilmentMode": "standard",
  "paymentMethod": "razorpay"
}
```

Only `paymentMethod` is new. Keep `couponCode`, `coins` and the other fields as they are.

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

---

## 4. What to show in the cart

### Which payment options

```http
GET /settings/business
```

No token needed. In `data`:

```json
{ "payments": { "online": false, "cashOnDelivery": true } }
```

| Field | `true` | `false` |
| --- | --- | --- |
| `payments.online` | Show "Pay online" | Hide it. The server refuses online orders |
| `payments.cashOnDelivery` | Show "Cash on Delivery" | Hide it. The server refuses cash orders |

- `online` is `true` only when the admin has it on **and** the Razorpay keys are on the server.
  (Before the fix of 24 Dec it ignored the keys and wrongly said `true`.)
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
GST                            ₹220.00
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

---

## 5. Place the order

```http
POST /orders/checkout
```

Send the same body as the bill request, plus the offer you showed:

```json
{
  "items": [ "...same as above..." ],
  "deliveryAddress": { "...": "as today" },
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

---

## 6. Errors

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

---

## 7. After the order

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

---

## 8. Dart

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

---

## 9. If the current app is not updated

It keeps working, but without `paymentMethod` the cart shows the full price (₹1,361.50) and
Razorpay then asks for ₹1,331.50. The customer pays less than shown, never more. Release the
update so both amounts match.

---

## 10. Checklist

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
| 14 | `payments.online` is `false` (live today) | "Pay online" is hidden, cash is selected, cash orders work |
| 15 | Online payment on, offer off in admin | "Pay online" is shown without offer text |
| 16 | Online payment is switched off while the cart is open, then place an online order | 400, message, options are updated, no order |

Case 14 can be tested on live now. The cases that pay online need the Razorpay keys.

---

## 11. Answers to the live report of 24 Dec 2026

**Report:** `razorpay` was sent, `onlineOfferAmount` was 30 and the minimum 11, the items were
₹548.90, and the server still answered `OfferOnline: 0`, `onlineOffer: null`, total 700.40.

**Cause:** the Razorpay keys are not on the live server. Without them nobody can pay online, so
no offer is sent. The app's request was correct and needs no change for this.

| Question | Answer |
| --- | --- |
| Which condition returns `null`? | Any one of: Razorpay keys missing (**this case**), online payment off in admin, offer amount empty or 0 |
| Why did `payments.online` say `true`? | A server mistake: it looked only at the admin switch. Fixed on live on 24 Dec; it now says `false` |
| Is the offer code fully on live? | Yes, since 4:42 PM that day, and all server processes were restarted after it |
| Are old settings used for the bill? | No. The amount and minimum are read from the database for every bill, without a restart |
| Is `paymentMethod` dropped on the way? | No, it reaches the offer calculation |

The same bill was calculated on the server with placeholder keys, used only inside that check.
The offer part matched the "expected answer" in the report:

| `paymentMethod` | `OfferOnline` | `onlineOffer` | To pay |
| --- | --- | --- | --- |
| `razorpay` | 30 | sent, `eligible: true` | 670.40 |
| `cash`, `wallet`, not sent | 0 | sent, `eligible: true` | 700.40 |

**When the keys are added** the owner will tell you. Check these first, then run section 10:

1. `GET /settings/business` gives `payments.online: true`.
2. The bill with `razorpay` has `OfferOnline` above 0, if the cart reaches the minimum order.
3. A small real order: Razorpay asks for exactly `grandTotal`.
