import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Lock, Save } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";
import StaffScopeFields, { emptyScope } from "@store/components/admin/StaffScopeFields";

const ACTION_LABELS = {
  view: "View",
  create: "Create",
  edit: "Edit",
  verify: "Verify",
  approve: "Approve",
  delete: "Delete",
  export: "Export",
};

const errorMessage = (e, fallback) => e?.response?.data?.message || e?.message || fallback;
const list = (obj, key) => (Array.isArray(obj?.[key]) ? obj[key] : []);

/**
 * One person's access: their role, plus per-person overrides on top of it.
 * Each cell is either from the role, added just for this person (+), or removed
 * just for this person (−). The server refuses anything the editor does not hold.
 */
export default function EmployeeRole() {
  const [searchParams] = useSearchParams();
  const staffId = searchParams.get("id");
  const [roles, setRoles] = useState([]);
  const [catalog, setCatalog] = useState({ actions: [], sections: [] });
  const [me, setMe] = useState({ isOwner: false, effectivePermissions: {} });
  const [person, setPerson] = useState(null);
  const [roleId, setRoleId] = useState("");
  const [extra, setExtra] = useState({});
  const [revoked, setRevoked] = useState({});
  const [scope, setScope] = useState(emptyScope());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    if (!staffId) return;
    setLoading(true);
    try {
      const [rolesRes, personRes] = await Promise.all([adminAPI.getAdminRoles(), adminAPI.getSubAdminById(staffId)]);
      const data = rolesRes?.data?.data || {};
      const p = personRes?.data?.data?.subAdmin || null;
      setRoles(Array.isArray(data.items) ? data.items : []);
      setCatalog(data.catalog || { actions: [], sections: [] });
      setMe(data.me || { isOwner: false, effectivePermissions: {} });
      setPerson(p);
      setRoleId(p?.roleId ? String(p.roleId) : "");
      setExtra(p?.extraPermissions || {});
      setRevoked(p?.revokedPermissions || {});
      setScope({ ...emptyScope(), ...(p?.scope || {}) });
    } catch (e) {
      toast.error(errorMessage(e, "Could not load this staff member"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffId]);

  const role = useMemo(() => roles.find((r) => r._id === roleId) || null, [roles, roleId]);
  const canEdit = Boolean(person?.canManage);
  const sections = (catalog.sections || []).filter((s) => !s.ownerOnly);
  const iHold = (section, action) => me.isOwner || list(me.effectivePermissions, section).includes(action);

  const cellState = (section, action) => {
    const fromRole = list(role?.permissions, section).includes(action);
    if (fromRole && list(revoked, section).includes(action)) return "removed";
    if (fromRole) return "role";
    if (list(extra, section).includes(action)) return "added";
    return "off";
  };

  const flip = (setter, section, action) =>
    setter((prev) => {
      const cur = list(prev, section);
      return { ...prev, [section]: cur.includes(action) ? cur.filter((a) => a !== action) : [...cur, action] };
    });

  const toggle = (section, action) => {
    if (!canEdit) return;
    const state = cellState(section, action);
    if (state === "role" || state === "removed") flip(setRevoked, section, action);
    else if (iHold(section, action)) flip(setExtra, section, action);
    else toast.error("You can only grant permissions you hold yourself");
  };

  const save = async () => {
    setSaving(true);
    try {
      // Drop extras the role already gives, and removals the role doesn't give.
      const cleanExtra = Object.fromEntries(
        Object.entries(extra).map(([s, acts]) => [s, acts.filter((a) => !list(role?.permissions, s).includes(a))]),
      );
      const cleanRevoked = Object.fromEntries(
        Object.entries(revoked).map(([s, acts]) => [s, acts.filter((a) => list(role?.permissions, s).includes(a))]),
      );
      const roleChanged = roleId && String(person?.roleId || "") !== roleId;
      await adminAPI.updateSubAdmin(staffId, {
        ...(roleChanged ? { roleId } : {}),
        extraPermissions: cleanExtra,
        revokedPermissions: cleanRevoked,
        scope,
      });
      toast.success(roleChanged ? "Saved. They will need to sign in again." : "Access saved");
      await load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not save"));
    } finally {
      setSaving(false);
    }
  };

  if (!staffId) {
    return <div className="p-6 text-sm text-red-600">Missing staff id in URL. Open this page from the staff list.</div>;
  }

  const badge = {
    role: "bg-indigo-600 border-indigo-600",
    added: "bg-emerald-500 border-emerald-500",
    removed: "bg-white border-red-400",
    off: "bg-white border-slate-300",
  };

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Role & access</h1>
          <p className="text-sm text-slate-600 mt-1">
            {person ? `${person.name || "Unnamed"} (${person.email})` : "Loading..."}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block min-w-[280px]">
            <span className="text-xs font-semibold text-slate-600">Role</span>
            <select
              className="mt-1 border rounded-lg px-3 py-2 w-full bg-white disabled:bg-slate-50"
              value={roleId}
              disabled={!canEdit}
              onChange={(e) => setRoleId(e.target.value)}
            >
              {!roleId && <option value="">No role (legacy permissions)</option>}
              {roles
                .filter((r) => r.assignable || r._id === roleId)
                .map((r) => (
                  <option key={r._id} value={r._id}>{r.name} (level {r.level})</option>
                ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-4 text-xs text-slate-600 pb-2">
            <Legend cls={badge.role} label="From role" />
            <Legend cls={badge.added} label="Added for this person" />
            <Legend cls={badge.removed} label="Removed for this person" />
          </div>
        </div>
        {!canEdit && !loading && (
          <p className="text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
            Read-only: you can only change staff below your own level.
          </p>
        )}
      </div>

      {!loading && person && !person.isOwner && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <StaffScopeFields value={scope} mine={me.scope || null} disabled={!canEdit} onChange={setScope} />
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-5 overflow-x-auto">
        {loading ? (
          <p className="text-sm text-slate-500">Loading permissions...</p>
        ) : (
          <table className="w-full min-w-[860px] text-sm">
            <thead>
              <tr className="border-b border-slate-200">
                <th className="text-left p-3 font-semibold">Section</th>
                {catalog.actions.map((a) => (
                  <th key={a} className="p-3 font-semibold text-center">{ACTION_LABELS[a] || a}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sections.map((section) => (
                <tr key={section.key} className="border-b border-slate-100">
                  <td className="p-3 text-slate-800">{section.label}</td>
                  {catalog.actions.map((a) => {
                    const state = cellState(section.key, a);
                    return (
                      <td key={a} className="p-3 text-center">
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() => toggle(section.key, a)}
                          title={state}
                          className={`w-5 h-5 rounded border-2 inline-flex items-center justify-center ${badge[state]} disabled:opacity-60`}
                        >
                          {state === "removed" && <span className="block w-2.5 h-0.5 bg-red-500" />}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
              {(catalog.sections || [])
                .filter((s) => s.ownerOnly)
                .map((section) => (
                  <tr key={section.key} className="border-b border-slate-100 bg-amber-50/40">
                    <td className="p-3 text-slate-700" colSpan={catalog.actions.length + 1}>
                      <span className="inline-flex items-center gap-2">
                        <Lock className="w-3.5 h-3.5 text-amber-600" /> {section.label}: owner only, cannot be granted
                      </span>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </div>

      {canEdit && (
        <button
          disabled={saving}
          onClick={save}
          className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm"
        >
          <Save className="w-4 h-4" /> {saving ? "Saving..." : "Save access"}
        </button>
      )}
    </div>
  );
}

function Legend({ cls, label }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`w-3.5 h-3.5 rounded border-2 ${cls}`} /> {label}
    </span>
  );
}
