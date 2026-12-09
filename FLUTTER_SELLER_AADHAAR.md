# Seller app: Aadhaar card in onboarding (Flutter guide)

Every seller now has to give the owner's **Aadhaar card** during onboarding:

- the number;
- the name on the card;
- a front photo;
- a back photo.

An admin checks it in the KYC panel. **A store cannot be made live until Aadhaar is verified**, just like PAN and bank details.

Base URL: `https://sopovi.com/api/v1` (staging: `https://staging.sopovi.com/api/v1`)

---

## 1. Fields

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

A number that passes the check (for staging tests only): `2345 6789 0124`.

---

## 2. Onboarding screen (document step)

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

### 2a. Upload the photos in the background (recommended)

Upload each photo as soon as it is picked, the same way the app already does for PAN:

```
POST /seller/upload-attachment        (multipart, no login needed)
  file   = <image>
  folder = aadhaar
→ 200 { "success": true, "data": { "url": "https://…/sellers/aadhaar/…jpg" } }
```

Keep the returned URL and send it as `aadhaarFrontImage` / `aadhaarBackImage` in register.

### 2b. Register

`POST /seller/register` (multipart/form-data). Add these to the fields you already send:

```
aadhaarNumber      = 234567890124
nameOnAadhaar      = Ramesh Kumar
aadhaarFrontImage  = https://…/front.jpg   (URL from 2a)  — or the file itself
aadhaarBackImage   = https://…/back.jpg    (URL from 2a)  — or the file itself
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

---

## 3. Profile: read and edit

`GET /seller/current` (seller token) now also returns, inside the seller profile:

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

---

## 4. Verification status and re-upload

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

---

## 5. Admin side (for reference, already built on the web)

- **Admin → seller → KYC panel:** "Aadhaar card" appears with its number and both photos. The admin can **Verify**, or **Reject** with a reason.
- **"Approve / activate"** stays blocked while Aadhaar is missing, pending or rejected. The message reads "Still to verify: Aadhaar card".
- **Admin → Add Seller:** has the same four Aadhaar fields, all required.

**Existing live sellers** are not switched off. They show Aadhaar as "Not uploaded" in KYC. If such a store is suspended, it can only be reactivated once Aadhaar is uploaded and verified.

---

## 6. Test checklist (staging)

1. Type `1234 5678 9012`. It is refused: it starts with 1.
2. Type `2345 6789 0125`. It is refused: wrong check digit.
3. Type `2345 6789 0124`. It is accepted and shown in groups of 4.
4. Leave the back photo empty. Submit stays blocked.
5. Register with all four fields. The admin KYC panel shows Aadhaar as "Not checked", with the number and both photos.
6. The admin verifies PAN and bank but not Aadhaar. Activate is refused with "Aadhaar card".
7. The admin rejects Aadhaar ("Back photo is blurry") and requests a re-upload. The app shows the reason and the two upload buttons.
8. Upload a new back photo. The status goes back to "pending". The admin verifies, then activates. The store is live.
9. Kill the app midway through onboarding and reopen it. The Aadhaar fields and photos are restored, like PAN.
