// Admin permission catalog: sections, actions and the built-in roles.
// The frontend mirrors section keys in Frontend/src/modules/Store/utils/adminRbac.js.

// `verify` (check documents) is separate from `approve` (activate / decide),
// so a KYC executive can verify without being able to activate.
export const ADMIN_ACTIONS = ['view', 'create', 'edit', 'verify', 'approve', 'delete', 'export'];

export const ADMIN_SECTION_CATALOG = [
    { key: 'dashboard', label: 'Dashboard & analytics', group: 'General' },
    { key: 'staff_management', label: 'Staff & sub-admin IDs', group: 'People' },
    { key: 'seller_onboarding', label: 'Seller onboarding (applications, new IDs)', group: 'Sellers' },
    { key: 'kyc_verification', label: 'KYC & document verification', group: 'Sellers' },
    { key: 'seller_activation', label: 'Seller approval / activation', group: 'Sellers' },
    { key: 'seller_management', label: 'Seller profiles, stores & subscriptions', group: 'Sellers' },
    { key: 'product_management', label: 'Catalog: products, categories, attributes', group: 'Catalog' },
    { key: 'promotions_management', label: 'Promotions, coupons & campaigns', group: 'Catalog' },
    { key: 'banner_management', label: 'Banners & home layout', group: 'Catalog' },
    { key: 'order_management', label: 'Orders & shipments', group: 'Orders' },
    { key: 'refunds', label: 'Refunds & returns', group: 'Money' },
    { key: 'payouts', label: 'Payouts & withdrawals', group: 'Money' },
    { key: 'transaction_management', label: 'Wallets & coins', group: 'Money' },
    { key: 'customer_management', label: 'Customers', group: 'People' },
    { key: 'delivery_management', label: 'Riders & delivery', group: 'People' },
    { key: 'reseller_management', label: 'Resellers / affiliates & commission', group: 'People' },
    { key: 'support_management', label: 'Support & contact messages', group: 'Support' },
    { key: 'referral_rewards', label: 'Referral & cashback rewards', group: 'Catalog' },
    { key: 'report_management', label: 'Reports', group: 'General' },
    { key: 'point_of_sale', label: 'Point of sale', group: 'Orders' },
    { key: 'pages_social_media', label: 'Pages & social media', group: 'General' },
    { key: 'audit_logs', label: 'Activity / audit logs', group: 'General' },
    // Owner only: never granted to a role or a person.
    { key: 'commission_fees', label: 'Commission, fees, payment & refund policy', group: 'Owner only', ownerOnly: true },
    { key: 'system_settings', label: 'Global & security settings', group: 'Owner only', ownerOnly: true },
];

export const OWNER_ONLY_SECTIONS = ADMIN_SECTION_CATALOG.filter((s) => s.ownerOnly).map((s) => s.key);

/** Sections that can be granted to a role or person. */
export const ADMIN_PERMISSION_SECTIONS = ADMIN_SECTION_CATALOG.filter((s) => !s.ownerOnly).map((s) => s.key);

/** Every section, owner-only ones included (what the owner holds). */
export const ALL_ADMIN_SECTIONS = ADMIN_SECTION_CATALOG.map((s) => s.key);

export const ADMIN_FULL_PERMISSIONS = Object.freeze(
    Object.fromEntries(ALL_ADMIN_SECTIONS.map((section) => [section, [...ADMIN_ACTIONS]]))
);

/** Which activity logs a role may read (used by the audit log, Phase 2). */
export const LOG_SCOPES = ['all', 'team', 'own', 'module'];

export const OWNER_ROLE_SLUG = 'owner';
export const OWNER_LEVEL = 100;

const actionSet = new Set(ADMIN_ACTIONS);
const grantableSet = new Set(ADMIN_PERMISSION_SECTIONS);

/** Keeps known grantable sections and actions only; owner-only sections are dropped. */
export const sanitizeAdminPermissions = (raw = {}) => {
    const normalized = {};
    for (const section of ADMIN_PERMISSION_SECTIONS) {
        const sectionActions = Array.isArray(raw?.[section]) ? raw[section] : [];
        normalized[section] = [...new Set(sectionActions.map((it) => String(it).trim().toLowerCase()))]
            .filter((it) => actionSet.has(it));
    }
    return normalized;
};

/** Rejects unknown sections, owner-only sections and unknown actions. */
export const isValidPermissionPayload = (payload = {}) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    for (const [section, actions] of Object.entries(payload)) {
        if (!grantableSet.has(section)) return false;
        if (!Array.isArray(actions)) return false;
        if (actions.some((action) => !actionSet.has(String(action).trim().toLowerCase()))) return false;
    }
    return true;
};

const p = (...actions) => actions;
const ALL = ADMIN_ACTIONS;

/**
 * The five baseline roles from the role matrix. Seeded once by slug; after that
 * the owner may edit them (except Owner) or add more.
 */
export const BUILT_IN_ROLES = [
    {
        slug: OWNER_ROLE_SLUG,
        name: 'Owner / Super Admin',
        level: OWNER_LEVEL,
        description: 'Master ID. Full control, including global settings, commission/fees, payouts and all logs.',
        logScope: 'all',
        canCreateStaff: true,
        permissions: ADMIN_FULL_PERMISSIONS,
    },
    {
        slug: 'ops_lead',
        name: 'Sub-Admin / Ops Lead',
        level: 80,
        description: 'Checker / approver. Creates seller IDs and lower staff, verifies KYC and activates IDs in assigned modules.',
        logScope: 'team',
        canCreateStaff: true,
        permissions: {
            dashboard: p('view'),
            staff_management: p('view', 'create', 'edit'),
            seller_onboarding: p('view', 'create', 'edit', 'export'),
            kyc_verification: p('view', 'verify'),
            seller_activation: p('view', 'approve'),
            seller_management: p('view', 'edit', 'export'),
            product_management: p('view', 'edit', 'approve', 'export'),
            order_management: p('view', 'edit', 'export'),
            delivery_management: p('view', 'create', 'edit', 'approve'),
            reseller_management: p('view', 'create', 'edit', 'approve', 'export'),
            customer_management: p('view'),
            support_management: p('view', 'edit'),
            refunds: p('view'),
            payouts: p('view'),
            report_management: p('view', 'export'),
            audit_logs: p('view'),
        },
    },
    {
        slug: 'onboarding_kyc_executive',
        name: 'Onboarding / KYC Executive',
        level: 50,
        description: 'Maker. Creates seller IDs as drafts and verifies documents; cannot activate.',
        logScope: 'own',
        canCreateStaff: false,
        permissions: {
            dashboard: p('view'),
            seller_onboarding: p('view', 'create', 'edit'),
            kyc_verification: p('view', 'verify'),
            seller_management: p('view'),
            delivery_management: p('view'),
            reseller_management: p('view', 'edit'),
            audit_logs: p('view'),
        },
    },
    {
        slug: 'catalog_manager',
        name: 'Catalog / Category Manager',
        level: 50,
        description: 'Product listings, categories, attributes and listing rules.',
        logScope: 'module',
        canCreateStaff: false,
        permissions: {
            dashboard: p('view'),
            product_management: ALL,
            promotions_management: p('view'),
            audit_logs: p('view'),
        },
    },
    {
        slug: 'support_finance_executive',
        name: 'Support / Finance Executive',
        level: 50,
        description: 'Tickets, refunds and payouts as assigned.',
        logScope: 'module',
        canCreateStaff: false,
        permissions: {
            dashboard: p('view'),
            support_management: p('view', 'edit'),
            customer_management: p('view'),
            order_management: p('view'),
            refunds: p('view', 'approve'),
            payouts: p('view', 'approve'),
            transaction_management: p('view'),
            report_management: p('view', 'export'),
            audit_logs: p('view'),
        },
    },
];
