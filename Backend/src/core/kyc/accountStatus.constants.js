// One account status set for every ID type (seller, rider; staff and resellers
// later), the moves allowed between them, and the KYC documents each type has.

export const ACCOUNT_STATUSES = [
    'draft',
    'pending',
    'under_review',
    'on_hold',
    'need_reupload',
    'active',
    'suspended',
    'rejected',
];

export const ACCOUNT_STATUS_LABELS = {
    draft: 'Draft',
    pending: 'Pending',
    under_review: 'Under review',
    on_hold: 'On hold',
    need_reupload: 'Needs re-upload',
    active: 'Active',
    suspended: 'Suspended',
    rejected: 'Rejected',
};

export const DOC_STATUSES = ['pending', 'verified', 'rejected'];

/**
 * The older `status` field is still read by listings, carts, search and login,
 * so it is kept in step with `accountStatus` in both directions.
 */
export const LEGACY = {
    seller: {
        toLegacy: { active: 'approved', suspended: 'rejected', rejected: 'rejected' },
        legacyDefault: 'pending',
        fromLegacy: { approved: 'active', rejected: 'rejected', pending: 'pending' },
    },
    rider: {
        toLegacy: { active: 'approved', suspended: 'deactivated', rejected: 'rejected' },
        legacyDefault: 'pending',
        fromLegacy: { approved: 'active', rejected: 'rejected', deactivated: 'suspended', pending: 'pending' },
    },
    reseller: {
        toLegacy: { active: 'active', suspended: 'suspended', rejected: 'rejected' },
        legacyDefault: 'pending',
        fromLegacy: { active: 'active', suspended: 'suspended', rejected: 'rejected', pending: 'pending' },
    },
};
export const toLegacyStatus = (type, accountStatus) =>
    LEGACY[type].toLegacy[accountStatus] || LEGACY[type].legacyDefault;
export const fromLegacyStatus = (type, legacy) => LEGACY[type].fromLegacy[legacy] || 'pending';

/** Which permission a move needs, per ID type. */
export const PERMISSIONS = {
    seller: {
        prepare: ['seller_onboarding', 'edit'],
        verify: ['kyc_verification', 'verify'],
        activate: ['seller_activation', 'approve'],
    },
    rider: {
        prepare: ['delivery_management', 'edit'],
        verify: ['kyc_verification', 'verify'],
        activate: ['delivery_management', 'approve'],
    },
    reseller: {
        prepare: ['reseller_management', 'edit'],
        verify: ['kyc_verification', 'verify'],
        activate: ['reseller_management', 'approve'],
    },
};

/**
 * Allowed moves. `need` names a PERMISSIONS key; `reason` says whether a
 * reason must be given; `guard` means every required document must be verified.
 */
export const TRANSITIONS = {
    submit: { label: 'Submit for review', from: ['draft', 'rejected'], to: 'pending', need: 'prepare', reason: false },
    start_review: { label: 'Start review', from: ['pending'], to: 'under_review', need: 'verify', reason: false },
    hold: { label: 'Put on hold', from: ['pending', 'under_review', 'need_reupload'], to: 'on_hold', need: 'verify', reason: true },
    request_reupload: {
        label: 'Ask for re-upload',
        from: ['pending', 'under_review', 'on_hold'],
        to: 'need_reupload',
        need: 'verify',
        reason: true,
    },
    return_to_maker: {
        label: 'Send back to preparer',
        from: ['pending', 'under_review', 'on_hold'],
        to: 'draft',
        need: 'verify',
        reason: true,
        preparedOnly: true,
    },
    resume_review: { label: 'Resume review', from: ['on_hold', 'need_reupload'], to: 'under_review', need: 'verify', reason: true },
    activate: { label: 'Approve / activate', from: ['pending', 'under_review', 'on_hold'], to: 'active', need: 'activate', reason: false, guard: true },
    reject: {
        label: 'Reject',
        from: ['draft', 'pending', 'under_review', 'on_hold', 'need_reupload'],
        to: 'rejected',
        need: 'activate',
        reason: true,
    },
    suspend: { label: 'Suspend', from: ['active'], to: 'suspended', need: 'activate', reason: true },
    reactivate: { label: 'Reactivate', from: ['suspended'], to: 'active', need: 'activate', reason: true, guard: true },
};

const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';

/**
 * KYC documents per ID type.
 *   fields   – record fields that make up the document; changing any of them
 *              sends the document back to "pending"
 *   files    – fields holding the uploaded image(s)
 *   number   – field holding the document number
 *   present  – whether the record has this document at all
 *   required – whether the ID can't be activated without it verified
 */
export const DOCUMENTS = {
    seller: [
        {
            key: 'aadhaar', label: 'Aadhaar card',
            fields: ['aadhaarNumber', 'nameOnAadhaar', 'aadhaarFrontImage', 'aadhaarBackImage'],
            files: ['aadhaarFrontImage', 'aadhaarBackImage'], number: 'aadhaarNumber',
            present: (r) => has(r.aadhaarNumber) || has(r.aadhaarFrontImage) || has(r.aadhaarBackImage),
            required: () => true,
        },
        {
            key: 'pan', label: 'PAN card',
            fields: ['panNumber', 'nameOnPan', 'panImage'], files: ['panImage'], number: 'panNumber',
            present: (r) => has(r.panNumber) || has(r.panImage),
            required: () => true,
        },
        {
            key: 'gst', label: 'GST certificate',
            fields: ['gstRegistered', 'gstNumber', 'gstLegalName', 'gstAddress', 'gstImage'], files: ['gstImage'], number: 'gstNumber',
            present: (r) => has(r.gstNumber) || has(r.gstImage),
            required: (r) => r.gstRegistered === true,
        },
        {
            key: 'fssai', label: 'FSSAI licence',
            fields: ['fssaiNumber', 'fssaiExpiry', 'fssaiImage'], files: ['fssaiImage'], number: 'fssaiNumber',
            present: (r) => has(r.fssaiNumber) || has(r.fssaiImage),
            required: (r) => has(r.fssaiNumber) || has(r.fssaiImage),
        },
        {
            key: 'bank', label: 'Bank details',
            fields: ['accountNumber', 'ifscCode', 'accountHolderName', 'accountType', 'upiId', 'upiQrImage'],
            files: ['upiQrImage'], number: 'accountNumber',
            present: (r) => has(r.accountNumber) || has(r.upiId),
            required: () => true,
        },
    ],
    rider: [
        {
            key: 'aadhaar', label: 'Aadhaar card',
            fields: ['aadharNumber', 'aadharPhoto'], files: ['aadharPhoto'], number: 'aadharNumber',
            present: (r) => has(r.aadharNumber) || has(r.aadharPhoto),
            required: () => true,
        },
        {
            key: 'pan', label: 'PAN card',
            fields: ['panNumber', 'panPhoto'], files: ['panPhoto'], number: 'panNumber',
            present: (r) => has(r.panNumber) || has(r.panPhoto),
            required: (r) => has(r.panNumber) || has(r.panPhoto),
        },
        {
            key: 'licence', label: 'Driving licence',
            fields: ['drivingLicenseNumber', 'drivingLicensePhoto'], files: ['drivingLicensePhoto'], number: 'drivingLicenseNumber',
            present: (r) => has(r.drivingLicenseNumber) || has(r.drivingLicensePhoto),
            required: () => true,
        },
        {
            key: 'rc', label: 'Vehicle RC',
            fields: ['rcNumber', 'rcPhoto'], files: ['rcPhoto'], number: 'rcNumber',
            present: (r) => has(r.rcNumber) || has(r.rcPhoto),
            required: (r) => has(r.rcNumber) || has(r.rcPhoto),
        },
        {
            key: 'selfie', label: 'Selfie',
            fields: ['selfiePhoto'], files: ['selfiePhoto'], number: null,
            present: (r) => has(r.selfiePhoto),
            required: (r) => has(r.selfiePhoto),
        },
        {
            key: 'bank', label: 'Bank details',
            fields: ['bankAccountHolderName', 'bankAccountNumber', 'bankIfscCode', 'bankName', 'upiId', 'upiQrCode'],
            files: ['upiQrCode'], number: 'bankAccountNumber',
            present: (r) => has(r.bankAccountNumber) || has(r.upiId),
            required: () => true,
        },
    ],
};

// Resellers: PAN, and a bank account or UPI ID for commission payouts.
DOCUMENTS.reseller = [
    {
        key: 'pan', label: 'PAN card',
        fields: ['panNumber', 'nameOnPan', 'panImage'], files: ['panImage'], number: 'panNumber',
        present: (r) => has(r.panNumber) || has(r.panImage),
        required: () => true,
    },
    {
        key: 'bank', label: 'Bank account or UPI',
        fields: ['accountNumber', 'ifscCode', 'accountHolderName', 'upiId'], files: [], number: 'accountNumber',
        present: (r) => has(r.accountNumber) || has(r.upiId),
        required: () => true,
    },
];

export const ID_TYPES = Object.keys(DOCUMENTS);
