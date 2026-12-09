import * as staff from '../../../../core/admin/staff.service.js';
import { hydrateAdmin } from '../../../../core/roles/adminPermission.middleware.js';

// The actor's access (role, level, effective permissions) drives every rule in
// staff.service.js; the route-level section check has already run.
const handle = (fn, { status = 200, message = 'OK', key } = {}) => async (req, res, next) => {
    try {
        const actor = await hydrateAdmin(req);
        const result = await fn(actor, req);
        res.status(status).json({ success: true, message, data: key ? { [key]: result } : result });
    } catch (error) {
        next(error);
    }
};

export const getPermissionCatalog = handle(() => staff.getPermissionCatalog(), { message: 'Permission catalog fetched' });
export const listStaff = handle((actor, req) => staff.listStaff(actor, req.query || {}), { message: 'Staff fetched' });
export const getStaff = handle((actor, req) => staff.getStaff(actor, req.params.id), { message: 'Staff member fetched', key: 'subAdmin' });
export const createStaff = handle((actor, req) => staff.createStaff(actor, req.body || {}), { status: 201, message: 'Staff ID created', key: 'subAdmin' });
export const updateStaff = handle((actor, req) => staff.updateStaff(actor, req.params.id, req.body || {}), { message: 'Staff member updated', key: 'subAdmin' });
export const updateStaffStatus = handle((actor, req) => staff.setStaffStatus(actor, req.params.id, req.body?.isActive), { message: 'Staff status updated', key: 'subAdmin' });
export const approveStaff = handle((actor, req) => staff.approveStaff(actor, req.params.id, req.body?.reason), { message: 'Staff ID approved and activated', key: 'subAdmin' });
export const returnStaff = handle((actor, req) => staff.returnStaff(actor, req.params.id, req.body?.reason), { message: 'Staff ID sent back to the preparer', key: 'subAdmin' });
export const resubmitStaff = handle((actor, req) => staff.resubmitStaff(actor, req.params.id), { message: 'Staff ID sent for approval again', key: 'subAdmin' });
export const deleteStaff = handle((actor, req) => staff.deleteStaff(actor, req.params.id), { message: 'Staff member deleted', key: 'subAdmin' });

export const listRoles = handle((actor) => staff.listRoles(actor), { message: 'Roles fetched' });
export const getRole = handle((actor, req) => staff.getRole(actor, req.params.id), { message: 'Role fetched', key: 'role' });
export const createRole = handle((actor, req) => staff.createRole(actor, req.body || {}), { status: 201, message: 'Role created', key: 'role' });
export const copyRole = handle((actor, req) => staff.copyRole(actor, req.params.id, req.body || {}), { status: 201, message: 'Role copied', key: 'role' });
export const updateRole = handle((actor, req) => staff.updateRole(actor, req.params.id, req.body || {}), { message: 'Role updated', key: 'role' });
export const deleteRole = handle((actor, req) => staff.deleteRole(actor, req.params.id), { message: 'Role deleted', key: 'role' });
