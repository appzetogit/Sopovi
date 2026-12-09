/**
 * Phase 8 demo seed for STAGING. Builds the demo world through the running
 * API, acting as the demo staff, so the activity log fills with real entries:
 *
 *   cd /opt/sopovi-staging/app/Backend && node scripts/seed-demo.mjs
 *
 * - a delivery zone and one store at every account status
 *   (draft, pending, under review, on hold, needs re-upload, active, suspended, rejected);
 *   the KYC executive verifies, the ops lead decides;
 * - products in the active store (approved by the catalog manager);
 * - a reseller (KYC exec verifies, ops lead activates) whose link brings
 *   orders: delivered and confirmed, delivered and pending, cancelled (reversed),
 *   and the reseller's own order (no commission); then a payout approved and
 *   paid by the support/finance executive.
 *
 * Customers and the rider sign in by OTP, so those accounts are written
 * directly (as the e2e tests do). Refuses to run unless the database name
 * contains "staging". Run once; a second run stops if the demo store exists.
 */
import 'dotenv/config';
import mongoose from 'mongoose';

const API = process.env.SEED_API || `http://127.0.0.1:${process.env.PORT || 5451}/api/v1`;
const uri = process.env.MONGO_URI || process.env.MONGODB_URI || '';
const dbName = (uri.split('/').pop() || '').split('?')[0];
if (!dbName.includes('staging')) {
    console.error(`Refusing to seed "${dbName}": staging only.`);
    process.exit(2);
}

await mongoose.connect(uri);
const db = mongoose.connection.db;
const { signAccessToken } = await import('../src/core/auth/token.util.js');
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const DAY = 24 * 60 * 60 * 1000;
const log = (...a) => console.log('•', ...a);

async function call(method, path, { as, body } = {}) {
    const headers = { 'content-type': 'application/json', 'x-device-id': 'demo-seed' };
    if (as) headers.authorization = `Bearer ${as}`;
    const res = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null;
    try {
        json = await res.json();
    } catch {
        /* empty */
    }
    return { status: res.status, body: json };
}
async function ok(res, what, want = [200, 201]) {
    const r = await res;
    if (!want.includes(r.status)) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body?.message || r.body)}`);
    return r.body?.data;
}
const waitFor = async (fn, what, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await fn()) return;
        await new Promise((r) => setTimeout(r, 700));
    }
    throw new Error(`timed out waiting for ${what}`);
};

/* ---- people ---- */
const adminToken = async (email) => {
    const a = await db.collection('admins').findOne({ email });
    if (!a) throw new Error(`missing admin ${email}`);
    return { id: a._id, name: a.name || email, as: signAccessToken({ userId: String(a._id), role: 'ADMIN', adminType: a.adminType, sessionEpoch: Number(a.sessionEpoch) || 0 }) };
};
const ops = await adminToken('opslead@sopovi.demo');
const kyc = await adminToken('kyc@sopovi.demo');
const catalog = await adminToken('catalog@sopovi.demo');
const finance = await adminToken('support@sopovi.demo');

if (await db.collection('sellers').findOne({ sellerName: /^Demo · Active/ })) {
    console.log('Demo data is already there (store "Demo · Active ..."). Nothing to do.');
    process.exit(0);
}

const ZONE = [
    { latitude: 12.90, longitude: 77.55 }, { latitude: 12.90, longitude: 77.65 },
    { latitude: 13.00, longitude: 77.65 }, { latitude: 13.00, longitude: 77.55 },
];
const STORE_AT = { lat: 12.9716, lng: 77.5946 };
const CUSTOMER_AT = { lat: 12.9352, lng: 77.6245 };
let seq = 0;
const phone = (p) => `${p}${String(Date.now() % 1e5).padStart(5, '0')}${String(++seq).padStart(3, '0')}`.slice(0, 10);

let zoneId = (await db.collection('zones').findOne({ name: 'Bengaluru Central (demo)' }))?._id;
if (!zoneId) {
    // The owner account must change its password before using the API, so the zone is written directly.
    const { Zone } = await import('../src/modules/commerce/admin/models/zone.model.js');
    const z = await Zone.create({ name: 'Bengaluru Central (demo)', zoneName: 'Bengaluru Central (demo)', country: 'India', unit: 'kilometer', coordinates: ZONE, isActive: true });
    zoneId = z._id;
    log('zone created');
}

/* ---- stores at every status ---- */
const KYC = { panNumber: 'ABCDE1234F', nameOnPan: 'Demo Owner', accountNumber: '123456789012', ifscCode: 'HDFC0001234', accountHolderName: 'Demo Owner' };
async function register(label, withKyc = true) {
    const d = await ok(call('POST', '/seller/register', {
        body: {
            sellerName: `Demo · ${label} Store`, ownerName: `${label} Owner`, ownerPhone: phone('95'),
            channels: 'quick,shop', zoneId: String(zoneId), pincode: '560001', addressLine1: '12 MG Road', city: 'Bengaluru', state: 'KA',
            latitude: String(STORE_AT.lat), longitude: String(STORE_AT.lng), ...(withKyc ? KYC : {}),
        },
    }), `register ${label}`);
    return d._id;
}
const kycView = (id) => ok(call('GET', `/admin/kyc/sellers/${id}`, { as: kyc.as }), 'open KYC');
const doc = (id, key, decision, reason) => ok(call('PATCH', `/admin/kyc/sellers/${id}/documents/${key}`, { as: kyc.as, body: { decision, reason } }), `${decision} ${key}`);
const status = (who, id, action, extra = {}) => ok(call('POST', `/admin/kyc/sellers/${id}/status`, { as: who.as, body: { action, ...extra } }), `${action}`);
async function verifyAll(id) {
    const v = await kycView(id);
    for (const d of v.documents.filter((x) => x.present && x.status !== 'verified')) await doc(id, d.key, 'verified');
}

const stores = {};
// A draft: the KYC executive prepares a store ID in the admin panel (maker).
stores.draft = (await ok(call('POST', '/admin/sellers', {
    as: kyc.as,
    body: { sellerName: 'Demo · Draft Store', sellIn: ['quick', 'shop'], ownerName: 'Draft Owner', ownerPhone: phone('95'), zoneId: String(zoneId), location: { latitude: STORE_AT.lat, longitude: STORE_AT.lng, addressLine1: '12 MG Road', city: 'Bengaluru', state: 'KA', pincode: '560001' } },
}), 'draft store'))?._id;
stores.pending = await register('Pending');
stores.under_review = await register('Under Review');
await status(kyc, stores.under_review, 'start_review');
stores.on_hold = await register('On Hold');
await status(kyc, stores.on_hold, 'hold', { reason: 'Waiting for the shop licence (demo)' });
stores.need_reupload = await register('Needs Re-upload');
await status(kyc, stores.need_reupload, 'request_reupload', { reason: 'Please upload a clear PAN photo (demo)', rejectDocuments: [{ key: 'pan', reason: 'PAN photo is blurred (demo)' }] }).catch((e) => log('re-upload:', e.message));
stores.rejected = await register('Rejected');
await status(ops, stores.rejected, 'reject', { reason: 'Duplicate of an existing store (demo)' });
stores.active = await register('Active');
await verifyAll(stores.active);
await status(ops, stores.active, 'activate');
for (const c of ['quick', 'shop']) await ok(call('PATCH', `/admin/sellers/${stores.active}/channels/${c}`, { as: ops.as, body: { action: 'approve' } }), `channel ${c}`);
stores.suspended = await register('Suspended');
await verifyAll(stores.suspended);
await status(ops, stores.suspended, 'activate');
await status(ops, stores.suspended, 'suspend', { reason: 'Repeated late deliveries (demo)' });
const statuses = await db.collection('sellers').find({ _id: { $in: Object.values(stores).map(oid) } }).project({ sellerName: 1, accountStatus: 1 }).toArray();
log('stores:', statuses.map((s) => `${s.sellerName} → ${s.accountStatus}`).join('; '));

/* ---- products ---- */
const seller = { as: signAccessToken({ userId: String(stores.active), role: 'SELLER' }) };
const products = [];
for (const [name, price] of [['Cotton Kurta', 1500], ['Linen Shirt', 1200], ['Silk Saree', 2400]]) {
    const created = (await ok(call('POST', '/seller/products', {
        as: seller.as, body: { name, channels: { quick: true, shop: true }, variants: [{ attributes: { Size: 'M' }, price, mrp: Math.round(price * 1.25), stock: { quick: 40, shop: 40 } }] },
    }), `product ${name}`)).product;
    await ok(call('PATCH', `/admin/products/${created._id}/approve`, { as: catalog.as, body: {} }), `approve ${name}`);
    products.push(created);
}
log('products listed and approved:', products.length);

/* ---- rider and customers ---- */
const { DeliveryPartner } = await import('../src/modules/commerce/delivery/models/deliveryPartner.model.js');
const rlat = STORE_AT.lat + 0.002;
const rlng = STORE_AT.lng + 0.002;
const rider = await DeliveryPartner.create({
    name: 'Demo Rider', phone: phone('96'), status: 'approved', accountStatus: 'active', availabilityStatus: 'online', zoneId,
    lastLat: rlat, lastLng: rlng, lastLocationAt: new Date(), lastLocation: { type: 'Point', coordinates: [rlng, rlat] },
});
const riderAs = signAccessToken({ userId: String(rider._id), role: 'DELIVERY_PARTNER' });
const customer = async (name) => {
    const id = new mongoose.Types.ObjectId();
    await db.collection('users').insertOne({ _id: id, name, phone: phone('97'), role: 'USER', isActive: true, status: 'active', createdAt: new Date() });
    return { id, name, as: signAccessToken({ userId: String(id), role: 'USER' }) };
};
const resellerUser = await customer('Riya Sharma (demo reseller)');
const buyers = [await customer('Aman (demo customer)'), await customer('Neha (demo customer)'), await customer('Kabir (demo customer)')];

/* ---- reseller ---- */
const signup = await ok(call('POST', '/reseller/signup', {
    as: resellerUser.as,
    body: { name: 'Riya Sharma', panNumber: 'FGHIJ5678K', nameOnPan: 'Riya Sharma', accountNumber: '987654321012', ifscCode: 'ICIC0004321', accountHolderName: 'Riya Sharma', upiId: 'riya@okicici' },
}), 'reseller sign-up');
const resellerId = signup.reseller.id;
const rv = await ok(call('GET', `/admin/kyc/resellers/${resellerId}`, { as: kyc.as }), 'reseller KYC');
for (const d of rv.documents.filter((x) => x.present && x.status !== 'verified')) {
    await ok(call('PATCH', `/admin/kyc/resellers/${resellerId}/documents/${d.key}`, { as: kyc.as, body: { decision: 'verified' } }), `verify reseller ${d.key}`);
}
await ok(call('POST', `/admin/kyc/resellers/${resellerId}/status`, { as: ops.as, body: { action: 'activate' } }), 'activate reseller');
const code = (await ok(call('GET', '/reseller/me', { as: resellerUser.as }), 'reseller me')).reseller.code;
log('reseller active, code', code);

const address = (who) => ({
    label: 'Home', name: who.name, street: `${++seq} Residency Road`, city: 'Bengaluru', state: 'KA', zipCode: '560025',
    phone: phone('98'), latitude: CUSTOMER_AT.lat, longitude: CUSTOMER_AT.lng, location: { type: 'Point', coordinates: [CUSTOMER_AT.lng, CUSTOMER_AT.lat] },
});
async function orderViaLink(who, product, qty) {
    const click = await ok(call('POST', '/reseller-links/click', { body: { code, target: `/product/${product._id}` } }), 'link');
    const v = product.variants[0];
    const placed = await ok(call('POST', '/orders/checkout', {
        as: who.as,
        body: {
            items: [{ itemId: String(product._id), variantId: String(v._id), sellerId: String(stores.active), name: product.name, price: v.price, quantity: qty }],
            deliveryAddress: address(who), fulfilmentMode: 'quick', paymentMethod: 'cash', resellerRef: click.clickId,
        },
    }), 'checkout');
    return String(placed.childOrders[0]._id || placed.childOrders[0].id);
}
async function deliver(orderId, who) {
    for (const orderStatus of ['confirmed', 'preparing', 'ready_for_pickup']) {
        await ok(call('PATCH', `/seller/orders/${orderId}/status`, { as: seller.as, body: { orderStatus } }), `seller ${orderStatus}`);
    }
    await waitFor(async () => {
        const r = await call('GET', '/delivery/orders/available', { as: riderAs });
        return (r.body?.data?.data || []).some((o) => String(o._id || o.id || o.orderMongoId) === orderId);
    }, 'rider offer');
    await ok(call('PATCH', `/delivery/orders/${orderId}/accept`, { as: riderAs }), 'accept');
    await ok(call('PATCH', `/delivery/orders/${orderId}/reached-pickup`, { as: riderAs }), 'reached pickup');
    await ok(call('PATCH', `/delivery/orders/${orderId}/confirm-pickup`, { as: riderAs, body: {} }), 'picked up');
    await ok(call('PATCH', `/delivery/orders/${orderId}/reached-drop`, { as: riderAs }), 'reached drop');
    const otp = await ok(call('GET', `/orders/${orderId}/drop-otp`, { as: who.as }), 'otp');
    await ok(call('POST', `/delivery/orders/${orderId}/verify-drop-otp`, { as: riderAs, body: { otp: String(otp?.otp || otp?.handoverOtp || otp?.dropOtp) } }), 'verify otp');
    await ok(call('PATCH', `/delivery/orders/${orderId}/complete`, { as: riderAs, body: {} }), 'complete');
}

const o1 = await orderViaLink(buyers[0], products[2], 2); // ₹4800
await deliver(o1, buyers[0]);
const o2 = await orderViaLink(buyers[1], products[0], 1); // ₹1500
await deliver(o2, buyers[1]);
const o3 = await orderViaLink(buyers[2], products[1], 1); // cancelled
await ok(call('PATCH', `/orders/${o3}/cancel`, { as: buyers[2].as, body: { reason: 'Ordered by mistake (demo)' } }), 'cancel').catch((e) => log('cancel:', e.message));
await orderViaLink(resellerUser, products[1], 1); // own order: no commission
log('orders placed through the link: 4');

// Demo only: move the first delivery back past the return window so its commission confirms now.
await db.collection('orders').updateOne({ _id: oid(o1) }, [{
    $set: {
        statusHistory: { $map: { input: '$statusHistory', as: 'h', in: { $cond: [{ $eq: ['$$h.to', 'delivered'] }, { $mergeObjects: ['$$h', { at: new Date(Date.now() - 30 * DAY) }] }, '$$h'] } } },
        'dispatch.deliveredAt': new Date(Date.now() - 30 * DAY),
    },
}]);
const { settleCommissions } = await import('../src/core/reseller/reseller.service.js');
log('commission update:', JSON.stringify(await settleCommissions({})));

const me = await ok(call('GET', '/reseller/me', { as: resellerUser.as }), 'balance');
log('reseller balance:', JSON.stringify(me.balance));
if (me.balance.available >= 100) {
    const p = await ok(call('POST', '/reseller/payouts', { as: resellerUser.as, body: { amount: 100 } }), 'payout request');
    const pid = p.payout._id;
    await ok(call('POST', `/admin/resellers/payouts/${pid}/approve`, { as: finance.as }), 'approve payout');
    await ok(call('POST', `/admin/resellers/payouts/${pid}/paid`, { as: finance.as, body: { reference: 'DEMO-UTR-0001' } }), 'mark paid');
    log('payout ₹100 approved and paid by the finance executive');
}

const logs = await db.collection('audit_logs').countDocuments();
log(`done. Activity log entries now: ${logs}`);
await mongoose.disconnect();
process.exit(0);
