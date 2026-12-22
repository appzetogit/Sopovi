import { useExportFilter } from "@store/components/admin/export/pageRequests"
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { KeyRound, LogOut, Plus, Search, Shield, Smartphone, Trash2, ToggleLeft, ToggleRight } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";
import { useAdminBase } from "@store/components/admin/useAdminPanel";
import StaffPasswordDialog, { LoginDetails, PasswordInput, passwordProblem } from "@store/components/admin/StaffPasswordDialog";
import StaffScopeFields, { emptyScope, scopeSummary } from "@store/components/admin/StaffScopeFields";

const SUBADMIN_EMAIL_REGEX = /^(?!.*\.\.)([A-Za-z0-9]+[._%+-]?)*[A-Za-z0-9]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}$/;
const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;
const NAME_REGEX = /^[A-Za-z]+(?:\s+[A-Za-z]+)*$/;

const hasSuspiciousEmailTld = (emailValue) => {
  const email = String(emailValue || "").trim().toLowerCase();
  const domain = email.split("@")[1] || "";
  const tld = domain.split(".").pop() || "";
  if (!tld) return true;
  if (/^com+$/i.test(tld) && tld !== "com") return true;
  if (/(.)\1{2,}/.test(tld)) return true;
  return false;
};

const hasScope = (s) => Boolean(s && (s.zoneIds?.length || s.pincodes?.length || s.categoryIds?.length));

export default function EmployeeList() {
  const adminBase = useAdminBase();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState({ name: "", email: "", phone: "", password: "", roleId: "", reportsTo: "", scope: emptyScope() });
  const [roles, setRoles] = useState([]);
  const [me, setMe] = useState({ isOwner: false, canCreateStaff: false });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [passwordFor, setPasswordFor] = useState(null); // staff whose password is being changed
  const [login, setLogin] = useState(null); // login to hand over, shown once

  const validateForm = (payload) => {
    const nextErrors = {};
    const name = String(payload?.name || "").trim();
    const email = String(payload?.email || "").trim().toLowerCase();
    const phone = String(payload?.phone || "").trim();
    const password = String(payload?.password || "");

    if (!name) {
      nextErrors.name = "Name is required.";
    } else if (name.length < 2) {
      nextErrors.name = "Name must be at least 2 characters.";
    } else if (!NAME_REGEX.test(name)) {
      nextErrors.name = "Name can contain only letters and spaces.";
    }

    if (!email) {
      nextErrors.email = "Email is required.";
    } else if (!SUBADMIN_EMAIL_REGEX.test(email) || hasSuspiciousEmailTld(email)) {
      nextErrors.email = "Enter a valid email address.";
    }

    if (!phone) {
      nextErrors.phone = "Phone is required.";
    } else if (!INDIAN_MOBILE_REGEX.test(phone)) {
      nextErrors.phone = "Enter a valid 10-digit Indian mobile number.";
    }

    if (!payload?.roleId) {
      nextErrors.roleId = "Choose a role.";
    }

    const weak = passwordProblem(password);
    if (weak) nextErrors.password = weak;

    return nextErrors;
  };

  const load = async () => {
    setLoading(true);
    try {
      const [res, rolesRes] = await Promise.all([
        adminAPI.getSubAdmins({ search }),
        adminAPI.getAdminRoles().catch(() => null),
      ]);
      setItems(Array.isArray(res?.data?.data?.items) ? res.data.data.items : []);
      const roleData = rolesRes?.data?.data || {};
      setRoles(Array.isArray(roleData.items) ? roleData.items : []);
      setMe(roleData.me || { isOwner: false, canCreateStaff: false });
    } catch (_e) {
      setItems([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    if (!search.trim()) return items;
    const q = search.toLowerCase();
    return items.filter((it) => [it.name, it.email, it.phone].some((v) => String(v || "").toLowerCase().includes(q)));
  }, [items, search]);
  useExportFilter(items, filtered)

  const handleCreate = async (e) => {
    e.preventDefault();
    const normalizedForm = {
      name: String(form.name || "").trim(),
      email: String(form.email || "").trim().toLowerCase(),
      phone: String(form.phone || "").trim(),
      password: String(form.password || ""),
      roleId: form.roleId,
      ...(form.reportsTo ? { reportsTo: form.reportsTo } : {}),
      ...(hasScope(form.scope) ? { scope: form.scope } : {}),
    };
    const validationErrors = validateForm(normalizedForm);
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) return;

    setSaving(true);
    try {
      await adminAPI.createSubAdmin(normalizedForm);
      toast.success("Staff ID created");
      setLogin({ name: normalizedForm.name, email: normalizedForm.email, password: normalizedForm.password });
      setForm({ name: "", email: "", phone: "", password: "", roleId: "", reportsTo: "", scope: emptyScope() });
      setErrors({});
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not create staff ID");
    } finally {
      setSaving(false);
    }
  };

  const forceLogout = async (item) => {
    if (!window.confirm(`Sign ${item.name || item.email} out on every device?`)) return;
    try {
      await adminAPI.forceLogoutStaff(item._id);
      toast.success("Signed out everywhere");
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not sign them out");
    }
  };

  const resetTwoFactor = async (item) => {
    if (!window.confirm(`Reset two-step sign-in for ${item.name || item.email}? Use this if they lost their phone.`)) return;
    try {
      await adminAPI.resetStaffTwoFactor(item._id);
      toast.success("2FA reset. They set it up again at their next sign-in.");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not reset 2FA");
    }
  };

  const toggleStatus = async (item) => {
    try {
      await adminAPI.updateSubAdminStatus(item._id, !item.isActive);
      toast.success(item.isActive ? "Deactivated and signed out" : "Activated");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not change status");
    }
  };

  const remove = async (item) => {
    if (!window.confirm(`Delete ${item.name || item.email}? They will be signed out everywhere.`)) return;
    try {
      await adminAPI.deleteSubAdmin(item._id);
      toast.success("Staff ID deleted");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not delete");
    }
  };

  const assignableRoles = roles.filter((r) => r.assignable);
  const canCreate = me.isOwner || (me.canCreateStaff && assignableRoles.length > 0);

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h1 className="text-2xl font-bold text-slate-900">Staff & Sub-Admin IDs</h1>
        <p className="text-sm text-slate-600 mt-1">
          Every staff ID gets a role. You can create and manage only people below your own level, and only with
          roles whose permissions you hold yourself. Roles are set up on the Roles & Permissions page.
        </p>
      </div>

      {canCreate && <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <input
            className={`border rounded-lg px-3 py-2 w-full ${errors.name ? "border-red-400" : ""}`}
            placeholder="Name"
            value={form.name}
            onChange={(e) => {
              const cleaned = e.target.value.replace(/[^A-Za-z\s]/g, "").replace(/\s{2,}/g, " ");
              setForm((p) => ({ ...p, name: cleaned }));
              if (errors.name) setErrors((prev) => ({ ...prev, name: "" }));
            }}
          />
          {errors.name ? <p className="mt-1 text-xs text-red-600">{errors.name}</p> : null}
        </div>
        <div>
          <input
            className={`border rounded-lg px-3 py-2 w-full ${errors.email ? "border-red-400" : ""}`}
            placeholder="Email"
            value={form.email}
            onChange={(e) => {
              setForm((p) => ({ ...p, email: e.target.value }));
              if (errors.email) setErrors((prev) => ({ ...prev, email: "" }));
            }}
          />
          {errors.email ? <p className="mt-1 text-xs text-red-600">{errors.email}</p> : null}
        </div>
        <div>
          <input
            className={`border rounded-lg px-3 py-2 w-full ${errors.phone ? "border-red-400" : ""}`}
            placeholder="Phone"
            value={form.phone}
            onChange={(e) => {
              const onlyDigits = e.target.value.replace(/\D/g, "").slice(0, 10);
              setForm((p) => ({ ...p, phone: onlyDigits }));
              if (errors.phone) setErrors((prev) => ({ ...prev, phone: "" }));
            }}
          />
          {errors.phone ? <p className="mt-1 text-xs text-red-600">{errors.phone}</p> : null}
        </div>
        <div>
          <PasswordInput
            value={form.password}
            error={errors.password}
            onChange={(password) => {
              setForm((p) => ({ ...p, password }));
              if (errors.password) setErrors((prev) => ({ ...prev, password: "" }));
            }}
          />
        </div>
        <div>
          <select
            className={`border rounded-lg px-3 py-2 w-full bg-white ${errors.roleId ? "border-red-400" : ""}`}
            value={form.roleId}
            onChange={(e) => {
              setForm((p) => ({ ...p, roleId: e.target.value }));
              if (errors.roleId) setErrors((prev) => ({ ...prev, roleId: "" }));
            }}
          >
            <option value="">Role…</option>
            {assignableRoles.map((r) => (
              <option key={r._id} value={r._id}>{r.name} (level {r.level})</option>
            ))}
          </select>
          {errors.roleId ? <p className="mt-1 text-xs text-red-600">{errors.roleId}</p> : null}
        </div>
        <div>
          <select
            className="border rounded-lg px-3 py-2 w-full bg-white"
            value={form.reportsTo}
            onChange={(e) => setForm((p) => ({ ...p, reportsTo: e.target.value }))}
          >
            <option value="">{me.isOwner ? "Reports to: nobody (owner's direct staff)" : "Reports to: me"}</option>
            {items.filter((it) => it.isActive).map((it) => (
              <option key={it._id} value={it._id}>Reports to: {it.name || it.email}{it.role ? ` (${it.role.name})` : ""}</option>
            ))}
          </select>
        </div>
        <div className="md:col-span-2">
          <StaffScopeFields value={form.scope} mine={me.scope || null} onChange={(scope) => setForm((p) => ({ ...p, scope }))} />
        </div>
        <div className="md:col-span-2">
          <button disabled={saving} className="inline-flex items-center gap-2 px-4 py-2 bg-black text-white rounded-lg">
            <Plus className="w-4 h-4" /> Create Staff ID
          </button>
        </div>
      </form>}

      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="relative w-full max-w-sm">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="border rounded-lg pl-9 pr-3 py-2 w-full" placeholder="Search staff" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button className="px-3 py-2 border rounded-lg text-sm" onClick={load}>Refresh</button>
        </div>

        {loading ? <div className="text-sm text-slate-500">Loading...</div> : (
          <div className="space-y-3">
            {filtered.map((item) => (
              <div key={item._id} className="border border-slate-200 rounded-lg p-3 flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-slate-900">{item.name || "Unnamed"}</p>
                  <p className="text-sm text-slate-600">{item.email} {item.phone ? `• ${item.phone}` : ""}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded bg-indigo-50 text-indigo-700 px-2 py-0.5 font-medium">
                      {item.isOwner ? "Owner" : item.role?.name || "No role (legacy)"}
                    </span>
                    <span className="text-slate-500">Level {item.level}</span>
                    {!item.isOwner && <span className="rounded bg-slate-50 border border-slate-200 text-slate-600 px-2 py-0.5">{scopeSummary(item.scope)}</span>}
                    {item.security?.twoFactorEnabled && <span className="rounded bg-emerald-50 text-emerald-700 px-2 py-0.5">2FA on</span>}
                    {!item.isActive && <span className="rounded bg-slate-100 text-slate-600 px-2 py-0.5">Inactive</span>}
                  </div>
                </div>
                {item.canManage && <div className="flex flex-wrap items-center justify-end gap-2">
                  <Link to={`${adminBase}/employee-role?id=${item._id}`} className="inline-flex items-center gap-1 px-3 py-2 border rounded-lg text-sm">
                    <Shield className="w-4 h-4" /> Role & access
                  </Link>
                  <button onClick={() => forceLogout(item)} title="Sign this person out on every device" className="px-3 py-2 border rounded-lg text-sm inline-flex items-center gap-1">
                    <LogOut className="w-4 h-4" /> Sign out
                  </button>
                  {me.isOwner && !item.isOwner && (
                    <button onClick={() => setPasswordFor(item)} title="Set a new password and see it" className="px-3 py-2 border rounded-lg text-sm inline-flex items-center gap-1">
                      <KeyRound className="w-4 h-4" /> Password
                    </button>
                  )}
                  {me.isOwner && item.security?.twoFactorEnabled && (
                    <button onClick={() => resetTwoFactor(item)} title="They set up two-step sign-in again at their next sign-in" className="px-3 py-2 border rounded-lg text-sm inline-flex items-center gap-1">
                      <Smartphone className="w-4 h-4" /> Reset 2FA
                    </button>
                  )}
                  <button onClick={() => toggleStatus(item)} className="px-3 py-2 border rounded-lg text-sm inline-flex items-center gap-1">
                    {item.isActive ? <ToggleRight className="w-4 h-4 text-green-600" /> : <ToggleLeft className="w-4 h-4 text-slate-500" />}
                    {item.isActive ? "Disable" : "Enable"}
                  </button>
                  <button onClick={() => remove(item)} className="px-3 py-2 border border-red-200 text-red-600 rounded-lg text-sm inline-flex items-center gap-1">
                    <Trash2 className="w-4 h-4" /> Delete
                  </button>
                </div>}
              </div>
            ))}
            {!filtered.length && <div className="text-sm text-slate-500">No staff found below your level.</div>}
          </div>
        )}
      </div>

      <StaffPasswordDialog staff={passwordFor} onClose={() => setPasswordFor(null)} onDone={setLogin} />
      <LoginDetails login={login} onClose={() => setLogin(null)} />
    </div>
  );
}
