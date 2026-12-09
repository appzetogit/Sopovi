import { listAuditLogs, auditLogFacets, exportAuditLogs } from '../../../../core/audit/auditQuery.service.js';
import { hydrateAdmin } from '../../../../core/roles/adminPermission.middleware.js';

// Read-only: there is deliberately no route that edits or deletes a log entry.

export async function listAuditLogsController(req, res, next) {
    try {
        const viewer = await hydrateAdmin(req);
        const data = await listAuditLogs(viewer, req.query || {});
        res.status(200).json({ success: true, message: 'Activity log fetched', data });
    } catch (error) {
        next(error);
    }
}

export async function auditLogFacetsController(req, res, next) {
    try {
        const viewer = await hydrateAdmin(req);
        const data = await auditLogFacets(viewer);
        res.status(200).json({ success: true, message: 'Activity log filters fetched', data });
    } catch (error) {
        next(error);
    }
}

export async function exportAuditLogsController(req, res, next) {
    try {
        const viewer = await hydrateAdmin(req);
        const { buffer, count, truncated } = await exportAuditLogs(viewer, req.query || {});
        const stamp = new Date().toISOString().slice(0, 10);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="activity-log-${stamp}.xlsx"`);
        res.setHeader('X-Row-Count', String(count));
        if (truncated) res.setHeader('X-Truncated', 'true');
        res.status(200).send(Buffer.from(buffer));
    } catch (error) {
        next(error);
    }
}
