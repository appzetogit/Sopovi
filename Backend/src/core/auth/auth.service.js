import crypto from "crypto";
import axios from "axios";
import ms from "ms";
import { User, ensureUserPhoneIndex } from "../users/user.model.js";
import { Admin } from "../admin/admin.model.js";
import { AdminResetOtp } from "../admin/adminResetOtp.model.js";
import {
  isAdminSessionLive,
  revokeAdminSessions,
  ADMIN_SESSION_REVOKED_MESSAGE,
} from "../admin/adminSession.js";
import { Seller } from "../../modules/commerce/seller/models/seller.model.js";
import { DeliveryPartner } from "../../modules/commerce/delivery/models/deliveryPartner.model.js";
import { Order } from "../../modules/commerce/orders/models/order.model.js";
import { ReferralSettings } from "../../modules/commerce/admin/models/referralSettings.model.js";
import { ReferralLog } from "../../modules/commerce/admin/models/referralLog.model.js";
import { createOrUpdateOtp, verifyOtp } from "../otp/otp.service.js";
import { signAccessToken, signRefreshToken } from "./token.util.js";
import { RefreshToken } from "../refreshTokens/refreshToken.model.js";
import { ValidationError, AuthError, ServiceUnavailableError } from "./errors.js";
import { config } from "../../config/env.js";
import { logger } from "../../utils/logger.js";
import { sendAdminResetOtpEmail, isEmailConfigured, sendUserLoginOtpEmail } from "../../utils/email.js";
import mongoose from "mongoose";
import { creditReferralReward } from "../../modules/commerce/user/services/userWallet.service.js";
import { loadAdminAccess } from '../admin/adminAccess.js';
import { recordAudit } from '../audit/audit.service.js';
import { setAuditActor } from '../audit/auditContext.js';

/** What the admin panel needs to know about the signed-in admin's access. */
const adminAccessSummary = (access) => ({
  effectivePermissions: access?.effectivePermissions || {},
  isOwner: Boolean(access?.isOwner),
  adminRole: access?.role || null,
  adminLevel: access?.level ?? null,
  logScope: access?.logScope || "own",
  canCreateStaff: Boolean(access?.canCreateStaff),
});
import { isMobilePlatform } from "../../utils/platform.js";
import {
  detachFirebaseDeviceTokenEverywhere,
  replaceFirebaseDeviceToken,
  upsertFirebaseDeviceToken,
} from "../notifications/firebase.service.js";
import { assertStrongAdminPassword } from "../admin/adminPassword.js";
import { adminPasswordLogin, refreshAdminSession, endAdminSessionByToken } from "../admin/adminSecurity.service.js";
import {
  MAX_SELLER_SESSIONS,
  SESSION_REVOKED_MESSAGE,
  addSellerSession,
  isSessionVersionValid,
  removeSellerSession,
  revokeAllSellerSessions,
} from "./sessionVersion.js";

export { MAX_SELLER_SESSIONS, addSellerSession };

const ROLES = {
  USER: "USER",
  SELLER: "SELLER",
  DELIVERY_PARTNER: "DELIVERY_PARTNER",
  ADMIN: "ADMIN",
};

/**
 * Roles whose sessions are single-device, and whose push tokens must therefore be
 * single-device too. Admins are excluded because the panel is used across several
 * tabs and machines. Sellers are excluded because the owner and staff share one
 * phone number and may be signed in on up to MAX_SELLER_SESSIONS devices, all of
 * which should keep receiving pushes (their tokens are upserted, never duplicated).
 */
const SINGLE_DEVICE_ROLES = new Set([
  ROLES.USER,
  ROLES.DELIVERY_PARTNER,
]);

const saveLoginFcmToken = async ({ ownerType, ownerId, fcmToken, platform, ownerDoc }) => {
  if (!fcmToken || !ownerId) return;
  try {
    // For single-device roles, logging in already invalidated every earlier
    // session. Its push tokens have to go with it, or the signed-out device keeps
    // receiving pushes it can no longer act on. Multi-device roles add theirs.
    const save = SINGLE_DEVICE_ROLES.has(ownerType)
      ? replaceFirebaseDeviceToken
      : upsertFirebaseDeviceToken;

    await save({
      ownerType,
      ownerId: String(ownerId),
      token: fcmToken,
      platform,
    });
    // Keep in-memory doc in sync so a later ownerDoc.save() cannot clobber tokens.
    if (ownerDoc) {
      const field = isMobilePlatform(platform) ? "fcmTokenMobile" : "fcmTokens";
      const otherField = field === "fcmTokenMobile" ? "fcmTokens" : "fcmTokenMobile";
      const model =
        ownerType === ROLES.USER
          ? User
          : ownerType === ROLES.SELLER
            ? Seller
            : ownerType === ROLES.DELIVERY_PARTNER
              ? DeliveryPartner
              : null;
      if (model) {
        const fresh = await model.findById(ownerId).select("fcmTokens fcmTokenMobile").lean();
        if (fresh) {
          ownerDoc.fcmTokens = fresh.fcmTokens || [];
          ownerDoc.fcmTokenMobile = fresh.fcmTokenMobile || [];
          if (typeof ownerDoc.unmarkModified === "function") {
            ownerDoc.unmarkModified(field);
            ownerDoc.unmarkModified(otherField);
          }
        }
      }
    }
  } catch (err) {
    logger.warn({ err, ownerType, ownerId: String(ownerId) }, "Failed to save FCM token during login");
  }
};

/**
 * Invalidates every existing session for an account and returns the new version.
 *
 * Called on each successful login. The value goes into the JWT, and authMiddleware
 * rejects any token carrying an older one — so signing in on a new phone logs the
 * old one out on its very next request, instead of leaving one account live on two
 * devices.
 *
 * $inc is atomic, so two simultaneous logins get distinct versions and the later
 * one wins rather than both sharing a value.
 *
 * Deliberately NOT applied to admins: the panel is routinely used across several
 * browser tabs and machines, and evicting those would be a regression, not a
 * safeguard.
 */
const bumpTokenVersion = async (model, id) => {
  const updated = await model
    .findByIdAndUpdate(id, { $inc: { tokenVersion: 1 } }, { new: true })
    .select('tokenVersion')
    .lean();
  return Number(updated?.tokenVersion) || 0;
};

export const requestUserOtp = async (phone) => {
  if (!phone) {
    throw new ValidationError("Phone is required");
  }

  const otp = await createOrUpdateOtp(phone);
  // Only the fixed test code (USE_DEFAULT_OTP) is ever returned; a real OTP goes by SMS only.
  const shouldExposeOtp = config.useDefaultOtp;
  return shouldExposeOtp ? { otp } : {};
};

export const verifyUserOtpAndLogin = async (
  phone,
  otp,
  ref,
  fcmToken,
  platform,
  name,
) => {
  console.log(
    `[FCM-LOGIN] User login platform received: rawPlatform=${String(platform ?? "") || "<empty>"}, hasToken=${Boolean(fcmToken)}`,
  );
  const result = await verifyOtp(phone, otp);

  if (!result.valid) {
    throw new AuthError(result.reason || "OTP verification failed");
  }

  return loginVerifiedUser({
    findUser: () => User.findOne({ phone }),
    newUserFields: { phone },
    ref,
    fcmToken,
    platform,
    name,
  });
};

/**
 * Everything after a customer's code checked out, shared by phone and email
 * sign-in: find or create the account, then issue the tokens. `findUser` loads
 * the existing account (or null); `newUserFields` seeds a new one.
 */
const loginVerifiedUser = async ({ findUser, newUserFields, ref, fcmToken, platform, name, beforeCreate }) => {
  let userDoc = await findUser();

  // Ensure user exists and mark as verified on successful OTP.
  // Check if user is new or hasn't provided a name yet
  const needsNamePrompt = !userDoc || !userDoc.name || String(userDoc.name).trim() === "" || String(userDoc.name).toLowerCase() === "null";
  const isNewUser = needsNamePrompt;
  const trimmedName = typeof name === "string" ? name.trim() : "";

  if (!userDoc) {
    if (beforeCreate) await beforeCreate();
    userDoc = await User.create({
      ...newUserFields,
      isVerified: true,
      ...(trimmedName ? { name: trimmedName } : {}),
    });
  } else {
    let needsSave = false;
    if (!userDoc.isVerified) {
      userDoc.isVerified = true;
      needsSave = true;
    }
    if (trimmedName && !userDoc.name) {
      userDoc.name = trimmedName;
      needsSave = true;
    }
    if (needsSave) await userDoc.save();
  }

  // Block login for deactivated users
  if (userDoc.isActive === false) {
    throw new AuthError(
      "Your account has been deactivated. Please contact support.",
    );
  }

  // Update FCM token if provided
  if (fcmToken) {
    await saveLoginFcmToken({
      ownerType: ROLES.USER,
      ownerId: userDoc._id,
      fcmToken,
      platform,
      ownerDoc: userDoc,
    });
  }

  // Ensure referralCode exists (used for share links on older accounts).
  if (!userDoc.referralCode) {
    userDoc.referralCode = String(userDoc._id);
    await userDoc.save();
  }

  // Referral crediting: only for brand new accounts.
  const refRaw = typeof ref === "string" ? String(ref).trim() : "";
  if (isNewUser && refRaw) {
    try {
      if (mongoose.Types.ObjectId.isValid(refRaw)) {
        const referrerId = new mongoose.Types.ObjectId(refRaw);
        if (String(referrerId) !== String(userDoc._id)) {
          const [referrer, settingsDoc] = await Promise.all([
            User.findById(referrerId).select("_id referralCount").lean(),
            ReferralSettings.findOne({ isActive: true })
              .sort({ createdAt: -1 })
              .lean(),
          ]);

          if (referrer && settingsDoc) {
            const reward = Math.max(
              0,
              Number(settingsDoc.referralRewardUser) || 0,
            );
            const limit = Math.max(
              0,
              Number(settingsDoc.referralLimitUser) || 0,
            );

            if (
              reward > 0 &&
              limit > 0 &&
              Number(referrer.referralCount || 0) < limit
            ) {
              userDoc.referredBy = referrerId;
              await userDoc.save();

              const log = await ReferralLog.create({
                referrerId,
                refereeId: userDoc._id,
                role: "USER",
                rewardAmount: reward,
                status: "credited",
              });

              await Promise.all([
                User.updateOne(
                  { _id: referrerId },
                  { $inc: { referralCount: 1 } },
                ),
                creditReferralReward(referrerId, reward, {
                  role: "USER",
                  refereeId: String(userDoc._id),
                  referralLogId: String(log._id),
                }),
              ]);
            } else {
              await ReferralLog.create({
                referrerId,
                refereeId: userDoc._id,
                role: "USER",
                rewardAmount: reward,
                status: "rejected",
                reason:
                  reward <= 0
                    ? "reward_disabled"
                    : limit <= 0
                      ? "limit_disabled"
                      : "limit_reached",
              });
            }
          }
        }
      }
    } catch (e) {
      // Never fail login due to referral errors.
      logger?.warn?.({ err: e }, "Referral crediting failed (user)");
    }
  }

  const user = userDoc.toObject();
  const payload = {
    userId: user._id.toString(),
    role: user.role || "USER",
    tokenVersion: await bumpTokenVersion(User, user._id),
  };

  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);

  const ttlMs = ms(config.jwtRefreshExpiresIn || "7d");
  const expiresAt = new Date(Date.now() + ttlMs);

  await RefreshToken.create({
    userId: user._id,
    token: refreshToken,
    expiresAt,
  });

  return { accessToken, refreshToken, user, isNewUser };
};

/* ------------------------------------------------------------------ */
/* Customer sign-in by email: same OTP store, limits and tokens as the */
/* phone flow, with the code keyed as `email:<address>` and mailed.    */
/* ------------------------------------------------------------------ */

export const EMAIL_LOGIN_UNAVAILABLE = "Email sign-in isn't available right now. Please use your phone number.";
const EMAIL_SEND_FAILED = "We couldn't send the email. Please try again, or sign in with your phone number.";

const normalizeLoginEmail = (email) => String(email || "").trim().toLowerCase();
const emailOtpKey = (email) => `email:${email}`;
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Minutes a code stays valid, mirroring the expiry otp.service applies. */
const otpValidMinutes = () => {
  if (config.otpExpirySeconds) return Math.max(1, Math.round(config.otpExpirySeconds / 60));
  if (config.otpExpiryMinutes) return config.otpExpiryMinutes;
  return Math.max(1, Math.round(ms(config.otpExpiry || "5m") / 60000));
};

export const requestUserEmailOtp = async (email) => {
  const normalized = normalizeLoginEmail(email);
  if (!normalized) {
    throw new ValidationError("Email is required");
  }
  // Always a real emailed code, even when phone sign-in runs on the fixed test
  // code: an email address is often public, so 1234 would open any account.
  if (!isEmailConfigured()) {
    logger.warn("Email sign-in requested but SMTP is not configured (EMAIL_HOST, EMAIL_USER, EMAIL_PASS)");
    throw new ServiceUnavailableError(EMAIL_LOGIN_UNAVAILABLE);
  }

  await createOrUpdateOtp(emailOtpKey(normalized), {
    realOnly: true,
    deliver: async (_key, code) => {
      const sent = await sendUserLoginOtpEmail(normalized, code, otpValidMinutes());
      if (!sent) throw new ServiceUnavailableError(EMAIL_SEND_FAILED);
    },
  });
  return {};
};

export const verifyUserEmailOtpAndLogin = async (email, otp, ref, fcmToken, platform, name) => {
  const normalized = normalizeLoginEmail(email);
  if (!normalized) {
    throw new ValidationError("Email is required");
  }
  const result = await verifyOtp(emailOtpKey(normalized), otp);
  if (!result.valid) {
    throw new AuthError(result.reason || "OTP verification failed");
  }

  return loginVerifiedUser({
    // Case-insensitive: older accounts (profile edits, the shop import) may
    // have kept the address as typed. Oldest account wins if there are several.
    findUser: () =>
      User.findOne({
        email: new RegExp(`^${escapeRegex(normalized)}$`, "i"),
        role: { $in: [ROLES.USER, null] },
      }).sort({ createdAt: 1 }),
    newUserFields: { email: normalized, phone: "" },
    beforeCreate: ensureUserPhoneIndex,
    ref,
    fcmToken,
    platform,
    name,
  });
};

const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

/**
 * Checks a Google ID token with Google and returns the account it proves.
 * Google checks the signature and expiry; we check the token was issued to one of
 * OUR client IDs (else a token from any other site using Google sign-in could be
 * replayed here) and that Google has verified the email we match accounts on.
 */
export const verifyGoogleIdToken = async (idToken) => {
  const allowedAudiences = config.googleClientIds || [];
  if (allowedAudiences.length === 0) {
    logger.warn("Google sign-in refused: GOOGLE_CLIENT_IDS is not set");
    throw new AuthError("Google sign-in isn't available right now");
  }

  let info;
  try {
    const res = await axios.get("https://oauth2.googleapis.com/tokeninfo", {
      params: { id_token: idToken },
      timeout: 8000,
    });
    info = res.data || {};
  } catch (err) {
    logger.warn(
      { err: err?.response?.data || err?.message },
      "Google tokeninfo verification failed"
    );
    throw new AuthError("Google authentication failed or token expired");
  }

  if (!allowedAudiences.includes(String(info.aud || ""))) {
    logger.warn({ aud: info.aud }, "Google sign-in refused: token issued to another app");
    throw new AuthError("Google authentication failed or token expired");
  }
  if (!GOOGLE_ISSUERS.has(String(info.iss || ""))) {
    throw new AuthError("Google authentication failed or token expired");
  }
  if (Number(info.exp) * 1000 <= Date.now()) {
    throw new AuthError("Google authentication failed or token expired");
  }
  const emailVerified = info.email_verified === true || info.email_verified === "true";
  if (!info.sub || !info.email || !emailVerified) {
    throw new AuthError("Could not verify Google account email");
  }

  return {
    email: String(info.email).trim().toLowerCase(),
    googleId: String(info.sub),
    name: info.name || info.given_name || "",
    picture: info.picture || "",
  };
};

export const loginUserWithGoogle = async ({
  idToken,
  // The email always comes from the verified token, never from the request.
  name,
  photoUrl,
  ref,
  fcmToken,
  platform,
}) => {
  if (!idToken) {
    throw new ValidationError("Google ID token is required");
  }

  const verifiedPayload = await verifyGoogleIdToken(idToken);

  const normalized = normalizeLoginEmail(verifiedPayload.email);
  const userGoogleId = verifiedPayload.googleId;
  const userName = verifiedPayload.name || name || "";
  const userPicture = verifiedPayload.picture || photoUrl || "";

  return loginVerifiedUser({
    findUser: () =>
      User.findOne({
        $or: [
          { googleId: userGoogleId },
          { email: new RegExp(`^${escapeRegex(normalized)}$`, "i") },
        ],
        role: { $in: [ROLES.USER, null] },
      }).sort({ createdAt: 1 }),
    newUserFields: {
      email: normalized,
      googleId: userGoogleId,
      profileImage: userPicture,
      phone: "",
    },
    beforeCreate: ensureUserPhoneIndex,
    ref,
    fcmToken,
    platform,
    name: userName,
  });
};

/**
 * Admin sign-in, step 1 (email + password). Lockout, 2FA and device sessions
 * live in core/admin/adminSecurity.service.js; this returns either the tokens or
 * the 2FA step to do next ({ twoFactorRequired | twoFactorSetupRequired, challengeToken }).
 */
export const adminLogin = (email, password) => adminPasswordLogin(email, password);

export const requestSellerOtp = async (phone) => {
  if (!phone) {
    throw new ValidationError("Phone is required");
  }
  const otp = await createOrUpdateOtp(phone);
  // Only the fixed test code (USE_DEFAULT_OTP) is ever returned; a real OTP goes by SMS only.
  const shouldExposeOtp = config.useDefaultOtp;
  return shouldExposeOtp ? { otp } : {};
};

export const verifySellerOtpAndLogin = async (phone, otp, fcmToken, platform) => {
  console.log(
    `[FCM-LOGIN] Seller login platform received: rawPlatform=${String(platform ?? "") || "<empty>"}, hasToken=${Boolean(fcmToken)}`,
  );
  const result = await verifyOtp(phone, otp);
  if (!result.valid) {
    throw new AuthError(result.reason || "OTP verification failed");
  }

  // Sellers may store ownerPhone with country code or formatting.
  // Match by exact phone, last-10 digits, or suffix match to avoid false "needsRegistration".
  const digits = String(phone || "").replace(/\D/g, "");
  const last10 = digits.slice(-10);
  const phoneCandidates = [phone, digits, last10].filter(Boolean);
  const phoneOrFields = (field) => [
    { [field]: { $in: phoneCandidates } },
    ...(last10 ? [{ [field]: { $regex: new RegExp(last10 + "$") } }] : []),
  ];

  console.log(`[AUTH] Verifying OTP for seller phone: ${phone}`);
  const seller = await Seller.findOne({
    $or: [
      ...phoneOrFields("ownerPhone"),
      ...phoneOrFields("primaryContactNumber"),
    ],
  });

  console.log(`[AUTH] Seller lookup result:`, seller ? { id: seller._id, status: seller.status, name: seller.sellerName } : "NOT FOUND");

  if (!seller) {
    console.log(`[AUTH] No seller found. Returning needsRegistration: true`);
    // Phone has been successfully verified, but no seller exists yet.
    // Frontend will use this to redirect into registration/onboarding.
    return {
      needsRegistration: true,
      phone,
    };
  }

  // Update FCM token if provided
  if (fcmToken) {
    await saveLoginFcmToken({
      ownerType: ROLES.SELLER,
      ownerId: seller._id,
      fcmToken,
      platform,
      ownerDoc: seller,
    });
  }

  // Allow login for previously-operational sellers even if they are temporarily
  // moved to "pending" due to profile-change review requests.
  // Asked to upload documents again, or on hold: let them in to see why and fix it.
  const sellerAccount = seller.accountStatus;
  const canFixDocuments = sellerAccount === "need_reupload" || sellerAccount === "on_hold";
  if (sellerAccount === "suspended") {
    throw new AuthError(
      `Your store has been suspended${seller.statusReason || seller.rejectionReason ? `: ${seller.statusReason || seller.rejectionReason}` : "."} Please contact support.`,
    );
  }
  if (seller.status && seller.status !== "approved" && !canFixDocuments) {
    if (seller.status === "pending") {
      const hasHistoricalApproval = Boolean(seller.approvedAt);
      const hasOperationalHistory = await Order.exists({
        sellerId: seller._id,
      });

      // New onboarding requests (no approval + no orders) must stay blocked.
      if (!hasHistoricalApproval && !hasOperationalHistory) {
        throw new AuthError("Your store registration is pending approval.");
      }
    } else {
      throw new AuthError(
        seller.rejectionReason
          ? `Your store registration was not approved: ${seller.rejectionReason}. Please contact support.`
          : "Your store registration has been rejected. Please contact support.",
      );
    }
  }

  // Postpaid subscription model: no onboarding payment or subscription purchase
  // is required to use the platform — dues are billed at each month end.

  const payload = {
    userId: seller._id.toString(),
    role: ROLES.SELLER,
    // Multi-device: opens one of MAX_SELLER_SESSIONS slots, evicting the oldest.
    tokenVersion: await addSellerSession(seller._id),
  };
  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);
  const ttlMs = ms(config.jwtRefreshExpiresIn || "7d");
  const expiresAt = new Date(Date.now() + ttlMs);

  await RefreshToken.create({
    userId: seller._id,
    token: refreshToken,
    expiresAt,
  });

  return {
    accessToken,
    refreshToken,
    user: seller,
    needsRegistration: false,
  };
};

export const requestDeliveryOtp = async (phone) => {
  if (!phone) {
    throw new ValidationError("Phone is required");
  }
  const otp = await createOrUpdateOtp(phone);
  // Only the fixed test code (USE_DEFAULT_OTP) is ever returned; a real OTP goes by SMS only.
  const shouldExposeOtp = config.useDefaultOtp;
  return shouldExposeOtp ? { otp } : {};
};

const normalizePhoneForDelivery = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.slice(-10) || null;
};

export const verifyDeliveryOtpAndLogin = async (phone, otp, fcmToken, platform) => {
  console.log(
    `[FCM-LOGIN] Delivery login platform received: rawPlatform=${String(platform ?? "") || "<empty>"}, hasToken=${Boolean(fcmToken)}`,
  );
  const result = await verifyOtp(phone, otp);
  if (!result.valid) {
    throw new AuthError(result.reason || "OTP verification failed");
  }

  const normalized = normalizePhoneForDelivery(phone);
  if (!normalized) {
    return { needsRegistration: true, phone };
  }

  const deliveryPartner = await DeliveryPartner.findOne({
    $or: [
      { phone: normalized },
      { phone: { $regex: new RegExp(normalized + "$") } },
    ],
  });

  if (!deliveryPartner) {
    return { needsRegistration: true, phone };
  }

  // Update FCM token if provided - CRITICAL: do this BEFORE returning pendingApproval
  // so we can notify them when approved.
  if (fcmToken) {
    await saveLoginFcmToken({
      ownerType: ROLES.DELIVERY_PARTNER,
      ownerId: deliveryPartner._id,
      fcmToken,
      platform,
      ownerDoc: deliveryPartner,
    });
  }

  // A rider asked to upload documents again is signed in so they can do it;
  // the app sends them to the documents screen (accountStatus need_reupload).
  const riderAccount = deliveryPartner.accountStatus;
  if (deliveryPartner.status && deliveryPartner.status !== "approved" && riderAccount !== "need_reupload") {
    const isRejected = deliveryPartner.status === "rejected" || riderAccount === "suspended";
    return {
      pendingApproval: true,
      isRejected,
      accountStatus: riderAccount || null,
      statusReason: deliveryPartner.statusReason || null,
      rejectionReason: isRejected ? deliveryPartner.rejectionReason : (riderAccount === "on_hold" ? deliveryPartner.statusReason : null),
      message:
        isRejected
          ? (deliveryPartner.rejectionReason 
              ? `Your account was rejected: ${deliveryPartner.rejectionReason}`
              : "Your delivery account was not approved. Please contact support.")
          : "Your account is pending admin verification. You will be notified once approved.",
    };
  }

  const payload = {
    userId: deliveryPartner._id.toString(),
    role: ROLES.DELIVERY_PARTNER,
    tokenVersion: await bumpTokenVersion(DeliveryPartner, deliveryPartner._id),
  };
  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(payload);
  const ttlMs = ms(config.jwtRefreshExpiresIn || "7d");
  const expiresAt = new Date(Date.now() + ttlMs);

  await RefreshToken.create({
    userId: deliveryPartner._id,
    token: refreshToken,
    expiresAt,
  });

  return {
    accessToken,
    refreshToken,
    user: deliveryPartner,
    needsRegistration: false,
  };
};

export const logout = async (refreshToken, fcmToken, platform) => {
  if (!refreshToken) {
    throw new ValidationError("Refresh token is required");
  }

  // 1. Remove specific FCM token from ALL collections if provided
  if (fcmToken) {
    console.log(`[FCM-Logout] Starting logout-driven token removal: platform=${platform}, tokenPreview=${fcmToken?.slice(0, 10)}...`);
    try {
      await detachFirebaseDeviceTokenEverywhere(fcmToken);
      console.log("[FCM-Logout] Token removed from all collections successfully");
    } catch (err) {
      logger.warn({ err }, "Failed to remove FCM token from all collections during logout");
    }
  }

  // 2. Invalidate the refresh token (standard logout procedure)
  if (await endAdminSessionByToken(refreshToken)) return { invalidated: true };
  const deleted = await RefreshToken.deleteOne({ token: refreshToken });

  // 3. A seller device that signs out frees its session slot, so it does not
  //    count against MAX_SELLER_SESSIONS. Only for a refresh token we actually
  //    issued and that still verifies.
  if (deleted.deletedCount > 0) {
    try {
      const jwt = await import("jsonwebtoken");
      const payload = jwt.default.verify(refreshToken, config.jwtRefreshSecret);
      if (payload?.role === ROLES.SELLER && payload.tokenVersion !== undefined) {
        await removeSellerSession(payload.userId, payload.tokenVersion);
      }
    } catch {
      // Expired or malformed: nothing to free.
    }
  }
  return { invalidated: deleted.deletedCount > 0 };
};

/**
 * Signs the caller out everywhere: every refresh token is deleted and every
 * access token stops working on its next request.
 */
export const logoutAllDevices = async (userId, role) => {
  if (!userId || !role) {
    throw new AuthError("Invalid token payload");
  }
  if (role === ROLES.SELLER) {
    await revokeAllSellerSessions(userId);
  } else if (role === ROLES.USER) {
    await bumpTokenVersion(User, userId);
  } else if (role === ROLES.DELIVERY_PARTNER) {
    await bumpTokenVersion(DeliveryPartner, userId);
  }
  const deleted = await RefreshToken.deleteMany({ userId });
  return { invalidated: deleted.deletedCount || 0 };
};

export const getProfile = async (userId, role) => {
  if (!userId || !role) {
    throw new AuthError("Invalid token payload");
  }
  let profile = null;
  const id = userId;

  switch (role) {
    case ROLES.USER:
      profile = await User.findById(id).lean();
      break;
    case ROLES.ADMIN:
      profile = await Admin.findById(id).select("-password").lean();
      if (profile) {
        // A lean read skips schema defaults, so an admin row written without
        // adminType (older rows, the create-admin script) would come back with
        // no permissions at all and an empty admin panel. Fall back to the
        // schema's default, exactly as login does.
        profile.adminType = profile.adminType || "super_admin";
        Object.assign(profile, adminAccessSummary(await loadAdminAccess(id)));
      }
      break;
    case ROLES.SELLER:
      {
        const doc = await Seller.findById(id).lean();
        if (!doc) break;

        const location =
          doc.addressLine1 ||
          doc.addressLine2 ||
          doc.area ||
          doc.city ||
          doc.state ||
          doc.pincode ||
          doc.landmark
            ? {
                addressLine1: doc.addressLine1 || "",
                addressLine2: doc.addressLine2 || "",
                area: doc.area || "",
                city: doc.city || "",
                state: doc.state || "",
                pincode: doc.pincode || "",
                landmark: doc.landmark || "",
              }
            : null;

        const menuImages = Array.isArray(doc.menuImages)
          ? doc.menuImages
              .map((m) => (m && (typeof m === "string" ? m : m.url)) || null)
              .filter(Boolean)
              .map((url) => ({ url, publicId: null }))
          : [];

        profile = {
          id: doc._id,
          _id: doc._id,
          // Frontend expects "name" and "location" for seller screens.
          name: doc.sellerName || "",
          sellerName: doc.sellerName || "",
          location,
          ownerName: doc.ownerName || "",
          ownerEmail: doc.ownerEmail || "",
          ownerPhone: doc.ownerPhone || "",
          primaryContactNumber: doc.primaryContactNumber || "",
          profileImage: doc.profileImage ? { url: doc.profileImage } : null,
          menuImages,
          coverImages: [],
          openingTime: doc.openingTime || null,
          closingTime: doc.closingTime || null,
          openDays: Array.isArray(doc.openDays) ? doc.openDays : [],
          status: doc.status || null,
          accountStatus: doc.accountStatus || null,
          statusReason: doc.statusReason || null,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
          // These fields may not exist yet in DB, keep stable defaults for UI.
          rating: typeof doc.rating === "number" ? doc.rating : 0,
          totalRatings:
            typeof doc.totalRatings === "number" ? doc.totalRatings : 0,
        };
      }
      break;
    case ROLES.DELIVERY_PARTNER: {
      const partner = await DeliveryPartner.findById(id).lean();
      if (!partner) break;
      const deliveryId = partner._id
        ? `DP-${partner._id.toString().slice(-8).toUpperCase()}`
        : null;
      profile = {
        ...partner,
        email: partner.email || null,
        deliveryId,
        // The app reads the RC photo under either name.
        rcPhoto: partner.rcPhoto || null,
        vehicleRcPhoto: partner.rcPhoto || null,
        status: partner.status === "rejected" ? "blocked" : partner.status,
        profileImage: partner.profilePhoto
          ? { url: partner.profilePhoto }
          : null,
        documents: {
          aadhar:
            partner.aadharPhoto || partner.aadharNumber
              ? {
                  number: partner.aadharNumber || null,
                  document: partner.aadharPhoto || null,
                }
              : null,
          pan:
            partner.panPhoto || partner.panNumber
              ? {
                  number: partner.panNumber || null,
                  document: partner.panPhoto || null,
                }
              : null,
          drivingLicense: partner.drivingLicensePhoto || partner.drivingLicenseNumber
            ? {
                number: partner.drivingLicenseNumber || null,
                document: partner.drivingLicensePhoto || null,
              }
            : null,
          bankDetails:
            partner.bankAccountHolderName ||
            partner.bankAccountNumber ||
            partner.bankIfscCode ||
            partner.bankName ||
            partner.upiId ||
            partner.upiQrCode
              ? {
                  accountHolderName: partner.bankAccountHolderName || null,
                  accountNumber: partner.bankAccountNumber || null,
                  ifscCode: partner.bankIfscCode || null,
                  bankName: partner.bankName || null,
                  upiId: partner.upiId || null,
                  upiQrCode: partner.upiQrCode || null,
                }
              : null,
        },
        location:
          partner.address || partner.city || partner.state
            ? {
                addressLine1: partner.address,
                city: partner.city,
                state: partner.state,
              }
            : null,
        vehicle:
          partner.vehicleType || partner.vehicleName || partner.vehicleNumber
            ? {
                type: partner.vehicleType,
                brand: partner.vehicleName,
                model: partner.vehicleName,
                number: partner.vehicleNumber,
              }
            : null,
      };
      break;
    }
    default:
      throw new AuthError("Unknown role");
  }

  if (!profile) {
    throw new AuthError("Profile not found");
  }
  return { user: profile };
};

const ADMIN_SERVICES_ALLOWED = ["commerce", "quickCommerce", "taxi"];

/** Update admin profile (name, email, phone, profileImage). Only for ADMIN role. */
export const updateAdminProfile = async (userId, body) => {
  if (!userId) {
    throw new AuthError("Invalid token payload");
  }
  const admin = await Admin.findById(userId);
  if (!admin) {
    throw new AuthError("Profile not found");
  }
  if (body.name !== undefined) admin.name = String(body.name || "").trim();
  if (body.email !== undefined) {
    const normalizedEmail = String(body.email || "")
      .trim()
      .toLowerCase();
    if (!normalizedEmail) {
      throw new ValidationError("Email is required");
    }

    const emailRegex = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9\-]+(?:\.[a-zA-Z0-9\-]+)*\.[a-zA-Z]{2,10}$/;
    if (!emailRegex.test(normalizedEmail) || normalizedEmail.includes("..")) {
      throw new ValidationError("Invalid email format");
    }

    const domain = normalizedEmail.split("@")[1];
    const segments = domain ? domain.split(".") : [];
    if (segments.length >= 2 && segments[segments.length - 1] === segments[segments.length - 2]) {
      throw new ValidationError("Invalid email domain (repeated segments)");
    }

    if (normalizedEmail !== admin.email) {
      const duplicateAdmin = await Admin.findOne({
        _id: { $ne: admin._id },
        email: normalizedEmail,
      })
        .select("_id")
        .lean();
      if (duplicateAdmin) {
        throw new ValidationError("Email is already in use");
      }
    }
    admin.email = normalizedEmail;
  }
  if (body.phone !== undefined) admin.phone = String(body.phone || "").trim();
  if (body.profileImage !== undefined)
    admin.profileImage = String(body.profileImage || "").trim();
  // Normalize servicesAccess so legacy values (e.g. 'zomato') don't fail schema validation on save
  if (Array.isArray(admin.servicesAccess)) {
    const valid = admin.servicesAccess.filter((s) =>
      ADMIN_SERVICES_ALLOWED.includes(s),
    );
    admin.servicesAccess = valid.length ? valid : ["commerce"];
  } else {
    admin.servicesAccess = ["commerce"];
  }
  await admin.save();
  const profile = admin.toObject();
  delete profile.password;
  return { user: profile };
};

/** Change admin password. Only for ADMIN role. */
export const changeAdminPassword = async (
  userId,
  currentPassword,
  newPassword,
) => {
  if (!userId) {
    throw new AuthError("Invalid token payload");
  }
  const admin = await Admin.findById(userId);
  if (!admin) {
    throw new AuthError("Profile not found");
  }
  const isMatch = await admin.comparePassword(currentPassword);
  if (!isMatch) {
    throw new AuthError("Current password is incorrect");
  }
  assertStrongAdminPassword(String(newPassword || ""));
  admin.password = newPassword;
  admin.set("security.mustChangePassword", false);
  admin.set("security.passwordChangedAt", new Date());
  await admin.save();
  // Sign out every other session; the caller signs in again with the new password.
  await revokeAdminSessions(admin._id);
  await recordAudit({
    action: "admin.password_change",
    section: "staff_management",
    targetType: "staff",
    targetId: admin._id,
    targetLabel: admin.name || admin.email,
  });

  try {
    const { notifyAdminsSafely } = await import("../../core/notifications/firebase.service.js");
    void notifyAdminsSafely({
      title: "Security Alert: Password Changed 🔐",
      body: `The password for admin account ${admin.email} has been changed. If this was not you, please contact support immediately.`,
      data: {
        type: "security_alert",
        subType: "password_change",
        email: admin.email
      }
    });
  } catch (e) {
    console.error("Failed to notify admins of password change:", e);
  }

  return { success: true };
};

/**
 * Admin forgot password: request OTP. Only accepts email that is registered as admin.
 * Always a random code, whatever USE_DEFAULT_OTP says: a fixed one would let
 * anyone who knows an admin's email take over the account.
 */
export const requestAdminForgotPasswordOtp = async (email) => {
  const normalizedEmail = String(email || "")
    .trim()
    .toLowerCase();
  if (!normalizedEmail) {
    throw new ValidationError("Email is required");
  }

  const admin = await Admin.findOne({ email: normalizedEmail });
  if (!admin) {
    throw new AuthError("This email is not registered as an admin account.");
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  const ttlMs = (config.otpExpiryMinutes || 10) * 60 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs);

  await AdminResetOtp.findOneAndUpdate(
    { email: normalizedEmail },
    { otp, expiresAt, attempts: 0 },
    { upsert: true, new: true },
  );

  const sent = await sendAdminResetOtpEmail(normalizedEmail, otp);
  if (!sent) {
    logger.warn(
      `Admin OTP not sent by email to ${normalizedEmail}; check SMTP config.`,
    );
    // Nobody can have this code, so do not leave it open to guessing.
    await AdminResetOtp.deleteOne({ email: normalizedEmail });
    throw new ValidationError(
      "The code could not be emailed. Ask the site owner or support to reset your password.",
    );
  }

  return {
    success: true,
    message: "If this email is registered, you will receive an OTP shortly.",
  };
};

/** Admin forgot password: verify OTP and set new password in one call. */
export const resetAdminPasswordWithOtp = async (email, otp, newPassword) => {
  const normalizedEmail = String(email || "")
    .trim()
    .toLowerCase();
  const otpStr = String(otp || "").replace(/\D/g, "");
  if (!normalizedEmail || !otpStr) {
    throw new ValidationError("Email and OTP are required");
  }
  assertStrongAdminPassword(String(newPassword || ""));

  const record = await AdminResetOtp.findOne({ email: normalizedEmail });
  if (!record) {
    throw new AuthError("OTP not found or expired. Please request a new code.");
  }
  if (record.expiresAt < new Date()) {
    await record.deleteOne();
    throw new AuthError("OTP has expired. Please request a new code.");
  }
  if (record.attempts >= (config.otpMaxAttempts || 5)) {
    throw new AuthError("Too many attempts. Please request a new code.");
  }
  record.attempts += 1;
  if (record.otp !== otpStr) {
    await record.save();
    throw new AuthError("Invalid OTP.");
  }

  const admin = await Admin.findOne({ email: normalizedEmail });
  if (!admin) {
    await record.deleteOne();
    throw new AuthError("Account not found.");
  }

  admin.password = newPassword;
  admin.set("security.mustChangePassword", false);
  admin.set("security.passwordChangedAt", new Date());
  await admin.save();
  await record.deleteOne();
  await revokeAdminSessions(admin._id);
  await recordAudit({
    action: "admin.password_reset",
    section: "staff_management",
    targetType: "staff",
    targetId: admin._id,
    targetLabel: admin.name || admin.email,
    actor: { id: admin._id, type: "admin", name: admin.name || "", email: admin.email },
    message: "Reset with an emailed OTP",
  });

  try {
    const { notifyAdminsSafely } = await import("../../core/notifications/firebase.service.js");
    void notifyAdminsSafely({
      title: "Security Alert: Password Reset Successful 🔐",
      body: `The password for admin account ${admin.email} has been reset via OTP.`,
      data: {
        type: "security_alert",
        subType: "password_reset",
        email: admin.email
      }
    });
  } catch (e) {
    console.error("Failed to notify admins of password reset:", e);
  }

  return { success: true, message: "Password reset successfully." };
};

export const refreshAccessToken = async (token) => {
  if (!token) {
    throw new ValidationError("Refresh token is required");
  }

  const jwt = await import("jsonwebtoken");
  let payload;
  try {
    payload = jwt.default.verify(token, config.jwtRefreshSecret);
  } catch {
    throw new AuthError("Invalid refresh token");
  }

  // Admins: device sessions with hashed, rotated refresh tokens.
  if (payload?.role === ROLES.ADMIN) {
    return refreshAdminSession(token, payload);
  }

  const stored = await RefreshToken.findOne({ token }).lean();
  if (!stored) {
    throw new AuthError("Invalid refresh token");
  }

  // If deactivated user, do not issue fresh access tokens (forces logout on client)
  if (payload?.role === "USER") {
    const u = await User.findById(payload.userId).select("isActive").lean();
    if (!u || u.isActive === false) {
      throw new AuthError("User account is deactivated");
    }
  }

  // Admins: refuse once deactivated, deleted or signed out everywhere, and take
  // adminType from the account rather than the old token.
  let adminClaims = null;
  if (payload?.role === ROLES.ADMIN) {
    const admin = await Admin.findById(payload.userId)
      .select("adminType isActive isDeleted sessionEpoch")
      .lean();
    if (!isAdminSessionLive(admin, payload.sessionEpoch)) {
      await RefreshToken.deleteOne({ token });
      throw new AuthError(ADMIN_SESSION_REVOKED_MESSAGE);
    }
    adminClaims = {
      adminType: admin.adminType || "super_admin",
      sessionEpoch: Number(admin.sessionEpoch) || 0,
    };
  }

  // Carry the session version forward, and refuse a refresh from a device that has
  // already been replaced. Without this, an evicted device could mint itself a
  // brand-new access token from its still-valid refresh token and stay signed in.
  const sessionModel = {
    USER: User,
    SELLER: Seller,
    DELIVERY_PARTNER: DeliveryPartner,
  }[payload?.role];

  let tokenVersion = payload?.tokenVersion;
  if (sessionModel) {
    const owner = await sessionModel
      .findById(payload.userId)
      .select('tokenVersion sessionVersions')
      .lean();
    if (!isSessionVersionValid(payload.role, owner, tokenVersion)) {
      throw new AuthError(SESSION_REVOKED_MESSAGE);
    }
    // A seller device keeps its own slot's version; every other case (and a
    // pre-versioning token) takes the stored one, as before.
    const keepOwn =
      payload.role === ROLES.SELLER &&
      tokenVersion !== undefined &&
      Array.isArray(owner?.sessionVersions) &&
      owner.sessionVersions.length > 0;
    tokenVersion = keepOwn ? Number(tokenVersion) : Number(owner?.tokenVersion) || 0;
  }

  const newAccessToken = signAccessToken({
    userId: payload.userId,
    role: payload.role,
    ...(tokenVersion !== undefined ? { tokenVersion } : {}),
    ...(payload.adminType ? { adminType: payload.adminType } : {}),
    ...(adminClaims || {}),
  });

  return { accessToken: newAccessToken, refreshToken: token };
};
