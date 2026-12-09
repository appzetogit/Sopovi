# Flutter integration: admin-controls release (Phases 0–8)

What the **customer (user) app**, **delivery (rider) app** and **seller app**
must change for the release that went live on sopovi.com on 8 Dec 2026.

Read [API_CONVENTIONS.md](API_CONVENTIONS.md) first (base URL, response
envelope, tokens, push). The full endpoint lists stay in
[USER_APP_API.md](USER_APP_API.md), [SELLER_API_SPEC.md](SELLER_API_SPEC.md)
and [DELIVERY_API_SPEC.md](DELIVERY_API_SPEC.md). This file covers only what
is new or changed. Every path is under `/api/v1`.

| Environment | API base |
| --- | --- |
| Staging (test here first) | `https://staging.sopovi.com/api/v1` |
| Live | `https://sopovi.com/api/v1` |

---

## 1. Which phase needs app work

Most phases were admin-panel only. Only Phase 3 (with Phase 4) and Phase 7
touch the apps.

| Phase | What it added | User app | Delivery app | Seller app |
| --- | --- | --- | --- | --- |
| 0–1 | Admin roles and staff IDs | — | — | — |
| 2 | Activity log | Send `x-device-id` (section 2) | Send `x-device-id` | Send `x-device-id` |
| 3 | Account status + per-document KYC | — | **Yes** (section 3) | **Yes** (section 3) |
| 4 | Maker-checker approvals | — | Same screens as Phase 3 | Same screens as Phase 3 |
| 5 | Zone / pincode access for staff | — | — | — |
| 6 | Admin 2FA and sessions | — | — | — |
| 7 | Resellers (affiliate links, commission, payouts) | **Yes** (section 4) | — | — |
| 8 | Tests, migration, demo data | — | — | — |

Priority order: Phase 3 in the seller and delivery apps first (a suspended or
rejected partner is signed out by the server, so the app must handle it),
then Phase 7 in the user app.

---

## 2. All apps: the `x-device-id` header

Send one stable id per install on **every** request:

```
x-device-id: <uuid generated once at first launch, kept in secure storage>
```

- Generate a UUID v4 on first launch; store it in `flutter_secure_storage`;
  never change it unless the app is reinstalled.
- The activity log records it, the first-order guard uses it, and the
  reseller fraud check (Phase 7) uses it to spot many orders from one phone.
- Add it once in the Dio interceptor:

```dart
class DeviceIdInterceptor extends Interceptor {
  DeviceIdInterceptor(this.deviceId);
  final String deviceId;

  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    options.headers['x-device-id'] = deviceId;
    handler.next(options);
  }
}
```

---

## 3. Phase 3 + 4: account status and document checks (seller app, delivery app)

### 3.1 What changed

Stores and riders now have one **account status** instead of the old
approved / pending / rejected flag, and **each document is checked on its
own**. An admin can reject only the PAN photo, for example, and ask for that
one again.

With maker-checker (Phase 4) one person checks documents and a second person
activates. For the app this only means the account may stay in
`pending` / `under_review` a little longer. Nothing else changes.

| `accountStatus` | Label to show | Can log in? | What the app shows |
| --- | --- | --- | --- |
| `draft` | Draft | Seller: no / Rider: no | "Your application is being prepared" (created by an admin, not yet submitted) |
| `pending` | Pending review | Seller: no\* / Rider: no | "Waiting for verification" |
| `under_review` | Under review | Seller: no\* / Rider: no | "We are checking your documents" |
| `on_hold` | On hold | **Seller: yes** / Rider: no | Reason from `statusReason`; seller can fix details |
| `need_reupload` | Needs re-upload | **Yes (both)** | Documents screen with the rejected ones highlighted |
| `active` | Active | Yes | Normal app |
| `suspended` | Suspended | No | Reason + "Contact support" |
| `rejected` | Rejected | No | Reason + "Contact support" |

\* A seller that was approved before (or already has orders) and is moved
back to `pending` for a profile change can still log in, as before.

The old `status` field is still sent and kept in step (`approved`,
`pending`, `rejected`; riders also `deactivated`). **Switch the app to
`accountStatus`**; keep reading `status` only as a fallback for old builds.

### 3.2 Login: what each app now receives

**Seller app** — `POST /auth/seller/verify-otp`

- `active`, `need_reupload`, `on_hold` → tokens as usual. Read
  `seller.accountStatus` and `seller.statusReason` from the login response
  (also in `GET /auth/me`).
- `suspended`, `rejected`, new `pending` → **401** with a readable
  `message`, for example
  `Your store has been suspended: Repeated late deliveries. Please contact support.`
  Show `message` as is; do not retry.

**Delivery app** — `POST /auth/delivery/verify-otp`

- `active` and `need_reupload` → tokens as usual; the rider object carries
  `accountStatus`.
- Anything else → **200 without tokens**:

```json
{
  "pendingApproval": true,
  "isRejected": false,
  "accountStatus": "on_hold",
  "statusReason": "Licence photo is cut off",
  "rejectionReason": "Licence photo is cut off",
  "message": "Your account is pending admin verification. You will be notified once approved."
}
```

`isRejected: true` for `rejected` and `suspended`. Route to a "waiting" or
"not approved" screen using `accountStatus`, and show `statusReason` when
present.

### 3.3 New: read your own status and documents

| App | Method | Path | Auth |
| --- | --- | --- | --- |
| Seller | GET | `/seller/kyc` | SELLER token |
| Delivery | GET | `/delivery/kyc` | DELIVERY_PARTNER token |

Response `data`:

```json
{
  "accountStatus": "need_reupload",
  "statusLabel": "Needs re-upload",
  "statusReason": "Please upload a clear PAN photo",
  "documents": [
    { "key": "pan", "label": "PAN card", "required": true, "present": true,
      "status": "rejected", "reason": "PAN photo is blurred",
      "submittedAt": "2026-12-08T10:01:00.000Z", "reviewedAt": "2026-12-08T10:20:00.000Z" },
    { "key": "bank", "label": "Bank details", "required": true, "present": true,
      "status": "verified", "reason": null, "submittedAt": null, "reviewedAt": "2026-12-08T10:21:00.000Z" }
  ],
  "toFix": [ { "key": "pan", "label": "PAN card", "status": "rejected", "reason": "PAN photo is blurred", "required": true, "present": true } ]
}
```

Document `status`: `missing` (not uploaded), `pending` (uploaded, not
checked), `verified`, `rejected` (`reason` says why). `toFix` lists the
rejected ones and the required ones still missing: show these first.

Document keys:

| App | `key` | Label | Required | Fields that make it up |
| --- | --- | --- | --- | --- |
| Seller | `pan` | PAN card | Always | `panNumber`, `nameOnPan`, `panImage` |
| Seller | `gst` | GST certificate | When `gstRegistered` is true | `gstNumber`, `gstLegalName`, `gstAddress`, `gstImage` |
| Seller | `fssai` | FSSAI licence | When a number or image is given | `fssaiNumber`, `fssaiExpiry`, `fssaiImage` |
| Seller | `bank` | Bank details | Always | `accountNumber`, `ifscCode`, `accountHolderName`, `upiId`, `upiQrImage` |
| Rider | `aadhaar` | Aadhaar card | Always | `aadharNumber`, `aadharPhoto` |
| Rider | `pan` | PAN card | When given | `panNumber`, `panPhoto` |
| Rider | `licence` | Driving licence | Always | `drivingLicenseNumber`, `drivingLicensePhoto` |
| Rider | `rc` | Vehicle RC | When given | `rcNumber`, `rcPhoto` |
| Rider | `selfie` | Selfie | When given | `selfiePhoto` |
| Rider | `bank` | Bank details | Always | bank account / UPI |

### 3.4 Re-upload a rejected document

Changing a document's fields resets that document to `pending`. When **every**
rejected document has been replaced, the server moves the account from
`need_reupload` back to `pending` by itself. There is no separate "submit"
call.

**Seller app**

1. Upload the new image: `POST /seller/upload-attachment` (multipart, field
   `file`) → returns the file URL.
2. Save it: `PATCH /seller/profile` (JSON) with the changed fields, e.g.
   `{ "panImage": "<url>", "panNumber": "ABCDE1234F", "nameOnPan": "Ravi Kumar" }`.
   Bank: `accountNumber`, `ifscCode`, `accountHolderName`, `upiId`,
   `upiQrImage`.
3. Call `GET /seller/kyc` again and refresh the screen.

**Delivery app**

1. `PATCH /delivery/profile` (multipart) with the new file in its field
   (`aadharPhoto`, `panPhoto`, `drivingLicensePhoto`, `rcPhoto`,
   `selfiePhoto`, `profilePhoto`) and changed numbers (`aadharNumber`,
   `panNumber`, `drivingLicenseNumber`, `rcNumber`).
2. Bank: `PATCH /delivery/profile/bank-details` (multipart allowed for
   `upiQrCode`).
3. Call `GET /delivery/kyc` again.

Files: JPEG/PNG, max 20 MB each for riders. Compress camera photos to about
1600 px on the long side before upload.

### 3.5 Push and inbox notifications

When an admin changes the status the server sends a push **and** an inbox
item. Push `data`:

```json
{ "type": "account_need_reupload", "accountStatus": "need_reupload", "reason": "Please upload a clear PAN photo" }
```

`type` is one of `account_active`, `account_on_hold`,
`account_need_reupload`, `account_rejected`, `account_suspended`.

On tap / on receipt:

| `type` | Seller app | Delivery app |
| --- | --- | --- |
| `account_active` | Refresh profile; open home | Ask the rider to log in again if they have no token |
| `account_on_hold` | Open status screen | Open waiting screen |
| `account_need_reupload` | Open documents screen | Ask to log in → documents screen |
| `account_rejected`, `account_suspended` | Clear tokens → status screen | Clear tokens → status screen |

Inbox items have `source: "ACCOUNT_STATUS"` and
`metadata: { accountStatus, reason, documents: ["PAN card"] }`.

### 3.6 Suspended or rejected while logged in

The server signs the partner out everywhere: refresh tokens are deleted and
the rider is set offline. The next API call returns **401** and refresh fails.

- Treat 401-then-failed-refresh as "signed out": clear tokens, then call the
  login screen, which will show the suspension message from 3.2.
- Rider app: stop location updates and the online toggle when this happens.

### 3.7 Phase 3 checklist

**Seller app**
- [ ] Read `accountStatus` / `statusReason` from login and `/auth/me`.
- [ ] Show the 401 login `message` as is for suspended / rejected / pending.
- [ ] Status screen for `on_hold` and `need_reupload` after login.
- [ ] Documents screen from `GET /seller/kyc`; `toFix` first, reasons in red.
- [ ] Re-upload with `upload-attachment` + `PATCH /seller/profile`, then refresh.
- [ ] Handle push `type` values `account_*`.
- [ ] On 401 with failed refresh: clear session, go to login.

**Delivery app**
- [ ] Handle `pendingApproval: true` (no tokens) using `accountStatus`.
- [ ] `need_reupload` gets tokens: open the documents screen first.
- [ ] Documents screen from `GET /delivery/kyc`.
- [ ] Re-upload with `PATCH /delivery/profile` (multipart) and `/profile/bank-details`.
- [ ] Handle push `type` values `account_*`.
- [ ] On 401 with failed refresh: stop tracking, clear session, go to login.

---

## 4. Phase 7: resellers (user app)

### 4.1 What it is

Any customer can become a **reseller** inside the user app. They share links
to products. When someone opens the link and orders within the window
(7 days by default), the reseller earns a commission. Commission is
**pending** until the order's return window is over, then **confirmed**.
Cancel, return or refund **reverses** it. Confirmed money can be withdrawn
as a payout to a verified bank account or UPI ID.

The user app has three jobs:

1. **Track links**: when the app opens from a link with `ref=CODE`, record
   it and send it with the next order.
2. **Reseller panel**: sign-up, PAN and payout details, share link, balance,
   orders, payouts.
3. **Send `x-device-id`** (section 2) so the fraud check works.

### 4.2 Link tracking

Reseller links look like:

```
https://sopovi.com/?ref=RIYA37649
https://sopovi.com/product/<productId>?ref=RIYA37649
```

Do not confuse with the **customer referral** link
`https://sopovi.com/auth/login?ref=<userId>`, which stays as before (`ref`
on `verify-otp`). Rule: `ref` on `/auth/login` = customer referral; `ref` on
any other path = reseller link.

When the app is opened from a reseller link (app link / deep link, or a link
opened inside the app):

1. `POST /reseller-links/click` (no token needed)

   ```json
   { "code": "RIYA37649", "target": "/product/66f0..." }
   ```

   Response `data`:

   ```json
   { "clickId": "6b17e1c2f0a1b2c3d4e5f601", "code": "RIYA37649", "expiresAt": "2026-12-15T10:00:00.000Z" }
   ```

   `clickId: null` means the code is unknown or the programme is off: store
   nothing.
2. Save `{ clickId, expiresAt }` in local storage. A newer click replaces an
   older one.
3. On checkout, if a saved click has not expired, add `resellerRef`:

   ```json
   POST /orders/checkout
   { "items": [...], "deliveryAddress": {...}, "fulfilmentMode": "quick",
     "paymentMethod": "cash", "resellerRef": "6b17e1c2f0a1b2c3d4e5f601" }
   ```

   Same field on `POST /orders` if the app still uses the single-order call.
4. Keep the click after the order: further orders in the window also count.
   Delete it once `expiresAt` has passed.

Attribution never blocks an order: a wrong or expired `resellerRef` is
ignored.

```dart
Future<void> captureResellerLink(Uri uri) async {
  final code = uri.queryParameters['ref'];
  if (code == null || code.isEmpty || uri.path.startsWith('/auth/login')) return;
  final res = await dio.post('/reseller-links/click', data: {'code': code, 'target': uri.path});
  final d = res.data['data'];
  if (d?['clickId'] != null) {
    await prefs.setString('reseller_ref', jsonEncode({'clickId': d['clickId'], 'expiresAt': d['expiresAt']}));
  }
}

String? currentResellerRef() {
  final raw = prefs.getString('reseller_ref');
  if (raw == null) return null;
  final m = jsonDecode(raw);
  if (DateTime.parse(m['expiresAt']).isBefore(DateTime.now())) {
    prefs.remove('reseller_ref');
    return null;
  }
  return m['clickId'];
}
```

### 4.3 Reseller panel endpoints

All need the customer (USER) token. Base: `/reseller`.

| Method | Path | Body | Purpose |
| --- | --- | --- | --- |
| GET | `/reseller/me` | — | Panel data: reseller, documents, balance, programme rules |
| POST | `/reseller/signup` | see below | Create the reseller ID |
| PATCH | `/reseller/me` | details, `submit?` | Save PAN / payout details; `submit: true` sends a draft for review |
| GET | `/reseller/commissions` | `?status=&limit=` | Orders through the links and their commission |
| GET | `/reseller/payouts` | — | Payout history |
| POST | `/reseller/payouts` | `{ amount, method? }` | Ask for a payout |

**`GET /reseller/me`**, not a reseller yet:

```json
{ "reseller": null,
  "program": { "enabled": true, "signupMode": "open", "defaultRate": 5, "attributionDays": 7 } }
```

Show the "Become a reseller" screen. If `program.enabled` is false, show
"The reseller programme is closed right now". If `signupMode` is
`invite_only`, sign-up needs a referral code or an invite link (4.4).

**`GET /reseller/me`**, already a reseller:

```json
{
  "reseller": {
    "id": "6b17...", "name": "Riya Sharma", "code": "RIYA37649", "tier": "standard",
    "joinedVia": "open", "accountStatus": "active", "statusReason": null,
    "panNumber": "••••234F", "nameOnPan": "Riya Sharma", "hasPanImage": false,
    "accountNumber": "••••1012", "ifscCode": "ICIC0004321", "accountHolderName": "Riya Sharma", "upiId": "riya@okicici"
  },
  "kyc": { "accountStatus": "active", "statusLabel": "Active", "statusReason": null, "documents": [ ... ], "toFix": [] },
  "balance": { "pending": 75, "confirmed": 240, "reversed": 60, "paid": 100, "inPayout": 0, "available": 140, "orders": 4 },
  "program": { "enabled": true, "defaultRate": 5, "tierRate": 5, "tierLabel": "Standard", "attributionDays": 7, "minPayout": 100 }
}
```

- `kyc` has the same shape as section 3.3. Reseller document keys: `pan`
  and `bank`.
- Balance: show **Pending**, **Available** and **Paid**. `available` is what
  can be withdrawn now.
- The reseller account status uses the same values as section 3.1. Share
  links and payouts work only when `accountStatus` is `active`.

**`POST /reseller/signup`**

```json
{ "name": "Riya Sharma",
  "panNumber": "ABCDE1234F", "nameOnPan": "Riya Sharma",
  "accountNumber": "987654321012", "ifscCode": "ICIC0004321", "accountHolderName": "Riya Sharma",
  "upiId": "riya@okicici",
  "referralCode": "OPTIONAL_RESELLER_CODE", "inviteToken": "OPTIONAL_INVITE_TOKEN" }
```

- With PAN and (bank account or UPI) the ID goes straight to `pending`
  review; without them it is a `draft`: the user completes details later.
- Rules checked by the server (show its `message` on 400):
  PAN `ABCDE1234F`, IFSC `HDFC0001234`, account number 9–18 digits,
  UPI `name@bank`.
- Response: same shape as `GET /reseller/me`, HTTP 201.

**`PATCH /reseller/me`** — any of the fields above, plus `"submit": true`
to move a draft to review. Changing PAN or bank fields resets that document
to `pending` for the admin to check again.

**`GET /reseller/commissions`** item:

```json
{ "_id": "...", "orderCode": "ORD-5492436717", "orderAmount": 4800, "amount": 240,
  "status": "confirmed", "reason": "", "createdAt": "...", "confirmedAt": "...", "reversedAt": null,
  "items": [ { "name": "Silk Saree", "amount": 4800, "rate": 5, "commission": 240 } ] }
```

| Commission `status` | Show as | Meaning |
| --- | --- | --- |
| `pending` | Pending | Order placed; waits for delivery + return window |
| `confirmed` | Confirmed | Can be withdrawn |
| `reversed` | Reversed | Cancelled, returned or refunded (`reason` says which) |
| `rejected` | Not eligible | e.g. "Own order: no commission" |

**`POST /reseller/payouts`** — `{ "amount": 100 }` (`method: "upi"` to
force UPI; otherwise bank when an account exists). Errors (HTTP 400/403,
show `message`):

- below the minimum (`program.minPayout`, ₹100 by default);
- more than `balance.available`;
- a payout is already in progress;
- bank / UPI details not verified yet;
- reseller ID not active.

| Payout `status` | Show as |
| --- | --- |
| `requested` | Requested |
| `checker_pending` | Awaiting second approval |
| `approved` | Approved, being paid |
| `paid` | Paid (show `reference`, the bank UTR) |
| `rejected` | Rejected (show `reason`) |
| `cancelled` | Cancelled |

### 4.4 Joining by referral code or invite link

When the owner sets sign-up to invite-only, the user needs one of these:

```
https://sopovi.com/profile/reseller?join=RIYA37649      → referralCode
https://sopovi.com/profile/reseller?invite=<token>      → inviteToken
```

Open the reseller sign-up screen and send the value in `POST /reseller/signup`.
An invite link works once. Error 403 "Sign-up needs a reseller's referral
code or an invite link" means none was given.

### 4.5 Share link inside the app

Build the links from `reseller.code`:

- Store link: `https://sopovi.com/?ref=<code>`
- Product link: `https://sopovi.com/product/<productId>?ref=<code>` — add a
  "Share and earn" button on the product page when the user is an active
  reseller.
- "Invite resellers" link: `https://sopovi.com/profile/reseller?join=<code>`

Use `share_plus` for the share sheet.

### 4.6 Rules the app must not work around

- A reseller's **own** orders earn nothing (the server records them as
  `rejected`). Do not hide this in the UI; show "Not eligible".
- Many orders from one phone or address in 7 days are flagged for the admin.
  The app needs no logic for this, only the `x-device-id` header.
- Commission rates and the link window can change; always read them from
  `program` in `GET /reseller/me`, never hard-code 5 % or 7 days.

### 4.7 Push and inbox

When the admin changes the reseller account status, the user gets a push
with the same `data.type` values as section 3.5 and an inbox item linking to
`/reseller`. On tap, open the reseller panel.

### 4.8 Phase 7 checklist (user app)

- [ ] App links / deep links for `sopovi.com` paths with `ref=`.
- [ ] `POST /reseller-links/click`, store `clickId` + `expiresAt`.
- [ ] Add `resellerRef` to `POST /orders/checkout` (and `POST /orders`).
- [ ] `x-device-id` on every request.
- [ ] Profile → "Resell & Earn" entry.
- [ ] Sign-up screen (open / referral / invite), PAN + bank or UPI form.
- [ ] Panel: status, code, share links, balance (pending / available / paid).
- [ ] Orders list with commission status; payouts list with status and UTR.
- [ ] Payout request with server error messages shown as is.
- [ ] "Share and earn" on the product page for active resellers.

---

## 5. Testing on staging

Customer logins on staging use the default OTP. Demo data already exists:

| What | Login / value |
| --- | --- |
| Active reseller | Customer phone `9748808010`, code `RIYA37649` (₹140 available, 4 orders) |
| Demo customers | `9748838011`, `9748844012`, `9748851013` |
| Stores in every status | "Demo · Draft / Pending / Under Review / On Hold / Needs Re-upload / Active / Suspended / Rejected Store" |

To test a status change on the seller or delivery app, ask the backend team
to move a test account with the admin panel (KYC executive verifies, ops
lead decides), or register a new store / rider on staging.

Test cases:

1. Seller in `need_reupload` logs in → documents screen → re-upload PAN →
   status becomes `pending`.
2. Seller suspended while logged in → next call 401 → login shows the
   suspension message.
3. Rider `on_hold` logs in → `pendingApproval: true` with the reason.
4. Rider `need_reupload` → gets tokens → documents screen → re-upload →
   `pending`.
5. Push `account_active` → app refreshes and opens home.
6. Open `https://staging.sopovi.com/?ref=RIYA37649` in the app → order →
   order shows in Riya's panel as Pending.
7. Riya orders through her own link → "Not eligible".
8. Payout above available → server message shown; ₹100 payout → Requested.

## 6. Questions

Backend contact: the Sopovi backend team. If a response differs from this
file, the server is the source of truth; tell us and we update the file.
