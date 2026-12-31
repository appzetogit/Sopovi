// Maps an /api/v1/admin path to the permission section and action it needs.
// Used by admin.routes.js; kept apart so it can be tested without the router.

// Read-only lookups every active admin needs (pickers, header search).
export const ANY_ADMIN = '__any_admin__';
// Not grantable to anyone; only the owner passes.
export const SUPER_ADMIN_ONLY = 'super_admin_only';

export const resolveActionByMethod = (method = '') => {
    const normalized = String(method).toUpperCase();
    if (normalized === 'GET') return 'view';
    if (normalized === 'POST') return 'create';
    if (normalized === 'DELETE') return 'delete';
    if (normalized === 'PATCH' || normalized === 'PUT') return 'edit';
    return 'view';
};

const DECISION = /\/(approve|reject|bulk-approve)$/;
const ZONE_DETAIL = /^\/zones\/[0-9a-fA-F]{24}$/;
const SELLER_DETAIL = /^\/sellers\/[0-9a-fA-F]{24}(\/analytics)?$/;

/**
 * Returns { section, action } for a request. The action defaults to the HTTP
 * method (GET view, POST create, PUT/PATCH edit, DELETE delete); decisions such
 * as approve/reject/activate need `approve` instead.
 */
export const resolveAccessFromRequest = (path = '', method = '') => {
    const isGet = String(method).toUpperCase() === 'GET';
    const byMethod = resolveActionByMethod(method);
    const viewOr = (action) => (isGet ? 'view' : action);
    const at = (section, action = byMethod) => ({ section, action });

    // Your own login security (2FA, devices): every admin. Owner-only parts are
    // checked in the service.
    if (path === '/security' || path.startsWith('/security/')) return at(ANY_ADMIN);
    // Signing a staff member out everywhere, resetting their 2FA: changing staff.
    if (/^\/sub-admins\/[^/]+\/(force-logout|reset-2fa|password)$/.test(path)) return at('staff_management', 'edit');

    // Resellers. Payouts use the payout permission; reversing commission is an approval.
    if (path.startsWith('/resellers/payouts')) return at('payouts', isGet ? 'view' : 'approve');
    if (/^\/resellers\/commissions\/[^/]+\/reverse$/.test(path) || path === '/resellers/commissions/settle') return at('reseller_management', 'approve');
    if (path.startsWith('/kyc/resellers/')) return at('reseller_management', 'view');
    if (path === '/resellers' || path.startsWith('/resellers/')) return at('reseller_management', isGet ? 'view' : byMethod === 'create' && path === '/resellers/invites' ? 'create' : 'edit');

    // Staff and roles. Who may manage whom is checked again in the staff service.
    if (path.startsWith('/sub-admins') || path.startsWith('/staff') || path.startsWith('/roles')) {
        return at('staff_management');
    }

    // Approval queue: every admin has one (the service filters to what they may act on).
    // The maker-checker rules are the owner's to change; anyone may read them.
    if (isGet && (path === '/approvals' || path === '/approvals/counts' || path === '/approvals/settings')) return at(ANY_ADMIN);
    if (path === '/approvals/settings') return at('system_settings');

    // Account status / KYC: opening it needs view on that ID type's list; the
    // service then checks verify or approve for each change.
    if (path.startsWith('/kyc/sellers/')) return at('seller_management', 'view');
    if (path.startsWith('/kyc/riders/')) return at('delivery_management', 'view');

    // Read-only lookups.
    if (isGet && (
        path === '/customers' ||
        // Real ids only: /sellers/pending, /sellers/complaints etc. are lists with their own section.
        path === '/zones' || ZONE_DETAIL.test(path) ||
        path === '/sellers' || SELLER_DETAIL.test(path) ||
        path === '/orders' || path === '/orders/user-carts' ||
        path === '/global-search'
    )) return at(ANY_ADMIN);

    if (path.startsWith('/customers') || path.startsWith('/support-tickets')) return at('customer_management');

    // Owner-only money rules: commission, fees, payment and refund/return policy.
    if (
        path.startsWith('/seller-commissions') ||
        path.startsWith('/fee-settings') ||
        path.startsWith('/payment-settings') ||
        path.startsWith('/delivery/commission-rules') ||
        path.startsWith('/returns/settings')
    ) return at('commission_fees');

    // Deleted Accounts: seeing, restoring and removing deleted stores is part of deleting them.
    if (path === '/sellers/deleted' || /^\/sellers\/[^/]+\/(restore|permanent)$/.test(path)) return at('seller_management', 'delete');

    // Seller onboarding, KYC and activation.
    if (path === '/sellers' && !isGet) return at('seller_onboarding');
    if (path.startsWith('/sellers/pending') || path.startsWith('/sellers/unregistered')) return at('seller_onboarding');
    if (/^\/sellers\/[^/]+\/(approve|reject|status)$/.test(path) || /^\/sellers\/[^/]+\/channels\/[^/]+$/.test(path)) {
        return at('seller_activation', viewOr('approve'));
    }
    if (
        path.startsWith('/sellers') ||
        path.startsWith('/seller-settings') ||
        path.startsWith('/seller-subscription-settings') ||
        path.startsWith('/seller-subscriptions') ||
        path.startsWith('/zones') ||
        path.startsWith('/pincodes')
    ) return at('seller_management');

    // Catalog.
    if (
        path.startsWith('/categories') ||
        path.startsWith('/products') ||
        path.startsWith('/attributes') ||
        path.startsWith('/attribute-sets') ||
        path.startsWith('/product-reviews') ||
        path.startsWith('/inventory')
    ) return at('product_management', DECISION.test(path) ? viewOr('approve') : byMethod);

    if (path.startsWith('/offers') || path.startsWith('/offer-banners') || path.startsWith('/spin') || path.startsWith('/push-campaigns') || path.startsWith('/first-order-guard')) return at('promotions_management');

    // Refunds and returns are their own permission, apart from orders.
    if (/^\/orders\/[^/]+\/refund$/.test(path)) return at('refunds', viewOr('approve'));
    if (/^\/orders\/[^/]+\/invoice$/.test(path) && !isGet) return at('order_management', 'edit');
    if (path === '/orders/labels/pdf') return at('order_management', 'view');
    if (path === '/orders/export') return at('order_management', 'export');
    if (path === '/orders/invoices/day/generate') return at('order_management', 'edit');
    if (path.startsWith('/returns')) return at('refunds', DECISION.test(path) || /\/receive$/.test(path) ? viewOr('approve') : byMethod);
    if (path.startsWith('/orders') || path.startsWith('/order-detect-delivery')) return at('order_management');
    if (path.startsWith('/shipments') || path.startsWith('/checkouts')) return at('order_management');

    // Payouts: seller and rider withdrawals, rider cash settlements.
    if (path.startsWith('/withdrawals') || path.startsWith('/delivery/withdrawals') || path.startsWith('/delivery/cash-limit-settlements')) {
        return at('payouts', viewOr('approve'));
    }

    if (path.startsWith('/cod-remittances')) return at('report_management');
    if (/^\/delivery\/[^/]+\/(approve|reject)$/.test(path)) return at('delivery_management', viewOr('approve'));
    // "Deactivate" a rider is a suspension now (reason, history), so it needs approve.
    if (/^\/delivery\/[0-9a-fA-F]{24}$/.test(path) && String(method).toUpperCase() === 'DELETE') return at('delivery_management', 'approve');
    if (path.startsWith('/delivery') || path.startsWith('/dispatch-settings')) return at('delivery_management');
    if (path.startsWith('/coins')) return at('transaction_management');
    if (path.startsWith('/feedback-experiences') || path.startsWith('/reports')) return at('report_management');
    if (path === '/audit-logs/export') return at('audit_logs', 'export');
    if (path.startsWith('/audit-logs')) return at('audit_logs');
    if (path.startsWith('/driver-registration-fields')) return at('delivery_management');
    if (path.startsWith('/referral-settings') || path.startsWith('/cashback-settings')) return at('referral_rewards');
    if (path.startsWith('/contact-messages') || path.startsWith('/safety-emergency-reports')) return at('support_management');
    if (path.startsWith('/seller-app-banners') || path.startsWith('/quick-home-layout')) return at('banner_management');
    if (path.startsWith('/analytics') || path.startsWith('/sidebar-badges') || path.startsWith('/dashboard-stats')) return at('dashboard');
    if (path.startsWith('/pages-social-media')) return at('pages_social_media');

    // Owner-only courier credentials & provider selection.
    if (path.startsWith('/shipping-settings')) return at(SUPER_ADMIN_ONLY);

    // Global settings: owner only.
    if (
        path === '/ai' || path.startsWith('/ai/') ||
        path.startsWith('/feature-settings') || path.startsWith('/business-settings') ||
        path.startsWith('/power-scanning') ||
        path.startsWith('/notifications')
    ) return at('system_settings');

    // Deny by default: a route missing from this map is refused for everyone
    // but the owner. Add new admin routes above with the section they belong to.
    return at(SUPER_ADMIN_ONLY);
};

/** Kept for callers that only need the section. */
export const resolveSectionFromRequest = (path = '', method = '') => resolveAccessFromRequest(path, method).section;
