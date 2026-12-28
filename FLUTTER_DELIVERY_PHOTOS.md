# Flutter integration: product photos at delivery (delivery app)

**28 Dec 2026.** At the customer's door the rider takes **1 to 5 photos** of the products.
Only then does the app let them finish the delivery. This replaces the old "tick every
product" list at pickup.

> **Status on live, 28 Dec 2026** (`https://sopovi.com/api/v1`): the upload endpoint is
> **released**. The compulsory switch is off (section 6). Staging was not updated, so
> there the upload answers 404. Section 7 says how to tell that 404 from a real one.

This touches only the **delivery app**. The customer and seller apps do not change, and they
never receive these photos.

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) for the base URL, tokens and token refresh.
Every path below is under `/api/v1` and needs the rider's token.

**The short version**

1. After the customer's OTP is verified, open the photo screen.
2. Send 1 to 5 photos in **one** multipart request, field name `photos`.
3. Every upload **replaces** the earlier photos. To add one, send the full set again.
4. Read `deliveryState.deliveryPhotos` when the app starts, so a rider who restarts is not
   asked again.
5. A photo URL can start with `/uploads/`. Put the site's address in front of it.
6. Show the server's `message` to the rider as it is, for every 400.

---

## 1. The flow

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

| Step | Call | Body | New? |
| --- | --- | --- | --- |
| 1 | `PATCH /delivery/orders/:orderId/reached-drop` | none | no |
| 2 | `POST /delivery/orders/:orderId/verify-drop-otp` | `{ "otp": "4321" }` | no |
| 3 | `POST /delivery/orders/:orderId/delivery-photos` | multipart | **yes** |
| 4 | Collect payment, only if unpaid (section 6) | | no |
| 5 | `PATCH /delivery/orders/:orderId/complete` | `{}` | no |

`confirm-pickup` does not change.

---

## 2. Upload the photos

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
  both (section 5).

### Sending again

The new set replaces the old one, and **the old files are deleted**, so old URLs stop working.

| Already saved | You send | On the order after |
| --- | --- | --- |
| nothing | A, B | A, B |
| A, B | A, B again (retry) | A, B, not four photos |
| A, B | C | C only |

So a retry is always safe. After each success, replace your list with `data.photos`. The
server accepts new photos until the order is delivered or cancelled.

---

## 3. Errors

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
| 401 | (varies) | Refresh the token and retry once. See API_CONVENTIONS.md |
| 403 | Not your order | Order moved to another rider. Reload the trips |
| 404 | Order not found | Reload the trips |
| 404 | not our JSON | The endpoint is not released. See section 7 |
| 413 | File is too large... (can also be an HTML page) | Make the photos smaller |
| 429 | Too many upload requests, please try again later. | Wait `retryAfterSeconds` from the answer. The normal limit is 60 uploads in 15 minutes |
| 5xx, timeout, no network | may not be JSON | Keep the photos, offer "Try again" |

Never read `message` without checking that the body is a JSON object: a proxy can answer with
HTML.

---

## 4. Read the saved photos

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

---

## 5. Dart code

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

---

## 6. Payment and finishing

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

---

## 7. A server without the endpoint

On a server that does not have the endpoint yet, such as staging, the upload gives a 404. Let the rider continue, so deliveries do not stop.
Those photos are **not saved**, so do not show "Photos saved".

There are two different 404s:

| Body | Meaning | App |
| --- | --- | --- |
| Not our JSON (for example an HTML page) | Endpoint not on this server | Continue without photos |
| `{ "success": false, "message": "Order not found" }` | Endpoint works, order does not exist | Show the message, reload the trips |

So **do not treat every 404 as "not available"**. Remove this fallback once the feature is live
and the compulsory switch is on.

---

## 8. Screen checklist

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

---

## 9. How to test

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

---

## 10. When something does not work

| Problem | Usual reason |
| --- | --- |
| "Please add a photo" although photos were sent | Wrong field name, or `Content-Type` was set by hand |
| Status 400 "Unexpected field" | A file field is not named `photos` |
| "Only JPEG and PNG" on iPhone | The file is HEIC. Set `imageQuality` and `maxWidth` in the picker |
| The photo does not load | The URL starts with `/uploads/`. Use `mediaUrl` from section 5 |
| Old URL gives 404 | A newer upload replaced it. Use the latest list |
| Retry throws an error in the app | The same `FormData` was sent twice. Build a new one |

When reporting a problem, send the order `_id`, the time, the status code and the answer body.
Do not send the rider's token.
