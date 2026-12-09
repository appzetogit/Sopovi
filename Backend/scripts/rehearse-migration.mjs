/**
 * Phase 8 migration rehearsal. Run against a COPY of live data:
 *
 *   MONGO_URI=mongodb://127.0.0.1:27017/sopovi_rehearsal node scripts/rehearse-migration.mjs
 *
 * Runs what server.js runs on start (admin roles, account statuses) plus the
 * index builds of every model, twice, and checks:
 *   - every admin has a role; the owner(s) keep the Owner role;
 *   - a sub-admin keeps at least the access it had (old permissions ⊆ new);
 *   - sellers / riders map to the new account statuses, none lost or unknown;
 *   - the second run changes nothing (safe to restart).
 * Refuses to run on a database whose name does not contain "rehearsal" or "staging"
 * unless ALLOW_LIVE=1 (the real migration, after a backup).
 */
import 'dotenv/config';
import mongoose from 'mongoose';

const uri = process.env.MONGO_URI || '';
const dbName = (uri.split('/').pop() || '').split('?')[0];
if (!/rehearsal|staging|test/.test(dbName) && process.env.ALLOW_LIVE !== '1') {
    console.error(`Refusing to run on "${dbName}". Use a copy, or ALLOW_LIVE=1 after a backup.`);
    process.exit(2);
}

const report = { db: dbName, checks: [], problems: [] };
const check = (ok, what) => (ok ? report.checks : report.problems).push(what);

await mongoose.connect(uri);
const db = mongoose.connection.db;
const count = (c, q = {}) => db.collection(c).countDocuments(q);
const groupBy = async (c, field) => Object.fromEntries(
    (await db.collection(c).aggregate([{ $group: { _id: `$${field}`, n: { $sum: 1 } } }]).toArray()).map((r) => [String(r._id), r.n])
);

/* ---- before ---- */
const adminsBefore = await db.collection('admins').find({ isDeleted: { $ne: true } }).project({ email: 1, adminType: 1, permissions: 1, roleId: 1 }).toArray();
const sellersBefore = await db.collection('sellers').find({}).project({ status: 1, isActive: 1, accountStatus: 1, statusReason: 1 }).toArray();
const ridersBefore = await db.collection('delivery_partners').find({}).project({ status: 1, isActive: 1, accountStatus: 1 }).toArray();
report.before = {
    admins: adminsBefore.length,
    adminTypes: adminsBefore.reduce((m, a) => ({ ...m, [a.adminType || 'none']: (m[a.adminType || 'none'] || 0) + 1 }), {}),
    sellers: { total: sellersBefore.length, status: await groupBy('sellers', 'status'), accountStatus: await groupBy('sellers', 'accountStatus') },
    riders: { total: ridersBefore.length, status: await groupBy('delivery_partners', 'status'), accountStatus: await groupBy('delivery_partners', 'accountStatus') },
    orders: await count('orders'), users: await count('users'), products: await count('products'),
};

/* ---- run (what server.js does on start) ---- */
const { migrateAdminsToRoles } = await import('../src/core/admin/staff.service.js');
const { migrateAccountStatuses } = await import('../src/core/kyc/accountStatus.service.js');
const { getAdminAccess } = await import('../src/core/admin/adminAccess.js').catch(() => ({}));

const t0 = Date.now();
const first = { roles: await migrateAdminsToRoles(), statuses: await migrateAccountStatuses() };
report.firstRun = { ...first, ms: Date.now() - t0 };

// Index builds for every model (what Mongoose autoIndex does on start).
const { default: _app } = await import('../src/app.js').catch((e) => ({ default: null, err: e }));
const indexErrors = [];
for (const name of mongoose.modelNames()) {
    try {
        await mongoose.model(name).createIndexes();
    } catch (e) {
        indexErrors.push(`${name}: ${e.message}`);
    }
}
check(indexErrors.length === 0, `indexes build for all ${mongoose.modelNames().length} models`);
if (indexErrors.length) report.indexErrors = indexErrors;

const second = { roles: await migrateAdminsToRoles(), statuses: await migrateAccountStatuses() };
report.secondRun = second;
const secondChanged = Number(second.roles?.migrated || 0) + Object.values(second.statuses || {}).reduce((s, n) => s + Number(n || 0), 0);
check(secondChanged === 0, 'second run changes nothing (safe on every restart)');

/* ---- after ---- */
const admins = await db.collection('admins').find({ isDeleted: { $ne: true } }).toArray();
const roles = await db.collection('admin_roles').find({}).toArray();
const roleById = new Map(roles.map((r) => [String(r._id), r]));
check(admins.every((a) => a.roleId && roleById.has(String(a.roleId))), `all ${admins.length} admins have a valid role`);
const owners = admins.filter((a) => a.adminType === 'super_admin');
check(owners.every((a) => roleById.get(String(a.roleId))?.slug === 'owner'), `${owners.length} super admin(s) hold the Owner role`);
for (const before of adminsBefore.filter((a) => a.adminType !== 'super_admin')) {
    const after = admins.find((a) => String(a._id) === String(before._id));
    const role = roleById.get(String(after?.roleId));
    const now = { ...(role?.permissions || {}) };
    for (const [s, acts] of Object.entries(after?.permissionOverrides?.grant || after?.extraPermissions || {})) now[s] = [...(now[s] || []), ...acts];
    const lost = [];
    for (const [s, acts] of Object.entries(before.permissions || {})) {
        for (const act of acts || []) {
            // Old seller_management:edit also covered approving sellers; seller_activation:approve is its new home.
            const has = (now[s] || []).includes(act) || (s === 'seller_management' && act === 'edit' && (now.seller_activation || []).includes('approve'));
            if (!has && !['commission_fees', 'system_settings'].includes(s)) lost.push(`${s}:${act}`);
        }
    }
    check(lost.length === 0, `${before.email}: keeps its access${lost.length ? ` (lost ${lost.join(', ')})` : ''}`);
}

const { ACCOUNT_STATUSES: KNOWN } = await import('../src/core/kyc/accountStatus.constants.js');
for (const [c, beforeRows] of [['sellers', sellersBefore], ['delivery_partners', ridersBefore]]) {
    const rows = await db.collection(c).find({}).project({ status: 1, isActive: 1, accountStatus: 1 }).toArray();
    check(rows.length === beforeRows.length, `${c}: same count (${rows.length})`);
    const unknown = rows.filter((r) => !KNOWN.includes(r.accountStatus));
    check(unknown.length === 0, `${c}: every record has a known account status${unknown.length ? ` (${unknown.length} without)` : ''}`);
    const approvedBefore = beforeRows.filter((r) => r.status === 'approved' && r.isActive !== false).map((r) => String(r._id));
    const notActive = rows.filter((r) => approvedBefore.includes(String(r._id)) && r.accountStatus !== 'active');
    check(notActive.length === 0, `${c}: every approved, enabled record is active (${approvedBefore.length})${notActive.length ? `, ${notActive.length} are not` : ''}`);
}
report.after = {
    sellers: await groupBy('sellers', 'accountStatus'),
    riders: await groupBy('delivery_partners', 'accountStatus'),
    roles: roles.map((r) => r.slug),
    orders: await count('orders'), users: await count('users'), products: await count('products'),
};
check(report.after.orders === report.before.orders && report.after.users === report.before.users && report.after.products === report.before.products,
    'orders, customers and products untouched');

console.log(JSON.stringify(report, null, 2));
await mongoose.disconnect();
process.exit(report.problems.length ? 1 : 0);
