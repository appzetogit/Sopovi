import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { AuditLog } from './auditLog.model.js';
import { Admin } from '../admin/admin.model.js';
import { ADMIN_PERMISSION_SECTIONS } from '../../constants/permissions.js';
import { hasPermission } from '../admin/adminAccess.js';

const MAX_PAGE = 100;
const MAX_EXPORT = 20000;
const isId = (v) => v && mongoose.Types.ObjectId.isValid(String(v));
const escapeRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Everyone who reports to `rootId`, directly or further down. */
const teamOf = async (rootId) => {
    const ids = [String(rootId)];
    let frontier = [rootId];
    for (let depth = 0; depth < 10 && frontier.length; depth += 1) {
        const next = await Admin.find({ reportsTo: { $in: frontier } }).select('_id').lean();
        frontier = next.map((a) => a._id).filter((id) => !ids.includes(String(id)));
        ids.push(...frontier.map(String));
    }
    return ids.map((id) => new mongoose.Types.ObjectId(id));
};

/**
 * Which entries a viewer may see, from their role's log scope:
 *   all    – everything (the owner always has this)
 *   team   – their own actions and those of everyone who reports to them
 *   own    – their own actions only
 *   module – their own actions plus anything in sections they can view
 */
export async function scopeFilter(viewer) {
    if (!viewer) return { _id: null };
    const scope = viewer.isOwner ? 'all' : viewer.logScope || 'own';
    const me = new mongoose.Types.ObjectId(String(viewer._id));
    if (scope === 'all') return {};
    if (scope === 'own') return { 'actor.id': me };
    if (scope === 'team') return { 'actor.id': { $in: await teamOf(me) } };
    const sections = ADMIN_PERMISSION_SECTIONS.filter(
        (s) => !['audit_logs', 'dashboard'].includes(s) && hasPermission(viewer, s, 'view')
    );
    return { $or: [{ 'actor.id': me }, { section: { $in: sections } }] };
}

const userFilter = (q = {}) => {
    const f = {};
    if (isId(q.actorId)) f['actor.id'] = new mongoose.Types.ObjectId(String(q.actorId));
    if (q.action) {
        const a = String(q.action);
        f.action = a.endsWith('.') ? { $regex: `^${escapeRx(a)}` } : a;
    }
    if (q.section) f.section = String(q.section);
    if (q.targetType) f['target.type'] = String(q.targetType);
    if (q.targetId) f['target.id'] = String(q.targetId);
    if (q.outcome) f.outcome = String(q.outcome);
    if (isId(q.zoneId)) f.zoneId = new mongoose.Types.ObjectId(String(q.zoneId));
    if (q.source) f.source = String(q.source);
    const from = q.from ? new Date(q.from) : null;
    const to = q.to ? new Date(q.to) : null;
    if ((from && !Number.isNaN(+from)) || (to && !Number.isNaN(+to))) {
        f.createdAt = {};
        if (from && !Number.isNaN(+from)) f.createdAt.$gte = from;
        if (to && !Number.isNaN(+to)) {
            // A bare date means "through the end of that day".
            if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.to))) to.setUTCHours(23, 59, 59, 999);
            f.createdAt.$lte = to;
        }
    }
    const search = String(q.q || '').trim();
    if (search) {
        const rx = { $regex: escapeRx(search), $options: 'i' };
        f.$and = [{ $or: [{ 'target.label': rx }, { 'actor.name': rx }, { 'actor.email': rx }, { reason: rx }, { 'target.id': search }] }];
    }
    return f;
};

const combine = (scope, filters) => {
    const parts = [scope, filters].filter((p) => p && Object.keys(p).length);
    if (!parts.length) return {};
    return parts.length === 1 ? parts[0] : { $and: parts };
};

export async function listAuditLogs(viewer, q = {}) {
    const filter = combine(await scopeFilter(viewer), userFilter(q));
    const limit = Math.min(MAX_PAGE, Math.max(1, parseInt(q.limit, 10) || 25));
    const page = Math.max(1, parseInt(q.page, 10) || 1);
    const [items, total] = await Promise.all([
        AuditLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        AuditLog.countDocuments(filter),
    ]);
    return {
        items,
        pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
        scope: viewer.isOwner ? 'all' : viewer.logScope || 'own',
    };
}

/** Values for the filter dropdowns, limited to what the viewer can see. */
export async function auditLogFacets(viewer) {
    const scope = await scopeFilter(viewer);
    const [actions, sections, actors, targetTypes] = await Promise.all([
        AuditLog.distinct('action', scope),
        AuditLog.distinct('section', scope),
        AuditLog.aggregate([
            { $match: { ...scope, 'actor.id': { $ne: null } } },
            { $group: { _id: '$actor.id', name: { $last: '$actor.name' }, email: { $last: '$actor.email' }, roleName: { $last: '$actor.roleName' } } },
            { $sort: { name: 1 } },
            { $limit: 300 },
        ]),
        AuditLog.distinct('target.type', scope),
    ]);
    return {
        actions: actions.sort(),
        sections: sections.filter(Boolean).sort(),
        targetTypes: targetTypes.filter(Boolean).sort(),
        actors: actors.map((a) => ({ id: a._id, name: a.name, email: a.email, roleName: a.roleName })),
    };
}

const cell = (v, max = 30000) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > max ? `${s.slice(0, max)}…` : s;
};

/** Excel workbook of the filtered entries (same scope rules as the list). */
export async function exportAuditLogs(viewer, q = {}) {
    const filter = combine(await scopeFilter(viewer), userFilter(q));
    const rows = await AuditLog.find(filter).sort({ createdAt: -1 }).limit(MAX_EXPORT).lean();
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Sopovi';
    const ws = wb.addWorksheet('Activity log');
    ws.columns = [
        { header: 'Time (UTC)', key: 'at', width: 22 },
        { header: 'Officer', key: 'actor', width: 26 },
        { header: 'Officer email', key: 'email', width: 28 },
        { header: 'Role', key: 'role', width: 22 },
        { header: 'Action', key: 'action', width: 28 },
        { header: 'Section', key: 'section', width: 20 },
        { header: 'Target type', key: 'targetType', width: 18 },
        { header: 'Target', key: 'target', width: 28 },
        { header: 'Target ID', key: 'targetId', width: 26 },
        { header: 'Fields changed', key: 'changes', width: 30 },
        { header: 'Reason', key: 'reason', width: 30 },
        { header: 'Outcome', key: 'outcome', width: 10 },
        { header: 'Before', key: 'before', width: 40 },
        { header: 'After', key: 'after', width: 40 },
        { header: 'IP', key: 'ip', width: 16 },
        { header: 'Device', key: 'ua', width: 40 },
        { header: 'Request', key: 'request', width: 40 },
    ];
    ws.getRow(1).font = { bold: true };
    for (const r of rows) {
        ws.addRow({
            at: new Date(r.createdAt).toISOString().replace('T', ' ').slice(0, 19),
            actor: r.actor?.name || (r.actor?.type === 'system' ? 'System' : 'Unknown'),
            email: r.actor?.email || '',
            role: r.actor?.roleName || '',
            action: r.action,
            section: r.section,
            targetType: r.target?.type || '',
            target: r.target?.label || '',
            targetId: r.target?.id || '',
            changes: (r.changes || []).join(', '),
            reason: r.reason || r.message || '',
            outcome: r.outcome,
            before: cell(r.before),
            after: cell(r.after),
            ip: r.ip,
            ua: r.userAgent,
            request: [r.method, r.path].filter(Boolean).join(' '),
        });
    }
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    return { buffer: await wb.xlsx.writeBuffer(), count: rows.length, truncated: rows.length >= MAX_EXPORT };
}
