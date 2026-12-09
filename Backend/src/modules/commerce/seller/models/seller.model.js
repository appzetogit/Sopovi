import { adminScopePlugin } from '../../../../core/scope/adminScope.js';
import { accountStatusPlugin } from "../../../../core/kyc/accountStatus.plugin.js";
import mongoose from "mongoose";

const normalizeRatingValue = (value) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.min(5, Number(numeric.toFixed(1))));
};

const geoPointSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ["Point"], default: "Point" },
    coordinates: {
      type: [Number], // [lng, lat]
      default: undefined,
      validate: {
        validator(v) {
          return (
            !v ||
            (Array.isArray(v) &&
              v.length === 2 &&
              v.every((n) => typeof n === "number" && Number.isFinite(n)))
          );
        },
        message: "location.coordinates must be [lng, lat]",
      },
    },
    // Address fields stored alongside geo so UI can consume a single object.
    latitude: { type: Number },
    longitude: { type: Number },
    formattedAddress: { type: String, trim: true },
    address: { type: String, trim: true },
    addressLine1: { type: String, trim: true },
    addressLine2: { type: String, trim: true },
    area: { type: String, trim: true },
    city: { type: String, trim: true },
    state: { type: String, trim: true },
    pincode: { type: String, trim: true },
    landmark: { type: String, trim: true },
  },
  { _id: false },
);

const sellerChannelSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ["none", "pending", "approved", "rejected"], default: "none" },
    rejectionReason: { type: String, trim: true, default: null },
    appliedAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
  },
  { _id: false }
);

const sellerSchema = new mongoose.Schema(
  {
    sellerName: {
      type: String,
      required: true,
      trim: true,
    },
    ownerName: {
      type: String,
      required: true,
      trim: true,
    },
    ownerEmail: {
      type: String,
      trim: true,
    },
    ownerPhone: {
      type: String,
      trim: true,
    },
    // Normalized fields for fast lookup + uniqueness guarantees.
    // These are derived from sellerName/ownerPhone at write time.
    sellerNameNormalized: {
      type: String,
      trim: true,
    },
    ownerPhoneDigits: {
      type: String,
      trim: true,
    },
    ownerPhoneLast10: {
      type: String,
      trim: true,
    },
    primaryContactNumber: {
      type: String,
      trim: true,
    },
    addressLine1: {
      type: String,
    },
    addressLine2: {
      type: String,
    },
    area: {
      type: String,
    },
    city: {
      type: String,
    },
    state: {
      type: String,
    },
    pincode: {
      type: String,
    },
    landmark: {
      type: String,
    },
    openingTime: {
      type: String,
    },
    closingTime: {
      type: String,
    },
    openDays: {
      type: [String],
      default: [],
    } /**
     * Manual availability override controlled by seller dashboard Online/Offline toggle.
     * false = force offline (ignore outlet timings).
     * true = follow outlet timings only (no force-online outside hours).
     */,
    isAcceptingOrders: {
      type: Boolean,
      default: true,
      index: true,
    },
    /**
     * Confirm this seller's orders the moment they are placed, and start
     * hunting a rider immediately, instead of waiting for someone to tap
     * Accept.
     *
     * The acceptance window exists because a third-party kitchen might be
     * slammed and need to refuse. A seller running to a delivery promise
     * measured in minutes cannot afford it: four minutes of someone not
     * looking at a tablet is most of the budget gone before anybody picks a
     * single item.
     *
     * Off by default, so nothing changes for a seller until an admin decides
     * they are reliable enough. Turning it on does not remove the ability to
     * cancel -- it removes the wait.
     */
    autoAcceptOrders: {
      type: Boolean,
      default: false,
      index: true,
    },
    /**
     * Legacy field. No longer used to keep a seller online outside outlet hours.
     * Cleared whenever the Online/Offline toggle is updated.
     */
    outsideHoursOverride: {
      type: Boolean,
      default: false,
    },
    panNumber: {
      type: String,
    },
    /** Owner's Aadhaar: 12 digits, checksum-valid (core/kyc/aadhaar.js). Verified by an admin (KYC "aadhaar"). */
    aadhaarNumber: {
      type: String,
      trim: true,
    },
    nameOnAadhaar: {
      type: String,
      trim: true,
    },
    aadhaarFrontImage: {
      type: String,
    },
    aadhaarBackImage: {
      type: String,
    },
    nameOnPan: {
      type: String,
    },
    gstRegistered: {
      type: Boolean,
      default: false,
    },
    gstNumber: {
      type: String,
    },
    gstLegalName: {
      type: String,
    },
    gstAddress: {
      type: String,
    },
    fssaiNumber: {
      type: String,
    },
    fssaiExpiry: {
      type: Date,
    },
    accountNumber: {
      type: String,
    },
    ifscCode: {
      type: String,
    },
    accountHolderName: {
      type: String,
    },
    accountType: {
      type: String,
    },
    upiId: {
      type: String,
      trim: true,
    },
    upiQrImage: {
      type: String,
      trim: true,
    },
    menuImages: {
      type: [String],
      default: [],
    },
    coverImages: {
      type: [String],
      default: [],
    },
    /** Single hero/cover image for the seller page. Falls back to coverImages[0]. */
    coverImage: {
      type: String,
      default: '',
    },
    /**
     * Photos of the physical premises — storefront, entrance, signage. Shown to the
     * delivery partner at pickup so they can visually identify the place, and on the
     * customer-facing page.
     */
    galleryImages: {
      type: [String],
      default: [],
    },
    profileImage: {
      type: String,
    },
    fcmTokens: {
      type: [String],
      default: [],
    },
    fcmTokenMobile: {
      type: [String],
      default: [],
    },
    /** GeoJSON point used for distance queries. */
    location: {
      type: geoPointSchema,
      default: undefined,
    },
    /** Proposed location awaiting admin approval (published location stays live for users). */
    pendingLocation: {
      type: geoPointSchema,
      default: undefined,
    },
    pendingZoneId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Zone",
      default: undefined,
    },
    locationUpdateStatus: {
      type: String,
      enum: ["none", "pending", "approved", "rejected"],
      default: "none",
      index: true,
    },
    locationUpdateRequestedAt: { type: Date },
    locationUpdateReviewedAt: { type: Date },
    locationRejectionReason: { type: String, trim: true, default: "" },
    /** Optional service zone id (can be computed from location). */
    zoneId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Zone",
      index: true,
    },
    businessModel: {
      type: String,
      trim: true,
    },
    panImage: {
      type: String,
    },
    gstImage: {
      type: String,
    },
    fssaiImage: {
      type: String,
    },
    estimatedDeliveryTime: { type: String },
    /** Numeric delivery time in minutes for filtering/sorting. */
    estimatedDeliveryTimeMinutes: { type: Number, index: true },
    featuredDish: { type: String },
    featuredPrice: { type: Number },
    offer: { type: String },
    /** Rating fields for filtering/sorting (defaults to 0 if never rated). */
    rating: {
      type: Number,
      default: 0,
      min: 0,
      max: 5,
      index: true,
      set: normalizeRatingValue,
    },
    totalRatings: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
    },
    /**
     * Per-channel approval (Quick = rider, Shop = courier). The seller sells
     * in a channel only when `status` (the account/KYC approval) is approved
     * AND that channel is approved. See CHANNELS_CONTRACT.md.
     */
    channels: {
      quick: { type: sellerChannelSchema, default: () => ({}) },
      shop: { type: sellerChannelSchema, default: () => ({}) },
    },
    approvedAt: {
      type: Date,
    },
    rejectedAt: {
      type: Date,
    },
    rejectionReason: {
      type: String,
      trim: true,
    },
    onboardingFeePaid: {
      type: Boolean,
      default: false,
    },
    onboardingFeeAmount: {
      type: Number,
      default: 0,
    },
    onboardingFeePaidAt: {
      type: Date,
    },
    onboardingFeePaymentMethod: {
      type: String,
      trim: true,
    },
    onboardingFeePaymentOrderId: {
      type: String,
      trim: true,
    },
    onboardingFeePaymentId: {
      type: String,
      trim: true,
    },
    onboardingFeePaymentSignature: {
      type: String,
      trim: true,
    },
    subscriptionPlan: {
      type: String,
    },
    subscriptionAmount: {
      type: Number,
      default: 0,
    },
    subscriptionPaidAmount: {
      type: Number,
      default: 0,
    },
    subscriptionAutoDeductedAmount: {
      type: Number,
      default: 0,
    },
    subscriptionDueAmount: {
      type: Number,
      default: 0,
    },
    subscriptionStatus: {
      type: String,
      enum: ['due', 'paid'],
      default: 'due',
    },
    subscriptionValidTill: {
      type: Date,
    },
    /**
     * Excludes this seller from monthly subscription invoicing.
     *
     * The billing catch-up bills every approved seller with GMV in a closed
     * month, so seeded demo stores were invoiced against fixture orders, and
     * deleting the invoice only meant it was regenerated on the next run.
     *
     * Not limited to demo data: a seller on a bespoke arrangement, in a trial,
     * or in a dispute needs the same exemption, and the alternative was
     * unapproving them — which also takes away their ability to trade.
     */
    billingExempt: {
      type: Boolean,
      default: false,
      index: true,
    },
    /**
     * Per-store AI access, switched on by an admin. Off for every store until then
     * (stores predating this field have no value, which reads as off).
     * AI images are billed on the monthly subscription invoice; AI Help chat is free.
     * monthlyImageCap overrides the platform's storeMonthlyImageCap (null = use it).
     */
    aiAccess: {
      imagesEnabled: { type: Boolean, default: false },
      chatEnabled: { type: Boolean, default: false },
      monthlyImageCap: { type: Number, min: 0, default: null },
      updatedAt: { type: Date, default: null },
      updatedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    },
    /**
     * Bumped on every successful login, and embedded in the JWT that login issues.
     * Sellers are multi-device (owner and staff share one phone number), so the
     * version alone no longer decides validity — see sessionVersions.
     */
    tokenVersion: { type: Number, default: 0 },
    // Soft delete: the record is kept for audit, hidden from every query below.
    isDeleted: { type: Boolean, default: false, index: true },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
    // Status and on-sale products before deletion, for restore (Deleted Accounts).
    deletedSnapshot: { type: mongoose.Schema.Types.Mixed, default: undefined },
    /**
     * The token versions of the seller's live sessions, newest last, capped at
     * MAX_SELLER_SESSIONS (auth.service). A seller token is valid while its version
     * is in this list; the 6th login drops the oldest device. Empty means "legacy":
     * fall back to equality with tokenVersion. Cleared (with a tokenVersion bump)
     * whenever every device must be signed out — block, reject, phone change.
     */
    sessionVersions: { type: [Number], default: [] },
  },
  {
    collection: "sellers",
    timestamps: true,
  },
);

sellerSchema.pre("validate", function normalizeDerivedFields(next) {
  const name =
    typeof this.sellerName === "string" ? this.sellerName : "";
  const normalizedName = name.trim().toLowerCase().replace(/\s+/g, " ");
  this.sellerNameNormalized = normalizedName || undefined;

  const phoneRaw =
    typeof this.ownerPhone === "string" || typeof this.ownerPhone === "number"
      ? String(this.ownerPhone)
      : "";
  const digits = phoneRaw.replace(/\D/g, "").slice(-15); // guard against country prefixes
  this.ownerPhoneDigits = digits || undefined;
  this.ownerPhoneLast10 = digits ? digits.slice(-10) : undefined;

  // Keep `location` in sync when flat address fields exist (backward-compatible migration).
  // Prefer explicit location.* fields if provided.
  const hasAnyFlatAddress =
    this.addressLine1 ||
    this.addressLine2 ||
    this.area ||
    this.city ||
    this.state ||
    this.pincode ||
    this.landmark;
  if (this.location) {
    // If a location object exists but has no usable geo coordinates,
    // keep flat address fields only and drop location to avoid 2dsphere write errors.
    const hasCoordinates =
      Array.isArray(this.location.coordinates) &&
      this.location.coordinates.length === 2 &&
      this.location.coordinates.every(
        (n) => typeof n === "number" && Number.isFinite(n),
      );
    const hasLatLng =
      typeof this.location.latitude === "number" &&
      Number.isFinite(this.location.latitude) &&
      typeof this.location.longitude === "number" &&
      Number.isFinite(this.location.longitude);
    if (!hasCoordinates && !hasLatLng) {
      if (!this.addressLine1 && this.location.addressLine1)
        this.addressLine1 = this.location.addressLine1;
      if (!this.addressLine2 && this.location.addressLine2)
        this.addressLine2 = this.location.addressLine2;
      if (!this.area && this.location.area) this.area = this.location.area;
      if (!this.city && this.location.city) this.city = this.location.city;
      if (!this.state && this.location.state) this.state = this.location.state;
      if (!this.pincode && this.location.pincode)
        this.pincode = this.location.pincode;
      if (!this.landmark && this.location.landmark)
        this.landmark = this.location.landmark;
      this.location = undefined;
    }
  }

  if (this.location) {
    // Sync coords <-> lat/lng
    const lat =
      typeof this.location.latitude === "number"
        ? this.location.latitude
        : undefined;
    const lng =
      typeof this.location.longitude === "number"
        ? this.location.longitude
        : undefined;
    if (
      (!this.location.coordinates || this.location.coordinates.length !== 2) &&
      typeof lng === "number" &&
      typeof lat === "number"
    ) {
      this.location.coordinates = [lng, lat];
    }
    if (
      Array.isArray(this.location.coordinates) &&
      this.location.coordinates.length === 2
    ) {
      // Coordinates are the 2dsphere source of truth — always overwrite stale lat/lng.
      const [clng, clat] = this.location.coordinates;
      if (Number.isFinite(clat)) this.location.latitude = clat;
      if (Number.isFinite(clng)) this.location.longitude = clng;
    }

    // Sync flat -> location for address fields if location fields are empty.
    if (hasAnyFlatAddress) {
      if (!this.location.addressLine1 && this.addressLine1)
        this.location.addressLine1 = this.addressLine1;
      if (!this.location.addressLine2 && this.addressLine2)
        this.location.addressLine2 = this.addressLine2;
      if (!this.location.area && this.area) this.location.area = this.area;
      if (!this.location.city && this.city) this.location.city = this.city;
      if (!this.location.state && this.state) this.location.state = this.state;
      if (!this.location.pincode && this.pincode)
        this.location.pincode = this.pincode;
      if (!this.location.landmark && this.landmark)
        this.location.landmark = this.landmark;
    }
  }

  // Derive estimatedDeliveryTimeMinutes from the human string if not explicitly set.
  // Accepts formats like "25-30 mins", "30 mins", "45".
  if (
    this.estimatedDeliveryTimeMinutes === undefined ||
    this.estimatedDeliveryTimeMinutes === null
  ) {
    const raw =
      typeof this.estimatedDeliveryTime === "string"
        ? this.estimatedDeliveryTime
        : "";
    const match = raw.match(/(\d{1,3})/);
    if (match) {
      const minutes = parseInt(match[1], 10);
      if (Number.isFinite(minutes)) {
        this.estimatedDeliveryTimeMinutes = minutes;
      }
    }
  }
  next();
});

sellerSchema.index({ ownerPhone: 1 });
sellerSchema.index({ sellerName: 1 });
sellerSchema.index({ sellerNameNormalized: 1 });
sellerSchema.index({ city: 1 });
sellerSchema.index({ "location.city": 1 });
sellerSchema.index({ location: "2dsphere" });
sellerSchema.index({ sellerName: 1, ownerPhone: 1 });
// Enforce uniqueness at the database level to avoid race conditions in registration.
// Uses partial filter to avoid blocking older documents that may not yet have normalized fields.
sellerSchema.index(
  { sellerNameNormalized: 1, ownerPhoneLast10: 1 },
  {
    unique: true,
    partialFilterExpression: {
      sellerNameNormalized: { $type: "string" },
      ownerPhoneLast10: { $type: "string" },
    },
  },
);
sellerSchema.index({ status: 1, createdAt: -1 });
sellerSchema.index({ "channels.quick.status": 1 });
sellerSchema.index({ "channels.shop.status": 1 });

// Deleted sellers are invisible to normal queries. Pass { includeDeleted: true }
// as a query option (or filter on isDeleted yourself) to see them.
const SOFT_DELETE_OPS = [
  "find", "findOne", "findOneAndUpdate", "countDocuments", "count",
  "updateOne", "updateMany", "distinct", "exists",
];
function hideDeleted() {
  if (this.getOptions?.().includeDeleted) return;
  const filter = this.getFilter();
  if (filter && Object.prototype.hasOwnProperty.call(filter, "isDeleted")) return;
  this.where({ isDeleted: { $ne: true } });
}
for (const op of SOFT_DELETE_OPS) sellerSchema.pre(op, hideDeleted);
sellerSchema.pre("aggregate", function hideDeletedInAggregate() {
  if (this.options?.includeDeleted) return;
  const first = this.pipeline()[0];
  // $geoNear and $search must stay first; add the filter right after them.
  const at = first && (first.$geoNear || first.$search) ? 1 : 0;
  this.pipeline().splice(at, 0, { $match: { isDeleted: { $ne: true } } });
});

// Shared account status, status history and per-document KYC (core/kyc).
sellerSchema.plugin(accountStatusPlugin, { type: "seller" });
sellerSchema.index({ accountStatus: 1, createdAt: -1 });

sellerSchema.plugin(adminScopePlugin, { kind: 'seller' });

export const Seller = mongoose.model(
  "Seller",
  sellerSchema,
);
