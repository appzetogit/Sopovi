import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, KeyRound, LogOut, Monitor, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";
import { clearModuleAuth } from "@store/utils/auth";

// My login security: password and signed-in devices. The owner also sees
// lockout alerts.

const errorMessage = (e, fallback) => e?.response?.data?.message || e?.message || fallback;
const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");
const deviceName = (ua = "") => {
  const os = /Android/i.test(ua) ? "Android" : /iPhone|iPad/i.test(ua) ? "iPhone / iPad" : /Windows/i.test(ua) ? "Windows" : /Mac OS/i.test(ua) ? "Mac" : /Linux/i.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${browser} on ${os}`;
};

const card = "bg-white border border-slate-200 rounded-xl p-5 space-y-3";
const input = "border border-slate-300 rounded-lg px-3 py-2 text-sm w-full";
const btn = "inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm disabled:opacity-50";

export default function SecurityPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [alerts, setAlerts] = useState([]);
  // password
  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });

  const load = useCallback(async () => {
    try {
      const res = await adminAPI.getMySecurity();
      const d = res?.data?.data || null;
      setData(d);
      if (d?.settings) {
        const a = await adminAPI.getSecurityAlerts().catch(() => null);
        setAlerts(a?.data?.data?.items || []);
      }
    } catch (e) {
      toast.error(errorMessage(e, "Could not load your security settings"));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const mustChange = Boolean(data?.mustChangePassword || params.get("changePassword"));

  const changePassword = async (e) => {
    e.preventDefault();
    if (pw.next !== pw.confirm) return toast.error("The new passwords don't match");
    setBusy(true);
    try {
      await adminAPI.changePassword(pw.current, pw.next);
      toast.success("Password changed. Please sign in again.");
      clearModuleAuth("admin");
      window.dispatchEvent(new Event("adminAuthChanged"));
      navigate("/admin/login", { replace: true });
    } catch (err) {
      toast.error(errorMessage(err, "Could not change the password"));
    } finally {
      setBusy(false);
    }
  };

  const endSession = async (s) => {
    try {
      await adminAPI.endMySession(s.id);
      toast.success("Signed out of that device");
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not sign out that device"));
    }
  };

  const endOthers = async () => {
    if (!window.confirm("Sign out of every other device?")) return;
    try {
      const res = await adminAPI.endOtherSessions();
      toast.success(`Signed out of ${res?.data?.data?.ended ?? 0} other device(s)`);
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not sign out the other devices"));
    }
  };

  if (!data) return <div className="p-6 text-sm text-slate-500">Loading…</div>;

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen space-y-5 max-w-4xl">
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <ShieldCheck className="w-6 h-6 text-indigo-600" /> Login Security
        </h1>
        <p className="text-sm text-slate-600 mt-1">Your password and the devices you're signed in on.</p>
      </div>

      {/* Password */}
      <form onSubmit={changePassword} className={`${card} ${mustChange ? "border-rose-300 ring-2 ring-rose-100" : ""}`}>
        <h2 className="font-semibold text-slate-900 flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-slate-500" /> Password
        </h2>
        {mustChange && (
          <p className="text-sm text-rose-700 bg-rose-50 rounded-lg px-3 py-2 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            Set a new password of your own to keep using the admin panel.
          </p>
        )}
        <p className="text-xs text-slate-500">
          At least 8 characters with an upper-case letter, a lower-case letter, a number and a special character. Changing it signs you out everywhere.
        </p>
        <div className="grid sm:grid-cols-3 gap-2">
          <input type="password" autoComplete="current-password" className={input} placeholder="Current password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          <input type="password" autoComplete="new-password" className={input} placeholder="New password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          <input type="password" autoComplete="new-password" className={input} placeholder="New password again" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
        </div>
        <button disabled={busy || !pw.current || !pw.next} className={`${btn} bg-slate-900 text-white`}>
          Change password
        </button>
      </form>

      {/* Devices */}
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-slate-900 flex items-center gap-2">
            <Monitor className="w-5 h-5 text-slate-500" /> Signed-in devices
          </h2>
          <div className="flex gap-2">
            <button onClick={load} className={`${btn} border border-slate-300 bg-white`}>
              <RefreshCw className="w-4 h-4" /> Refresh
            </button>
            {data.sessions.length > 1 && (
              <button onClick={endOthers} className={`${btn} border border-rose-300 text-rose-700 bg-white`}>
                <LogOut className="w-4 h-4" /> Sign out all others
              </button>
            )}
          </div>
        </div>
        <div className="divide-y divide-slate-100">
          {data.sessions.map((s) => (
            <div key={s.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
              <div>
                <div className="font-medium text-slate-900">
                  {deviceName(s.device)} {s.current && <span className="ml-1 text-xs text-emerald-700 font-semibold">This device</span>}
                </div>
                <div className="text-xs text-slate-500">
                  {s.ip || "unknown IP"} · signed in {when(s.signedInAt)} · last active {when(s.lastSeenAt)}
                </div>
              </div>
              {!s.current && (
                <button onClick={() => endSession(s)} className="text-xs px-2 py-1 rounded border border-slate-300">
                  Sign out
                </button>
              )}
            </div>
          ))}
          {!data.sessions.length && <p className="text-sm text-slate-500 py-2">Devices signed in before this update aren't listed until they sign in again.</p>}
        </div>
      </div>

      {/* Owner */}
      {data.settings && (
        <div className={card}>
          <h2 className="font-semibold text-slate-900">Security alerts (last 7 days)</h2>
          <p className="text-xs text-slate-500">
            5 wrong passwords lock an account for 15 minutes. To sign someone out, use Staff &amp; Sub-Admin IDs.
          </p>
          {!alerts.length && <p className="text-sm text-slate-500">No lockouts or suspicious sign-ins.</p>}
          <ul className="space-y-1">
            {alerts.map((a) => (
              <li key={a._id} className="text-sm text-slate-700 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 mt-0.5 shrink-0" />
                <span>
                  <span className="font-medium">{a.target?.label || a.actor?.email || "Staff"}</span>: {a.message || a.action}{" "}
                  <span className="text-xs text-slate-500">{when(a.createdAt)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
