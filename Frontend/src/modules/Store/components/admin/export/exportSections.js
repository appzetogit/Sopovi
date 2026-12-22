/**
 * What "Download Excel" gives on each admin section.
 *
 * source: { title, endpoint, rows, columns, params?, expand?, single?, onlyIfOpened? }
 *  - rows: where the list sits in the response's `data`; omit when `data` is the list
 *  - columns: [label, field path or (row) => value, type]; type text (default), number, money, date
 *  - params: used only when the page itself has not asked for this list
 *  - expand: turns one row into several (an object of totals into label/value lines)
 *  - single: the endpoint returns everything at once
 *  - onlyIfOpened: a tab; included when the admin opened it
 *
 * Aadhaar, PAN and full bank details are left out on purpose: a file travels
 * further than a screen does.
 */
export const WHOLE_RESPONSE = "__all"

const pick = (row, path) => path.split(".").reduce((v, k) => v?.[k], row)
const words = (v) => {
  const s = String(v ?? "").replace(/[_-]+/g, " ").trim()
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : ""
}
const say = (path) => (r) => words(pick(r, path))
const joined = (...paths) => (r) => paths.map((p) => pick(r, p)).filter(Boolean).join(", ")
const itemLines = (items) =>
  (items || []).map((i) => `${i.quantity ?? 1} x ${i.name}${i.variantName ? ` (${i.variantName})` : ""}`).join("; ")
const channels = (r) =>
  ["quick", "shop"].filter((c) => r.channels?.[c] === true || r.channels?.[c]?.status === "approved").map(words).join(", ")
const stockOf = (r, c) => {
  const own = (r.variants || []).map((v) => v.stock?.[c]).filter((n) => n !== null && n !== undefined)
  return own.length ? own.reduce((a, b) => a + Number(b), 0) : r.stock?.[c]
}

/** { revenue: 5, orders: { total: 2 } } -> [{ label, value }] */
const figures = (obj, prefix = "") =>
  Object.entries(obj || {}).flatMap(([key, value]) => {
    const label = `${prefix}${words(key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase())}`
    if (value === null || value === undefined || Array.isArray(value)) return []
    return typeof value === "object" ? figures(value, `${label}: `) : [{ label, value }]
  })
const summary = (title, endpoint, part = (d) => d) => ({
  title,
  endpoint,
  single: true,
  rows: WHOLE_RESPONSE,
  columns: [["Figure", "label"], ["Value", "value", "number"]],
  expand: (d) => figures(part(d)),
})

const byPanel = ({ panel }) => ({ channel: panel })
const one = (title, endpoint, rows, columns, more = {}) => ({ sources: [{ title, endpoint, rows, columns, ...more }] })

const ORDER_COLUMNS = [
  ["Order ID", (r) => r.orderId || r.order_id],
  ["Placed on", "createdAt", "date"],
  ["Status", say("orderStatus")],
  ["Type", (r) => (r.fulfilmentMode === "standard" ? "Shop" : "Quick")],
  ["Customer", (r) => r.customerName || r.userId?.name],
  ["Customer phone", (r) => r.customerPhone || r.userId?.phone],
  ["Address", joined("deliveryAddress.street", "deliveryAddress.additionalDetails", "deliveryAddress.city", "deliveryAddress.state", "deliveryAddress.zipCode")],
  ["Store", "sellerId.sellerName"],
  ["Items", (r) => itemLines(r.items)],
  ["Item total", "pricing.subtotal", "money"],
  ["Discount", "pricing.discount", "money"],
  ["Coupon", "pricing.couponCode"],
  ["GST", "pricing.tax", "money"],
  ["Delivery fee", (r) => (Number(r.pricing?.deliveryFee) || 0) + (Number(r.pricing?.deliveryFeeGst) || 0), "money"],
  ["Platform fee", "pricing.platformFee", "money"],
  ["Order total", "pricing.total", "money"],
  ["Payment method", say("payment.method")],
  ["Payment status", say("payment.status")],
  ["Rider", "dispatch.deliveryPartnerId.name"],
  ["Courier", "shipment.courierName"],
  ["Tracking number", "shipment.awb"],
  ["Delivered on", (r) => r.deliveredAt || r.deliveryState?.deliveredAt, "date"],
  ["Cancelled by", say("cancelledBy")],
  ["Cancel reason", "cancellationReason"],
]
const orders = (title, status) =>
  one(title, "/admin/orders", "orders", ORDER_COLUMNS, {
    params: ({ fulfilmentMode }) => ({ fulfilmentMode, ...(status ? { status } : {}) }),
  })

const SELLER_COLUMNS = [
  ["Store", "sellerName"],
  ["Owner", "ownerName"],
  ["Phone", (r) => r.ownerPhone || r.primaryContactNumber],
  ["Email", "ownerEmail"],
  ["Status", (r) => words(r.accountStatus || r.status)],
  ["Sells in", channels],
  ["Zone", (r) => r.zoneId?.zoneName || r.zoneId?.name],
  ["Address", (r) => [r.addressLine1 || r.location?.addressLine1, r.area || r.location?.area].filter(Boolean).join(", ")],
  ["City", (r) => r.city || r.location?.city],
  ["State", (r) => r.state || r.location?.state],
  ["Pincode", (r) => r.pincode || r.location?.pincode],
  ["Rating", "rating", "number"],
  ["Reviews", "totalRatings", "number"],
  ["Joined on", "createdAt", "date"],
]

const RIDER_COLUMNS = [
  ["Name", "name"], ["Rider ID", "deliveryId"], ["Phone", "phone"], ["Email", "email"], ["Zone", "zone"],
  ["Vehicle", say("vehicleType")], ["Status", say("status")], ["Availability", say("availabilityStatus")],
  ["Orders", "totalOrders", "number"], ["Cash in hand", "cashInHand", "money"], ["Pocket balance", "pocketBalance", "money"],
  ["Total earning", "totalEarning", "money"], ["Bonus", "bonus", "money"], ["Withdrawn", "totalWithdrawn", "money"],
  ["Pending withdrawal", "pendingWithdrawal", "money"], ["Last seen", "lastLocationAt", "date"],
]
const riders = (title) => one(title, "/admin/delivery/partners", "deliveryPartners", RIDER_COLUMNS)

const SHIPMENT_COLUMNS = [
  ["Order ID", "orderId"], ["Placed on", "createdAt", "date"], ["Store", "seller.name"], ["Customer", "customer.name"],
  ["Customer phone", "customer.phone"], ["City", "destination.city"], ["Pincode", "destination.pincode"],
  ["Order total", "total", "money"], ["Payment method", say("paymentMethod")], ["Order status", say("orderStatus")],
  ["Courier", "shipment.courierName"], ["Tracking number", (r) => r.shipment?.awb || r.shipment?.cancelledAwb],
  ["Shipment status", (r) => words(r.shipmentStatus || r.shipment?.status)],
]

const RESELLER_PAYOUTS = {
  title: "Reseller payouts",
  endpoint: "/admin/resellers/payouts",
  rows: "items",
  columns: [
    ["Reseller", "resellerId.name"], ["Code", "resellerId.code"], ["Amount", "amount", "money"], ["Method", say("method")],
    ["Status", say("status")], ["Reference", "reference"], ["Reason", "reason"], ["Requested on", "createdAt", "date"], ["Paid on", "paidAt", "date"],
  ],
}

const CATALOG = {
  "/product-approval": one("Products to approve", "/admin/products/pending-approvals", "requests", [
    ["Product", "itemName"], ["Category", "category"], ["Store", "sellerName"], ["Price", "price", "money"],
    ["Compare-at price", "otherPrice", "money"], ["Options", (r) => (r.variants || []).map((v) => v.name)],
    ["Status", say("approvalStatus")], ["Requested on", "requestedAt", "date"],
  ], { params: byPanel }),
  "/products": one("Products", "/admin/products", "products", [
    ["Product", "name"], ["Store", "sellerName"], ["Category", "categoryName"], ["Price", "price", "money"],
    ["Compare-at price", "otherPrice", "money"], ["Options", (r) => (r.variants || []).map((v) => `${v.name}: ${v.price}`).join("; ")],
    ["SKU", (r) => (r.variants || []).map((v) => v.sku).filter(Boolean)], ["Sells in", channels],
    ["Quick stock", (r) => stockOf(r, "quick"), "number"], ["Shop stock", (r) => stockOf(r, "shop"), "number"],
    ["In stock", (r) => r.isAvailable !== false], ["Packed weight (g)", "weightGrams", "number"],
    ["Approval", say("approvalStatus")], ["Added on", "createdAt", "date"], ["Updated on", "updatedAt", "date"],
  ], { params: byPanel }),
  "/product-reviews": one("Product reviews", "/admin/product-reviews", "reviews", [
    ["Product", "productName"], ["Store", "sellerName"], ["Customer", "customerName"], ["Rating", "rating", "number"],
    ["Title", "title"], ["Review", "text"], ["Store reply", "reply.text"], ["Status", say("status")],
    ["Reports", "reportCount", "number"], ["Removed because", "moderationReason"], ["Written on", "createdAt", "date"],
  ]),
  "/low-stock": one("Low stock", "/admin/inventory/low-stock", "items", [
    ["Product", "name"], ["Option", "variantName"], ["Store", "sellerName"], ["Category", "categoryName"],
    ["Stock left", "qty", "number"], ["Alert at", "threshold", "number"], ["Channel", say("channel")],
  ], { params: byPanel }),
  "/categories": one("Categories", "/admin/categories", "categories", [
    ["Category", "name"], ["Type", say("type")], ["Sub-category", (r) => Boolean(r.parentId)], ["Products", "itemCount", "number"],
    ["Commission %", "commissionPercent", "number"], ["Needs FSSAI", "requiresFssai"],
    ["Made by", (r) => r.createdBySeller?.name || r.seller?.name || "Admin"], ["Active", "isActive"],
    ["Approval", say("approvalStatus")], ["Reject reason", "rejectionReason"],
  ]),
  "/attributes": { file: "Attributes", sources: [
    { title: "Attributes", endpoint: "/admin/attributes", rows: "attributes", columns: [
      ["Attribute", "name"], ["Values", (r) => (r.values || []).map((v) => v?.label || v?.value || v)], ["Active", (r) => r.isActive !== false],
    ] },
    { title: "Attribute sets", endpoint: "/admin/attribute-sets", rows: "attributeSets", columns: [
      ["Set", "name"], ["Attributes", (r) => (r.attributes || r.attributeIds || []).map((a) => a?.name).filter(Boolean)], ["Active", (r) => r.isActive !== false],
    ] },
  ] },
}

const SELLERS = {
  "/zone-setup": one("Zones", "/admin/zones", "zones", [
    ["Zone", (r) => r.zoneName || r.name], ["Country", "country"], ["Delivery time (min)", "etaMinutes", "number"], ["Active", "isActive"], ["Added on", "createdAt", "date"],
  ]),
  "/sellers": one("Sellers", "/admin/sellers", "sellers", SELLER_COLUMNS, { params: ({ panel }) => ({ status: "approved", channel: panel }) }),
  "/sellers/joining-request": one("Seller requests", "/admin/sellers/pending", undefined, SELLER_COLUMNS),
  "/sellers/unregistered": one("Unregistered sellers", "/admin/sellers/unregistered", undefined, [
    ["Store", "sellerName"], ["Owner", "ownerName"], ["Phone", "mobileNumber"], ["Email", "emailId"], ["Location", "location"], ["Received on", "createdAt", "date"],
  ]),
  "/sellers/deleted": one("Deleted sellers", "/admin/sellers/deleted", "items", [
    ["Store", "sellerName"], ["Owner", "ownerName"], ["Phone", "ownerPhone"], ["Zone", "zoneId.name"],
    ["Deleted by", (r) => r.deletedBy?.name || r.deletedBy?.email], ["Deleted on", "deletedAt", "date"], ["Joined on", "createdAt", "date"],
  ]),
  "/sellers/reviews": one("Seller reviews", "/admin/sellers/reviews", "reviews", [
    ["Order ID", "orderId"], ["Store", "seller"], ["Customer", "customer"], ["Rating", "rating", "number"], ["Review", "review"], ["Order date", "submittedAt", "date"],
  ]),
  "/sellers/complaints": one("Seller complaints", "/admin/sellers/complaints", "complaints", [
    ["Order ID", "orderId.orderId"], ["Store", "sellerId.sellerName"], ["Customer", "userId.name"], ["Customer phone", "userId.phone"],
    ["Issue", say("issueType")], ["Details", "description"], ["Status", say("status")], ["Store's answer", "sellerResponse"],
    ["Admin's answer", "adminResponse"], ["Raised on", "createdAt", "date"],
  ]),
  "/sellers/commission": one("Seller commission", "/admin/seller-commissions", "commissions", [
    ["Store", "sellerName"], ["Type", say("defaultCommission.type")], ["Commission", "defaultCommission.value", "number"], ["Notes", "notes"], ["Active", "status"],
  ]),
  "/sellers/subscription-history": { file: "Subscription billing", sources: [
    { title: "Subscription bills", endpoint: "/admin/seller-subscriptions/invoices", rows: "invoices", columns: [
      ["Month", (r) => r.billingMonthLabel || r.billingMonth], ["Store", "seller.sellerName"], ["Phone", "seller.ownerPhone"], ["Plan", say("planName")],
      ["Seller's earning", "gmv", "money"], ["Bill", "totalAmount", "money"], ["Paid", "paidAmount", "money"], ["Outstanding", "outstandingAmount", "money"],
      ["Status", say("status")], ["Wallet balance", "wallet.walletBalance", "money"],
    ] },
    { title: "Month totals", endpoint: "/admin/seller-subscriptions/summary", rows: "monthly", single: true, columns: [
      ["Month", (r) => r.label || r.billingMonth], ["Bills", "invoiceCount", "number"], ["Sellers' earning", "totalGmv", "money"], ["Billed", "totalBilled", "money"],
      ["Paid", "totalPaid", "money"], ["Waived", "totalWaived", "money"], ["Outstanding", "totalOutstanding", "money"],
    ] },
  ] },
}

const ORDERS = {
  "/orders/all": orders("Orders"),
  "/orders/pending": orders("Pending orders", "pending"),
  "/orders/processing": orders("Processing orders", "processing"),
  "/orders/out-for-delivery": orders("Out for delivery", "out-for-delivery"),
  "/orders/delivered": orders("Delivered orders", "delivered"),
  "/orders/canceled": orders("Cancelled orders", "canceled"),
  "/orders/seller-cancelled": orders("Seller cancelled orders", "cancelled"),
  "/orders/payment-failed": orders("Payment failed orders", "payment-failed"),
  "/orders/refunded": orders("Refunded orders", "refunded"),
  "/orders/offline-payments": orders("Offline payment orders", "offline-payments"),
  "/order-detect-delivery": orders("Orders and riders"),
  "/order-report/regular": orders("Order report"),
  "/orders/user-carts": one("User carts", "/admin/orders/user-carts", "carts", [
    ["Customer", "userName"], ["Phone", "userPhone"], ["Email", "userEmail"], ["Store", "sellerName"], ["Type", (r) => (r.mode === "quick" ? "Quick" : "Shop")],
    ["Items", (r) => itemLines(r.items)], ["Item count", "itemCount", "number"], ["Item total", "subtotal", "money"], ["Updated on", "updatedAt", "date"],
  ]),
  "/shipments": one("Courier shipments", "/admin/shipments", "data", SHIPMENT_COLUMNS),
  "/shipments/ndr": one("NDR queue", "/admin/shipments/ndr", "data", [
    ...SHIPMENT_COLUMNS, ["Failed attempts", "ndr.attempts", "number"], ["Last reason", "ndr.lastReason"], ["Last attempt", "ndr.lastAt", "date"],
    ["Action taken", say("ndr.action")], ["Action on", "ndr.actionAt", "date"],
  ]),
  "/shipments/rto": one("RTO queue", "/admin/shipments/rto", "data", [
    ...SHIPMENT_COLUMNS, ["Prepaid", "prepaid"], ["Return started", "rto.initiatedAt", "date"], ["Received on", "rto.receivedAt", "date"],
  ]),
  "/returns": one("Returns", "/admin/returns", "data", [
    ["Order ID", "orderReadableId"], ["Store", "sellerName"], ["Items", (r) => itemLines(r.items)], ["Reason", say("reason")], ["Comment", "comment"],
    ["Status", say("status")], ["Item value", "amounts.itemsValue", "money"], ["Refund amount", "amounts.refundAmount", "money"],
    ["Coins back", "amounts.coinsBack", "number"], ["Refund to", say("refundTo")], ["Refund status", say("refund.status")],
    ["Requested on", "createdAt", "date"], ["Refunded on", "refundedAt", "date"],
  ]),
  "/cod-remittances": { file: "COD remittances", sources: [
    { title: "Courier remittances", endpoint: "/admin/cod-remittances", rows: "data", columns: [
      ["Reference", "reference"], ["Courier", "courier"], ["Date", "date", "date"], ["Received", "totals.received", "money"], ["Expected", "totals.expected", "money"],
      ["Matched", "totals.matched", "number"], ["Short", "totals.short", "number"], ["Excess", "totals.excess", "number"], ["Unexpected", "totals.unexpected", "number"], ["Note", "note"],
    ] },
    { title: "Outstanding COD", endpoint: "/admin/cod-remittances/outstanding", rows: "rows", single: true, columns: [
      ["Order ID", "orderId"], ["Courier", "courierName"], ["Tracking number", "awb"], ["Amount", "expected", "money"], ["Delivered on", "deliveredAt", "date"],
    ] },
    summary("COD totals", "/admin/cod-remittances/summary"),
  ] },
  "/checkouts": one("Checkouts", "/admin/checkouts", "data", [
    ["Checkout ID", "checkoutId"], ["Date", "createdAt", "date"], ["Customer", "customer.name"], ["Phone", "customer.phone"], ["Type", (r) => (r.mode === "quick" ? "Quick" : "Shop")],
    ["Orders", "orderCount", "number"], ["Stores", "sellerCount", "number"], ["Total", "grandTotal", "money"], ["Payment method", say("payment.method")],
    ["Payment status", say("payment.status")], ["Coupon", "couponCode"], ["Coins used", "coinsUsed", "number"], ["Status", say("status")],
  ]),
}

const PROMOTIONS = {
  "/coupons": one("Coupons and offers", "/admin/offers", "offers", [
    ["Coupon", "couponCode"], ["Stores", "sellerName"], ["Type", say("discountType")], ["Discount %", "discountPercentage", "number"], ["Flat discount", "originalPrice", "money"],
    ["Max discount", "maxDiscount", "money"], ["Minimum order", "minOrderValue", "money"], ["For", (r) => (r.customerGroup === "new" ? "New customers" : "Everyone")],
    ["Used", "usedCount", "number"], ["Limit", "usageLimit", "number"], ["Paid by admin %", "adminBearPercentage", "number"], ["Paid by store %", "sellerBearPercentage", "number"],
    ["Made by", say("createdByRole")], ["Status", say("status")], ["Ends on", "endDate", "date"],
  ]),
  "/coins": { file: "Platform coins", sources: [summary("Platform coins", "/admin/coins/report")] },
  "/spin-campaigns": { file: "Spin wheel", sources: [
    { title: "Spin campaigns", endpoint: "/admin/spin/campaigns", columns: [
      ["Campaign", "title"], ["Status", say("scheduleStatus")], ["Active", "isActive"], ["Spins per day", "dailyLimit", "number"], ["Monthly coin budget", "monthlyCoinBudget", "number"],
      ["Prizes", (r) => (r.segments || []).map((s) => s.label)], ["Starts on", "startsAt", "date"], ["Ends on", "endsAt", "date"],
    ] },
    summary("Spins this month", "/admin/spin/report"),
  ] },
  "/push-campaigns": one("Push campaigns", "/admin/push-campaigns", "items", [
    ["Campaign", "title"], ["Message", "message"], ["Audience", "audienceLabel"], ["Schedule", say("schedule.type")], ["Status", say("status")], ["Runs", "runCount", "number"],
    ["Sent", "stats.sent", "number"], ["Opened", "stats.opened", "number"], ["Failed", "stats.failed", "number"], ["Skipped", "stats.skipped", "number"],
    ["Next run", "nextRunAt", "date"], ["Made on", "createdAt", "date"],
  ]),
  "/first-order-claims": one("First-order claims", "/admin/first-order-guard/claims", "items", [
    ["Customer", (r) => (r.user || r.userId)?.name], ["Phone", (r) => (r.user || r.userId)?.phone], ["Offer", "offerCode"], ["Order", "orderId"], ["Checkout", "checkoutId"],
    ["Flagged", (r) => Boolean(r.flagged)], ["Why flagged", "flagReason"], ["Claimed on", "createdAt", "date"],
  ]),
}

const PEOPLE = {
  "/customers": one("Customers", "/admin/customers", "customers", [
    ["Name", "name"], ["Phone", "phone"], ["Email", "email"], ["Orders", "totalOrder", "number"], ["Order value", "totalOrderAmount", "money"], ["Active", "isActive"],
    ["Joined on", (r) => r.joiningDate || r.createdAt, "date"],
  ]),
  "/support-tickets": one("Support tickets", "/admin/support-tickets", "tickets", [
    ["From", say("source")], ["Name", (r) => r.user?.name || r.sellerName], ["Phone", "user.phone"], ["Store", "sellerName"], ["Type", say("type")], ["Issue", say("issueType")],
    ["Subject", "subject"], ["Details", "description"], ["Priority", say("priority")], ["Status", say("status")], ["Answer", "adminResponse"], ["Raised on", "createdAt", "date"],
  ]),
  "/contact-messages": one("User feedback", "/admin/contact-messages", "reviews", [
    ["Name", "customer.name"], ["Phone", "customer.phone"], ["Email", "customer.email"], ["From", say("module")], ["Rating", "rating", "number"], ["Message", "comment"], ["Sent on", "submittedAt", "date"],
  ]),
  "/safety-emergency-reports": one("Safety emergencies", "/admin/safety-emergency-reports", "safetyEmergencies", [
    ["Name", "userName"], ["Email", "userEmail"], ["Phone", "userPhone"], ["Message", "message"], ["Priority", say("priority")], ["Status", say("status")],
    ["Answer", "adminResponse"], ["Reported on", "createdAt", "date"],
  ]),
}

const DELIVERY = {
  "/delivery-partners": riders("Riders"),
  "/delivery-partners/live-tracking": riders("Riders now"),
  "/delivery-partners/join-request": one("Rider requests", "/admin/delivery/join-requests", "requests", [
    ["Name", "name"], ["Phone", "phone"], ["Email", "email"], ["Area", "zone"], ["Vehicle", say("vehicleType")], ["Job type", say("jobType")], ["Status", say("status")], ["Reject reason", "rejectionReason"],
  ]),
  "/delivery-partners/reviews": one("Rider reviews", "/admin/delivery/reviews", "reviews", [
    ["Order ID", "orderId"], ["Rider", "deliveryman"], ["Rider phone", "deliverymanPhone"], ["Customer", "customer"], ["Customer phone", "customerPhone"],
    ["Rating", "rating", "number"], ["Review", "review"], ["Order date", "submittedAt", "date"], ["Delivered on", "deliveredAt", "date"],
  ]),
  "/delivery-partners/bonus": one("Rider bonus", "/admin/delivery/bonus-transactions", "transactions", [
    ["Transaction ID", "transactionId"], ["Rider", "deliveryman"], ["Rider ID", "deliveryId"], ["Bonus", "amount", "money"], ["Reference", "reference"], ["Given on", "createdAt", "date"],
  ]),
  "/delivery-partners/earning-addon": one("Earning offers", "/admin/delivery/earning-addons", "earningAddons", [
    ["Offer", "title"], ["Details", "description"], ["Orders needed", "requiredOrders", "number"], ["Earning", "earningAmount", "money"], ["Redeemed", "currentRedemptions", "number"],
    ["Limit", "maxRedemptions", "number"], ["Status", say("status")], ["Starts on", "startDate", "date"], ["Ends on", "endDate", "date"],
  ]),
  "/delivery-partners/earning-addon-history": one("Earning offer history", "/admin/delivery/earning-addon-history", "history", [
    ["Rider", "deliveryman"], ["Rider ID", "deliveryId"], ["Phone", "deliveryPhone"], ["Offer", "offerTitle"], ["Orders done", "ordersCompleted", "number"],
    ["Orders needed", "ordersRequired", "number"], ["Earning", "earningAmount", "money"], ["Total earning", "totalEarning", "money"], ["Status", say("status")], ["Completed on", "completedAt", "date"],
  ]),
  "/delivery-partners/earnings": one("Rider earnings", "/admin/delivery/earnings", "earnings", [
    ["Order ID", "orderId"], ["Rider", "deliveryPartnerName"], ["Phone", "deliveryPartnerPhone"], ["Store", "sellerName"], ["Earning", "amount", "money"],
    ["Order total", "orderTotal", "money"], ["Delivery fee", "deliveryFee", "money"], ["Order status", say("orderStatus")], ["Date", "createdAt", "date"],
  ]),
  "/delivery-withdrawal": one("Rider withdrawals", "/admin/delivery/withdrawals", "requests", [
    ["Rider", "deliveryName"], ["Rider ID", "deliveryIdString"], ["Phone", "deliveryPhone"], ["Amount", "amount", "money"], ["Status", "status"],
    ["Requested on", (r) => r.requestedAt || r.createdAt, "date"], ["Processed on", "processedAt", "date"], ["Reject reason", "rejectionReason"],
  ]),
  "/delivery-boy-wallet": one("Rider wallets", "/admin/delivery/wallets", "wallets", [
    ["Rider", "name"], ["Rider ID", "deliveryIdString"], ["Orders", "totalOrders", "number"], ["Cash collected", "cashCollected", "money"], ["Cash limit", "availableCashLimit", "money"],
    ["Cash limit left", "remainingCashLimit", "money"], ["Pocket balance", "pocketBalance", "money"], ["Total earning", "totalEarning", "money"], ["Bonus", "bonus", "money"], ["Withdrawn", "totalWithdrawn", "money"],
  ]),
  "/cash-limit-settlement": one("Cash settlements", "/admin/delivery/cash-limit-settlements", "transactions", [
    ["Rider", "deliveryName"], ["Phone", "deliveryIdString"], ["Amount", "amount", "money"], ["Status", say("status")], ["Payment ID", "razorpayPaymentId"], ["Date", "createdAt", "date"],
  ]),
  "/delivery-boy-commission": one("Rider commission rules", "/admin/delivery/commission-rules", "commissions", [
    ["Rule", "name"], ["From km", "minDistance", "number"], ["To km", "maxDistance", "number"], ["Base pay", "basePayout", "money"], ["Per km", "commissionPerKm", "money"], ["Active", "status"],
  ]),
  "/delivery-support-tickets": one("Rider support tickets", "/admin/delivery/support-tickets", "tickets", [
    ["Ticket ID", "ticketId"], ["Rider", "deliveryPartner.name"], ["Phone", "deliveryPartner.phone"], ["Subject", "subject"], ["Details", "description"], ["Category", say("category")],
    ["Priority", say("priority")], ["Status", say("status")], ["Answer", "adminResponse"], ["Raised on", "createdAt", "date"], ["Answered on", "respondedAt", "date"],
  ]),
  "/delivery-order-reassignment-requests": one("Reassignment requests", "/admin/delivery/order-emergency-requests", "requests", [
    ["Order ID", (r) => r.order?.orderId || r.order?.order_id], ["Rider", "deliveryPartner.name"], ["Rider phone", "deliveryPartner.phone"], ["Store", (r) => r.seller?.sellerName || r.seller?.name],
    ["Reason", "reason"], ["Status", say("status")], ["Failed because", "failureReason"], ["Order status", say("order.orderStatus")], ["Requested on", "createdAt", "date"],
  ]),
}

const REPORTS = {
  "": { file: "Dashboard", sources: [
    summary("Dashboard", "/admin/dashboard-stats"),
    { title: "Month by month", endpoint: "/admin/dashboard-stats", rows: "monthlyData", single: true, columns: [
      ["Month", "month"], ["Orders", "orders", "number"], ["Revenue", "revenue", "money"], ["Commission", "commission", "money"],
    ] },
  ] },
  "/transaction-report": { file: "Transaction report", sources: [
    { title: "Transactions", endpoint: "/admin/reports/transactions", rows: "transactions", columns: [
      ["Order ID", "orderId"], ["Store", "seller"], ["Customer", "customerName"], ["Item total", "totalItemAmount", "money"], ["Item discount", "itemDiscount", "money"],
      ["Coupon discount", "couponDiscount", "money"], ["Discount paid by admin", "adminDiscountShare", "money"], ["Discount paid by store", "sellerDiscountShare", "money"],
      ["After discount", "discountedAmount", "money"], ["GST", "vatTax", "money"], ["Delivery fee", "deliveryCharge", "money"], ["Platform fee", "platformFee", "money"],
      ["Order total", "orderAmount", "money"], ["Status", say("status")],
    ] },
    summary("Totals", "/admin/reports/transactions", (d) => d.summary),
  ] },
  "/tax-report": { file: "Tax report", sources: [
    { title: "Tax report", endpoint: "/admin/reports/tax", rows: "reports", columns: [
      ["Income from", "incomeSource"], ["Orders", "orderCount", "number"], ["Total income", "totalIncome", "money"], ["Total tax", "totalTax", "money"],
    ] },
    summary("Totals", "/admin/reports/tax", (d) => d.stats),
  ] },
  "/seller-report": one("Seller report", "/admin/reports/sellers", "sellers", [
    ["Store", "sellerName"], ["Zone", "zoneName"], ["Products", "totalProduct", "number"], ["Orders", "totalOrder", "number"], ["Order value", "totalOrderAmount", "money"],
    ["Discount given", "totalDiscountGiven", "money"], ["Admin commission", "totalAdminCommission", "money"], ["GST", "totalVATTAX", "money"], ["Rating", "averageRatings", "number"],
    ["Reviews", "reviews", "number"], ["Status", say("status")],
  ]),
  "/customer-report/feedback-experience": one("Feedback experience", "/admin/feedback-experiences", "feedbacks", [
    ["Name", "userName"], ["Phone", "userPhone"], ["Email", "userEmail"], ["From", say("module")], ["Rating", "rating", "number"], ["Comment", "comment"], ["Date", "createdAt", "date"],
  ]),
  "/seller-withdraws": one("Seller withdrawals", "/admin/withdrawals", "requests", [
    ["Store", "sellerName"], ["Store ID", "sellerIdString"], ["Amount", "amount", "money"], ["Status", "status"], ["Requested on", (r) => r.requestedAt || r.createdAt, "date"],
    ["Processed on", "processedAt", "date"], ["Processed by", (r) => r.processedBy?.name || r.processedBy?.email], ["Reject reason", "rejectionReason"],
  ]),
  "/payments/reconciliation": one("Payment reconciliation", "/admin/reports/payments/reconciliation", "rows", [
    ["Kind", say("kind")], ["Reference", "ref"], ["Payment ID", "paymentId"], ["Expected", "expected", "money"], ["Received", "captured", "money"], ["Result", say("status")],
    ["Gateway status", say("gatewayStatus")], ["Error", "error"], ["Date", "createdAt", "date"],
  ], { single: true }),
  "/resellers": { file: "Resellers", sources: [
    { title: "Resellers", endpoint: "/admin/resellers", rows: "items", columns: [
      ["Name", "name"], ["Phone", "phone"], ["Email", "email"], ["Code", "code"], ["Tier", say("tier")], ["Status", say("accountStatus")], ["Orders", "stats.orders", "number"],
      ["Pending commission", "stats.pending", "money"], ["Confirmed commission", "stats.confirmed", "money"], ["Flagged", "stats.flagged", "number"], ["Joined on", "createdAt", "date"],
    ] },
    { title: "Reseller commission", endpoint: "/admin/resellers/commissions", rows: "items", onlyIfOpened: true, columns: [
      ["Reseller", "resellerId.name"], ["Code", "resellerId.code"], ["Order ID", "orderCode"], ["Order amount", "orderAmount", "money"], ["Commission", "amount", "money"],
      ["Status", say("status")], ["Reason", "reason"], ["Flagged", "flagged"], ["Why flagged", "flagReason"], ["Date", "createdAt", "date"], ["Confirmed on", "confirmedAt", "date"],
    ] },
    { ...RESELLER_PAYOUTS, onlyIfOpened: true },
    { title: "Reseller invites", endpoint: "/admin/resellers/invites", rows: "items", onlyIfOpened: true, columns: [
      ["Name", "name"], ["Phone", "phone"], ["Status", say("status")], ["Made on", "createdAt", "date"], ["Expires on", "expiresAt", "date"],
    ] },
  ] },
  "/reseller-payouts": { sources: [RESELLER_PAYOUTS] },
}

const SYSTEM = {
  "/employees": one("Staff", "/admin/sub-admins", "items", [
    ["Name", "name"], ["Email", "email"], ["Phone", "phone"], ["Role", "role.name"], ["Level", "level", "number"], ["2-step sign-in", "security.twoFactorEnabled"], ["Active", "isActive"], ["Added on", "createdAt", "date"],
  ]),
  "/roles": one("Roles", "/admin/roles", "items", [
    ["Role", "name"], ["Details", "description"], ["Level", "level", "number"], ["Staff", "staffCount", "number"], ["Sees log of", say("logScope")],
    ["Permissions", (r) => Object.entries(r.permissions || {}).filter(([, a]) => a?.length).map(([s, a]) => `${words(s)}: ${a.join("/")}`).join("; ")],
  ]),
  "/approvals": one("Approval queue", "/admin/approvals", "items", [
    ["Type", say("type")], ["Name", "name"], ["Status", "statusLabel"], ["Reason", "reason"], ["Prepared by", "preparedByName"], ["Waiting since", "since", "date"], ["Waiting (hours)", "ageHours", "number"], ["Late", "overdue"],
  ]),
  "/broadcast-notification": one("Broadcast notifications", "/admin/notifications/broadcast", "items", [
    ["Title", "title"], ["Message", (r) => r.message || r.body], ["Sent to", "targetLabel"], ["Sent on", "createdAt", "date"],
  ]),
  "/ai/conversations": one("AI conversations", "/admin/ai/conversations", "conversations", [
    ["Customer", (r) => (r.user || r.userId)?.name], ["Phone", (r) => (r.user || r.userId)?.phone], ["First message", "firstMessage"], ["Messages", "messageCount", "number"],
    ["Tokens", "totalTokens", "number"], ["Support ticket", (r) => Boolean(r.supportTicketId)], ["Started on", "createdAt", "date"],
  ]),
  "/ai/usage": { file: "AI usage", sources: [
    { title: "Day by day", endpoint: "/admin/ai/usage", rows: "daily", single: true, columns: [
      ["Day", "day"], ["Messages", "messages", "number"], ["Customers", "activeUsers", "number"], ["AI calls", "llmCalls", "number"], ["Tokens", "totalTokens", "number"], ["Cost (USD)", "estimatedCostUsd", "money"],
    ] },
    { title: "Top customers", endpoint: "/admin/ai/usage", rows: "topUsers", single: true, columns: [
      ["Customer", (r) => r.user?.name || r.name], ["Phone", (r) => r.user?.phone || r.phone], ["Messages", "messages", "number"], ["Tokens", "totalTokens", "number"],
    ] },
    summary("Totals", "/admin/ai/usage", (d) => d.totals),
  ] },
}

const SECTIONS = { ...CATALOG, ...SELLERS, ...ORDERS, ...PROMOTIONS, ...PEOPLE, ...DELIVERY, ...REPORTS, ...SYSTEM }

/**
 * The section for a page inside the panel ("/orders/all"), or null. The
 * activity log and the SLA, commission and coin-liability reports are left
 * out: they already have their own Excel button.
 */
export const exportSectionFor = (subPath) => SECTIONS[subPath] || null
export const EXPORT_PATHS = Object.keys(SECTIONS)
