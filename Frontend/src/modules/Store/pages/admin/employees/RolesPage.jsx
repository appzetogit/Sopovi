import { useEffect, useMemo, useState } from "react";
import { Copy, Lock, Plus, Save, ShieldCheck, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";

const LOG_SCOPE_LABELS = {
  all: "All logs",
  team: "Team logs (people who report to them)",
  own: "Own actions only",
  module: "Their modules only",
};

const ACTION_LABELS = {
  view: "View",
  create: "Create",
  edit: "Edit",
  verify: "Verify",
  approve: "Approve",
  delete: "Delete",
  export: "Export",
};

const emptyDraft = () => ({
  _id: null,
  name: "",
  description: "",
  level: 40,
  logScope: "own",
  canCreateStaff: false,
  permissions: {},
  isSystem: false,
  isOwner: false,
});

const errorMessage = (e, fallback) => e?.response?.data?.message || e?.message || fallback;

export default function RolesPage() {
  const [roles, setRoles] = useState([]);
  const [catalog, setCatalog] = useState({ actions: [], sections: [], logScopes: [] });
  const [me, setMe] = useState({ isOwner: false });
  const [selectedId, setSelectedId] = useState(null);
  const [draft, setDraft] = useState(emptyDraft());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async (keepId) => {
    setLoading(true);
    try {
      const res = await adminAPI.getAdminRoles();
      const data = res?.data?.data || {};
      const items = Array.isArray(data.items) ? data.items : [];
      setRoles(items);
      setCatalog(data.catalog || { actions: [], sections: [], logScopes: [] });
      setMe(data.me || { isOwner: false });
      const pick = items.find((r) => r._id === (keepId ?? selectedId)) || items[0];
      if (pick) {
        setSelectedId(pick._id);
        setDraft({ ...emptyDraft(), ...pick });
      }
    } catch (e) {
      toast.error(errorMessage(e, "Could not load roles"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const editable = me.isOwner && !draft.isOwner;
  const grouped = useMemo(() => {
    const groups = new Map();
    for (const section of catalog.sections || []) {
      const key = section.group || "Other";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(section);
    }
    return [...groups.entries()];
  }, [catalog.sections]);

  const selectRole = (role) => {
    setSelectedId(role._id);
    setDraft({ ...emptyDraft(), ...role });
  };

  const startNew = () => {
    setSelectedId(null);
    setDraft(emptyDraft());
  };

  const has = (section, action) => (draft.permissions?.[section] || []).includes(action);

  const toggle = (section, action) => {
    if (!editable) return;
    setDraft((prev) => {
      const current = prev.permissions?.[section] || [];
      let next = current.includes(action) ? current.filter((a) => a !== action) : [...current, action];
      // Any other action needs view, and removing view removes the rest.
      if (action !== "view" && next.includes(action) && !next.includes("view")) next = ["view", ...next];
      if (action === "view" && !next.includes("view")) next = [];
      return { ...prev, permissions: { ...prev.permissions, [section]: next } };
    });
  };

  const toggleRow = (section, on) => {
    if (!editable) return;
    setDraft((prev) => ({
      ...prev,
      permissions: { ...prev.permissions, [section]: on ? [...catalog.actions] : [] },
    }));
  };

  const payload = () => ({
    name: draft.name,
    description: draft.description,
    level: Number(draft.level),
    logScope: draft.logScope,
    canCreateStaff: Boolean(draft.canCreateStaff),
    permissions: Object.fromEntries(
      Object.entries(draft.permissions || {}).filter(([key]) =>
        (catalog.sections || []).some((s) => s.key === key && !s.ownerOnly),
      ),
    ),
  });

  const save = async () => {
    if (!draft.name.trim()) {
      toast.error("Give the role a name");
      return;
    }
    setSaving(true);
    try {
      if (draft._id) {
        await adminAPI.updateAdminRole(draft._id, payload());
        toast.success("Role saved");
        await load(draft._id);
      } else {
        const res = await adminAPI.createAdminRole(payload());
        const created = res?.data?.data?.role;
        toast.success("Role created");
        await load(created?._id);
      }
    } catch (e) {
      toast.error(errorMessage(e, "Could not save role"));
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    if (!draft._id) return;
    const name = window.prompt("Name for the copy", `${draft.name} (copy)`);
    if (!name) return;
    try {
      const res = await adminAPI.copyAdminRole(draft._id, { name });
      toast.success("Role copied");
      await load(res?.data?.data?.role?._id);
    } catch (e) {
      toast.error(errorMessage(e, "Could not copy role"));
    }
  };

  const remove = async () => {
    if (!draft._id) return;
    if (!window.confirm(`Delete the role "${draft.name}"?`)) return;
    try {
      await adminAPI.deleteAdminRole(draft._id);
      toast.success("Role deleted");
      setSelectedId(null);
      await load(null);
    } catch (e) {
      toast.error(errorMessage(e, "Could not delete role"));
    }
  };

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-indigo-600" /> Roles & Permissions
          </h1>
          <p className="text-sm text-slate-600 mt-1 max-w-3xl">
            Each role is a permission set with a level. Staff can only create or manage people below their own level,
            and only with permissions they hold themselves. Commission, fees, payment, refund policy and global
            settings stay with the owner.
          </p>
        </div>
        {me.isOwner && (
          <button onClick={startNew} className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 text-white rounded-lg text-sm">
            <Plus className="w-4 h-4" /> New role
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[300px_1fr] gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-3 h-fit">
          {loading && !roles.length ? (
            <p className="text-sm text-slate-500 p-2">Loading roles...</p>
          ) : (
            <ul className="space-y-1">
              {roles.map((role) => (
                <li key={role._id}>
                  <button
                    onClick={() => selectRole(role)}
                    className={`w-full text-left rounded-lg px-3 py-2.5 border transition ${
                      role._id === selectedId ? "border-indigo-300 bg-indigo-50" : "border-transparent hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900 text-sm">{role.name}</span>
                      <span className="text-[11px] font-semibold text-slate-500 bg-slate-100 rounded px-1.5 py-0.5">L{role.level}</span>
                    </div>
                    <div className="flex items-center gap-3 mt-1 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1"><Users className="w-3 h-3" /> {role.staffCount || 0}</span>
                      {role.isSystem && <span>Built-in</span>}
                      {role.isOwner && <span className="inline-flex items-center gap-1"><Lock className="w-3 h-3" /> Locked</span>}
                    </div>
                  </button>
                </li>
              ))}
              {!roles.length && <li className="text-sm text-slate-500 p-2">No roles visible to you.</li>}
            </ul>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 min-w-0">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-xs font-semibold text-slate-600">Role name</span>
              <input
                className="mt-1 border rounded-lg px-3 py-2 w-full disabled:bg-slate-50"
                value={draft.name}
                disabled={!editable && !!draft._id}
                onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
              />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-600">Level (1–99, higher = more senior)</span>
              <input
                type="number"
                min={1}
                max={99}
                className="mt-1 border rounded-lg px-3 py-2 w-full disabled:bg-slate-50"
                value={draft.level}
                disabled={!editable && !!draft._id}
                onChange={(e) => setDraft((p) => ({ ...p, level: e.target.value }))}
              />
            </label>
            <label className="block md:col-span-2">
              <span className="text-xs font-semibold text-slate-600">Description</span>
              <input
                className="mt-1 border rounded-lg px-3 py-2 w-full disabled:bg-slate-50"
                value={draft.description}
                disabled={!editable && !!draft._id}
                onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))}
              />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-600">Activity logs this role can see</span>
              <select
                className="mt-1 border rounded-lg px-3 py-2 w-full disabled:bg-slate-50"
                value={draft.logScope}
                disabled={!editable && !!draft._id}
                onChange={(e) => setDraft((p) => ({ ...p, logScope: e.target.value }))}
              >
                {(catalog.logScopes || Object.keys(LOG_SCOPE_LABELS)).map((s) => (
                  <option key={s} value={s}>{LOG_SCOPE_LABELS[s] || s}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-3 mt-6">
              <input
                type="checkbox"
                checked={Boolean(draft.canCreateStaff)}
                disabled={!editable && !!draft._id}
                onChange={(e) => setDraft((p) => ({ ...p, canCreateStaff: e.target.checked }))}
              />
              <span className="text-sm text-slate-700">Can create staff IDs (only at a lower level)</span>
            </label>
          </div>

          {draft.isOwner && (
            <p className="text-sm text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2">
              The Owner role holds every permission, including owner-only settings. It cannot be changed.
            </p>
          )}
          {!me.isOwner && (
            <p className="text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
              Read-only: only the owner can create or change roles.
            </p>
          )}

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-slate-50">
                <tr>
                  <th className="text-left p-3 font-semibold text-slate-700">Section</th>
                  <th className="p-3 font-semibold text-slate-700 text-center">All</th>
                  {catalog.actions.map((a) => (
                    <th key={a} className="p-3 font-semibold text-slate-700 text-center">{ACTION_LABELS[a] || a}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grouped.map(([group, sections]) => (
                  <FragmentRows
                    key={group}
                    group={group}
                    sections={sections}
                    actions={catalog.actions}
                    draft={draft}
                    editable={editable || !draft._id}
                    has={has}
                    toggle={toggle}
                    toggleRow={toggleRow}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {me.isOwner && !draft.isOwner && (
            <div className="flex flex-wrap gap-2">
              <button disabled={saving} onClick={save} className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm">
                <Save className="w-4 h-4" /> {saving ? "Saving..." : draft._id ? "Save role" : "Create role"}
              </button>
              {draft._id && (
                <button onClick={copy} className="inline-flex items-center gap-2 px-4 py-2 border rounded-lg text-sm">
                  <Copy className="w-4 h-4" /> Copy role
                </button>
              )}
              {draft._id && !draft.isSystem && (
                <button onClick={remove} className="inline-flex items-center gap-2 px-4 py-2 border border-red-200 text-red-600 rounded-lg text-sm">
                  <Trash2 className="w-4 h-4" /> Delete
                </button>
              )}
            </div>
          )}
          {me.isOwner && draft.isOwner && draft._id && (
            <button onClick={copy} className="inline-flex items-center gap-2 px-4 py-2 border rounded-lg text-sm">
              <Copy className="w-4 h-4" /> Copy as a new role
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function FragmentRows({ group, sections, actions, draft, editable, has, toggle, toggleRow }) {
  return (
    <>
      <tr className="bg-slate-50/70 border-t border-slate-200">
        <td colSpan={actions.length + 2} className="px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">
          {group}
        </td>
      </tr>
      {sections.map((section) => {
        const locked = section.ownerOnly;
        const rowOn = draft.isOwner || actions.every((a) => has(section.key, a));
        return (
          <tr key={section.key} className="border-t border-slate-100">
            <td className="p-3 text-slate-800">
              <div className="flex items-center gap-2">
                {locked && <Lock className="w-3.5 h-3.5 text-amber-600" />}
                <span>{section.label}</span>
              </div>
              {locked && <div className="text-[11px] text-amber-700 mt-0.5">Owner only, cannot be granted</div>}
            </td>
            <td className="p-3 text-center">
              <input
                type="checkbox"
                checked={locked ? Boolean(draft.isOwner) : rowOn}
                disabled={locked || !editable}
                onChange={(e) => toggleRow(section.key, e.target.checked)}
              />
            </td>
            {actions.map((a) => (
              <td key={a} className="p-3 text-center">
                <input
                  type="checkbox"
                  checked={locked ? Boolean(draft.isOwner) : draft.isOwner || has(section.key, a)}
                  disabled={locked || !editable}
                  onChange={() => toggle(section.key, a)}
                />
              </td>
            ))}
          </tr>
        );
      })}
    </>
  );
}
