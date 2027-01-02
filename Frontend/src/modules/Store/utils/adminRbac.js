import { getCurrentUser } from "@store/utils/auth";
import { ADMIN_PANELS, DEFAULT_ADMIN_PANEL, QUICK_IN_ADMIN } from "@store/components/admin/useAdminPanel";

// Mirrors Backend/src/constants/permissions.js.
export const ADMIN_ACTIONS = ["view", "create", "edit", "verify", "approve", "delete", "export"];

export const ADMIN_PERMISSION_SECTIONS = [
  "dashboard",
  "staff_management",
  "seller_onboarding",
  "kyc_verification",
  "seller_activation",
  "seller_management",
  "product_management",
  "promotions_management",
  "banner_management",
  "order_management",
  "refunds",
  "payouts",
  "transaction_management",
  "customer_management",
  "delivery_management",
  "support_management",
  "referral_rewards",
  "report_management",
  "point_of_sale",
  "pages_social_media",
  "audit_logs",
  "reseller_management",
];

// Never granted to anyone but the owner.
export const OWNER_ONLY_SECTIONS = ["commission_fees", "system_settings"];

// First match wins, so more specific prefixes come first. A page that matches
// nothing is shown to the owner only.
const PATH_PREFIX_TO_SECTION = [
  { prefix: "/point-of-sale", section: "point_of_sale" },
  // Owner only: commission, fees, payment and refund policy.
  { prefix: "/sellers/commission", section: "commission_fees" },
  { prefix: "/fee-settings", section: "commission_fees" },
  { prefix: "/delivery-boy-commission", section: "commission_fees" },
  { prefix: "/withdraw-method", section: "commission_fees" },
  { prefix: "/3rd-party-configurations/offline-payment", section: "commission_fees" },
  // Seller onboarding, KYC, activation.
  { prefix: "/sellers/joining-request", section: "seller_onboarding" },
  { prefix: "/sellers/unregistered", section: "seller_onboarding" },
  { prefix: "/sellers/add", section: "seller_onboarding" },
  { prefix: "/sellers/bulk-import", section: "seller_onboarding" },
  { prefix: "/sellers", section: "seller_management" },
  { prefix: "/zone-setup", section: "seller_management" },
  { prefix: "/pincodes", section: "seller_management" },
  // Payouts and refunds.
  { prefix: "/seller-withdraws", section: "payouts" },
  { prefix: "/reseller-payouts", section: "payouts" },
  { prefix: "/resellers", section: "reseller_management" },
  { prefix: "/delivery-withdrawal", section: "payouts" },
  { prefix: "/cash-limit-settlement", section: "payouts" },
  { prefix: "/returns", section: "refunds" },
  // Riders.
  { prefix: "/delivery-cash-limit", section: "delivery_management" },
  { prefix: "/delivery-boy-wallet", section: "delivery_management" },
  { prefix: "/delivery-emergency-help", section: "delivery_management" },
  { prefix: "/delivery-support-tickets", section: "delivery_management" },
  { prefix: "/delivery-order-reassignment-requests", section: "delivery_management" },
  { prefix: "/delivery-partners", section: "delivery_management" },
  { prefix: "/delivery", section: "delivery_management" },
  // Catalog.
  { prefix: "/product-approval", section: "product_management" },
  { prefix: "/products", section: "product_management" },
  { prefix: "/food/list", section: "product_management" },
  { prefix: "/categories", section: "product_management" },
  { prefix: "/attributes", section: "product_management" },
  { prefix: "/product-reviews", section: "product_management" },
  { prefix: "/low-stock", section: "product_management" },
  // Orders.
  { prefix: "/orders", section: "order_management" },
  { prefix: "/order-detect-delivery", section: "order_management" },
  { prefix: "/shipments", section: "order_management" },
  { prefix: "/checkouts", section: "order_management" },
  // Promotions, banners, rewards.
  { prefix: "/coupons", section: "promotions_management" },
  { prefix: "/campaigns", section: "promotions_management" },
  { prefix: "/spin-campaigns", section: "promotions_management" },
  { prefix: "/push-campaigns", section: "promotions_management" },
  { prefix: "/first-order-claims", section: "promotions_management" },
  { prefix: "/advertisement", section: "promotions_management" },
  { prefix: "/referral-settings", section: "referral_rewards" },
  { prefix: "/cashback", section: "referral_rewards" },
  { prefix: "/hero-banner-management", section: "banner_management" },
  { prefix: "/quick-home-layout", section: "banner_management" },
  { prefix: "/promotional-banner", section: "banner_management" },
  { prefix: "/banners", section: "banner_management" },
  // People and support.
  { prefix: "/customers", section: "customer_management" },
  { prefix: "/support-tickets", section: "customer_management" },
  { prefix: "/contact-messages", section: "support_management" },
  { prefix: "/safety-emergency-reports", section: "support_management" },
  { prefix: "/employees", section: "staff_management" },
  { prefix: "/employee-role", section: "staff_management" },
  { prefix: "/roles", section: "staff_management" },
  { prefix: "/audit-logs", section: "audit_logs" },
  // Reports and money views.
  { prefix: "/transaction-report", section: "report_management" },
  { prefix: "/order-report", section: "report_management" },
  { prefix: "/tax-report", section: "report_management" },
  { prefix: "/seller-report", section: "report_management" },
  { prefix: "/customer-report", section: "report_management" },
  { prefix: "/reports", section: "report_management" },
  { prefix: "/payments/reconciliation", section: "report_management" },
  { prefix: "/cod-remittances", section: "report_management" },
  { prefix: "/coins", section: "transaction_management" },
  { prefix: "/wallet", section: "transaction_management" },
  { prefix: "/pages-social-media", section: "pages_social_media" },
  // Global settings: owner only. (/courier-settings stays unmapped so only super_admin accesses it.)
  { prefix: "/ai/", section: "system_settings" },
  { prefix: "/feature-settings", section: "system_settings" },
  { prefix: "/power-scanning", section: "system_settings" },
  { prefix: "/business-setup", section: "system_settings" },
  { prefix: "/broadcast-notification", section: "system_settings" },
];

const ALWAYS_ALLOWED_FOR_SUB_ADMIN = new Set([
  "/profile",
  // Everyone has an approval queue; the server lists only what they may act on.
  "/approvals",
  // Everyone manages their own password and devices.
  "/security",
  "/settings",
]);

/** The owner (master ID). */
export function isSuperAdmin(adminUser) {
  if (adminUser?.isOwner === true) return true;
  const type = String(adminUser?.adminType || "").trim().toLowerCase();
  return type === "super_admin";
}

export function getAdminPermissions(adminUser) {
  return adminUser?.effectivePermissions || adminUser?.permissions || {};
}

export function canAdminAccess(adminUser, section, action = "view") {
  if (!section) return true;
  if (isSuperAdmin(adminUser)) return true;
  if (OWNER_ONLY_SECTIONS.includes(section)) return false;
  const permissions = getAdminPermissions(adminUser);
  const actions = Array.isArray(permissions?.[section]) ? permissions[section] : [];
  return actions.includes(action);
}

// The prefixes above are relative to the panel base: the same pages are served
// under /admin/quick and /admin/shop (and the legacy /admin/store, which redirects).
const ADMIN_PANEL_PREFIX = /^\/admin\/(quick|shop|store)(?=\/|$)/;

const toPanelSubPath = (pathname = "") =>
  String(pathname || "").replace(ADMIN_PANEL_PREFIX, "").replace(/\/+$/, "");

export function resolvePermissionSectionByPath(pathname = "") {
  if (!ADMIN_PANEL_PREFIX.test(String(pathname || ""))) return null;
  const subPath = toPanelSubPath(pathname);
  if (subPath === "") return "dashboard";
  const match = PATH_PREFIX_TO_SECTION.find((item) => subPath.startsWith(item.prefix));
  return match?.section || null;
}

export function canAccessAdminPath(pathname, action = "view") {
  const adminUser = getCurrentUser("admin");
  const section = resolvePermissionSectionByPath(pathname);
  if (!section) {
    if (isSuperAdmin(adminUser)) return true;
    return (
      ADMIN_PANEL_PREFIX.test(String(pathname || "")) &&
      ALWAYS_ALLOWED_FOR_SUB_ADMIN.has(toPanelSubPath(pathname))
    );
  }
  return canAdminAccess(adminUser, section, action);
}

export function canCurrentAdminAction(action = "view", pathname = "") {
  const adminUser = getCurrentUser("admin");
  const currentPath =
    pathname || (typeof window !== "undefined" ? window.location.pathname : "");
  const section = resolvePermissionSectionByPath(currentPath);
  if (!section) {
    return isSuperAdmin(adminUser);
  }
  return canAdminAccess(adminUser, section, action);
}

export function findFirstAllowedAdminPath(adminUser, panel = DEFAULT_ADMIN_PANEL) {
  const base = `/admin/${ADMIN_PANELS[panel] ? panel : DEFAULT_ADMIN_PANEL}`;
  const sectionHomePath = {
    dashboard: `${base}`,
    point_of_sale: `${base}/point-of-sale`,
    staff_management: `${base}/employees`,
    seller_onboarding: `${base}/sellers/joining-request`,
    kyc_verification: `${base}/sellers/joining-request`,
    seller_activation: `${base}/sellers/joining-request`,
    refunds: `${base}/returns`,
    payouts: `${base}/seller-withdraws`,
    reseller_management: `${base}/resellers`,
    product_management: `${base}/product-approval`,
    seller_management: `${base}/sellers`,
    order_management: `${base}/orders/all`,
    promotions_management: `${base}/coupons`,
    referral_rewards: `${base}/referral-settings`,
    customer_management: `${base}/customers`,
    delivery_management: `${base}/delivery-partners`,
    support_management: `${base}/contact-messages`,
    report_management: `${base}/transaction-report`,
    transaction_management: `${base}/seller-withdraws`,
    banner_management: `${base}/hero-banner-management`,
    pages_social_media: `${base}/pages-social-media/about`,
  };

  if (isSuperAdmin(adminUser)) {
    return `${base}`;
  }

  for (const section of ADMIN_PERMISSION_SECTIONS) {
    // These two sections open on Quick-only pages.
    if (!QUICK_IN_ADMIN && ["point_of_sale", "delivery_management"].includes(section)) continue;
    if (canAdminAccess(adminUser, section, "view")) {
      return sectionHomePath[section] || `${base}/profile`;
    }
  }

  return `${base}/profile`;
}
