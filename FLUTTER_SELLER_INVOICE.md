# Flutter integration: seller invoice and shipping label (seller app)

When the seller hands an order to the delivery partner (or courier), the
seller app must offer **Generate invoice**. It creates a GST tax invoice and a
shipping label for that order and opens it as a printable PDF.

This feature touches only the **seller app**. The customer app and the
delivery app do not change.

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) first: base URL, response
envelope and tokens. Every path below is under `/api/v1`. Every call needs the
seller's access token (`Authorization: Bearer <token>`) and the `x-device-id`
header, as for every other seller call.

| Environment | API base |
| --- | --- |
| Staging (test here first) | `https://staging.sopovi.com/api/v1` |
| Live | `https://sopovi.com/api/v1` |

---

## 1. What the seller sees

The printed page is A4. The **shipping label** is on the top half. Below a
"Fold here" line is the **tax invoice**. It looks like a marketplace label
and invoice:

| Top half: shipping label | Bottom half: tax invoice |
| --- | --- |
| Customer name and address (no phone number) | Bill to / Ship to, place of supply |
| "If undelivered, return to": the store's name, address and pin code | Sold by: store name and GSTIN |
| Black bar: **COD: Collect Rs.X**, or **PREPAID: Do not collect cash** | Order no., invoice no., order date, invoice date |
| Carrier ("Sopovi Delivery", or the courier for standard orders) and the rider's name | One row per item: HSN, qty, gross, discount, taxable value, GST, total |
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
  time of the order.
- **HSN codes:**
  - Taken from the product if the seller saved one before.
  - The seller can add or change them until the order is delivered (see 3.3).
  - A code entered once is remembered on the product for the next orders.
- **Customer phone:** never printed on the label. The rider sees it in their
  own app.

---

## 2. Where the button goes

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
  - You can also call `GET /seller/orders/:orderId/invoice` (section 3.2): it
    returns 404 with `INVOICE_NOT_GENERATED` until then.
- On `delivered` the invoice can still be viewed and reprinted, but HSN codes
  and the note can no longer be changed.

Suggested flow:

```
Order detail (ready_for_pickup)
  └─ [Generate invoice]  → POST /seller/orders/:id/invoice
        ├─ 201/200 → show preview screen (section 4)
        │     ├─ [Print]     → download PDF → system print dialog
        │     ├─ [Share]     → download PDF → share sheet (WhatsApp, printer app…)
        │     └─ [Edit HSN]  → POST again with { hsn, note } → refresh preview
        └─ 400 → show `message` (see 3.4)
```

---

## 3. Endpoints

`:orderId` accepts either the Mongo `_id` or the readable order number
(`order_id`, for example `ORD-643999278536`), the same as
`GET /seller/orders/:orderId`.

### 3.1 Generate (or update) the invoice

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

Both return the full invoice (3.2):

```json
{ "success": true, "message": "Invoice generated", "data": { "invoice": { "...": "see 3.2" } } }
```

Two taps at the same moment still give **one** number; the backend handles
it. It is still good practice to disable the button while the call runs.

### 3.2 Read the invoice (JSON)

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

### 3.3 Download the PDF

`GET /seller/orders/:orderId/invoice/pdf`

- **Response:** `application/pdf` (binary), A4, one page for normal orders.
- **`?download=1`:** sends `Content-Disposition: attachment` with a file name
  like `invoice-INV2627-00001-ORD-643999278536.pdf`. Without it the PDF is
  `inline`.
- **No invoice yet:** 404 (JSON body, `INVOICE_NOT_GENERATED`). Call
  POST first.
- **Login:** the URL needs the seller token, so **do not** open it with
  `url_launcher` in a browser. Download the bytes with your HTTP client and
  hand them to the printing or share plugin (section 4).

### 3.4 Errors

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

---

## 4. Printing and sharing in Flutter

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
- **Thermal printers:** the PDF is A4. For 4×6 inch label printers, either let
  the printer app scale it, or draw your own label from `data.invoice.label`.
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

---

## 5. Checklist (seller app)

- [ ] **Generate invoice** button on order detail for the statuses in
      section 2; prominent at `ready_for_pickup` / `reached_pickup`.
- [ ] The button becomes **View / print invoice** once `invoice.number` is
      on the order.
- [ ] Tap → `POST …/invoice` → download `…/invoice/pdf` with the token →
      print dialog or share sheet.
- [ ] The button is disabled while the call runs (no double taps).
- [ ] Preview shows the COD amount clearly (`label.codAmount`), or
      "Prepaid".
- [ ] Edit HSN codes and note; hidden when `editable` is `false`.
- [ ] Errors from section 3.4 shown with the server `message`; no hardcoded
      texts that contradict it.
- [ ] Missing GSTIN hint (`seller.gstin` empty) → link to Profile →
      Documents.
- [ ] PDF is never opened through a browser URL (it needs the token).

---

## 6. Testing on staging

Use a demo store and order on `https://staging.sopovi.com` (see
[FLUTTER_INTEGRATION.md](FLUTTER_INTEGRATION.md) section 5 for the logins).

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

## 7. Questions

Backend questions: ask the backend team with the order number, the request
and the response body. The invoice data comes only from the order and the
store's profile (name, address, GSTIN). A wrong address or GSTIN is fixed in
the store profile, not in the app.
