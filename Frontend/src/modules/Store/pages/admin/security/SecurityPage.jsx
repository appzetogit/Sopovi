import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, KeyRound, LogOut, Monitor, RefreshCw, ShieldCheck, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";
import { clearModuleAuth } from "@store/utils/auth";
import TwoFactorQr, { BackupCodes } from "@store/components/admin/TwoFactorQr";

// My login security: password, two-step sign-in (authenticator app), signed-in
// devices. The owner also sets the 2FA rule and sees lockout alerts.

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
  // 2FA
  const [setup, setSetup] = useState(null); // { secret, otpauthUrl }
  const [code, setCode] = useState("");
  const [backupCodes, setBackupCodes] = useState([]);
  const [disable, setDisable] = useState(null); // { password, code }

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

  const startSetup = async () => {
    setBusy(true);
    try {
      const res = await adminAPI.beginTwoFactorSetup();
      setSetup(res?.data?.data || null);
      setCode("");
    } catch (e) {
      toast.error(errorMessage(e, "Could not start the setup"));
    } finally {
      setBusy(false);
    }
  };

  const confirmSetup = async () => {
    setBusy(true);
    try {
      const res = await adminAPI.confirmTwoFactorSetup(code);
      setBackupCodes(res?.data?.data?.backupCodes || []);
      setSetup(null);
      setCode("");
      toast.success("Two-step sign-in is on");
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Wrong code"));
    } finally {
      setBusy(false);
    }
  };

  const newBackupCodes = async () => {
    const c = window.prompt("Enter the 6-digit code from your authenticator app");
    if (!c) return;
    try {
      const res = await adminAPI.regenerateBackupCodes(c.trim());
      setBackupCodes(res?.data?.data?.backupCodes || []);
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Wrong code"));
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      await adminAPI.disableTwoFactor(disable.password, disable.code);
      toast.success("Two-step sign-in is off");
      setDisable(null);
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not turn it off"));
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

  const saveRule = async (body, message) => {
    try {
      await adminAPI.updateSecuritySettings(body);
      toast.success(message);
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not save"));
    }
  };

  if (!data) return <div className="p-6 text-sm text-slate-500">Loading…</div>;

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen space-y-5 max-w-4xl">
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <ShieldCheck className="w-6 h-6 text-indigo-600" /> Login Security
        </h1>
        <p className="text-sm text-slate-600 mt-1">Your password, two-step sign-in and the devices you're signed in on.</p>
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

      {/* 2FA */}
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-slate-900 flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-slate-500" /> Two-step sign-in (authenticator app)
          </h2>
          <span className={`text-xs font-semibold rounded-full px-3 py-1 ${data.twoFactorEnabled ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
            {data.twoFactorEnabled ? "On" : "Off"}
          </span>
        </div>
        <p className="text-sm text-slate-600">
          {data.twoFactorRequired
            ? "Compulsory for your role: you can't sign in without it."
            : "Optional for your role. Strongly recommended."}
          {data.twoFactorEnabled ? ` Backup codes left: ${data.backupCodesLeft}.` : ""}
        </p>

        <BackupCodes codes={backupCodes} />

        {!data.twoFactorEnabled && !setup && (
          <button disabled={busy} onClick={startSetup} className={`${btn} bg-indigo-600 text-white`}>
            Turn on
          </button>
        )}
        {setup && (
          <div className="space-y-3 border-t border-slate-100 pt-3">
            <TwoFactorQr otpauthUrl={setup.otpauthUrl} secret={setup.secret} />
            <div className="flex gap-2 max-w-xs">
              <input className={input} inputMode="numeric" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              <button disabled={busy || code.length !== 6} onClick={confirmSetup} className={`${btn} bg-indigo-600 text-white`}>
                Confirm
              </button>
            </div>
          </div>
        )}
        {data.twoFactorEnabled && (
          <div className="flex flex-wrap gap-2">
            <button onClick={newBackupCodes} className={`${btn} border border-slate-300 bg-white`}>
              New backup codes
            </button>
            {!data.twoFactorRequired && !disable && (
              <button onClick={() => setDisable({ password: "", code: "" })} className={`${btn} border border-rose-300 text-rose-700 bg-white`}>
                Turn off
              </button>
            )}
          </div>
        )}
        {disable && (
          <div className="grid sm:grid-cols-3 gap-2 border-t border-slate-100 pt-3">
            <input type="password" className={input} placeholder="Your password" value={disable.password} onChange={(e) => setDisable({ ...disable, password: e.target.value })} />
            <input className={input} placeholder="Code from the app" value={disable.code} onChange={(e) => setDisable({ ...disable, code: e.target.value })} />
            <div className="flex gap-2">
              <button disabled={busy} onClick={turnOff} className={`${btn} bg-rose-600 text-white`}>
                Turn off
              </button>
              <button onClick={() => setDisable(null)} className={`${btn} border border-slate-300 bg-white`}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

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
          <h2 className="font-semibold text-slate-900">Rules for all staff (owner)</h2>
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-slate-900">Two-step sign-in (2FA) compulsory</div>
              <p className="text-xs text-slate-500 mt-0.5">
                {data.settings.require2fa !== false
                  ? "On: you and anyone who can approve something must use 2FA to sign in."
                  : "Off: nobody is forced. Each person can still turn 2FA on or off for themselves above."}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={data.settings.require2fa !== false}
              aria-label="Two-step sign-in compulsory"
              onClick={() => {
                const next = data.settings.require2fa === false;
                if (!next && !window.confirm("Turn off compulsory 2FA? Approvers and you will be able to sign in with only a password.")) return;
                saveRule({ require2fa: next }, next ? "2FA is compulsory again" : "2FA is now optional for everyone");
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${data.settings.require2fa !== false ? "bg-indigo-600" : "bg-slate-300"}`}
            >
              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${data.settings.require2fa !== false ? "translate-x-5" : "translate-x-0.5"}`} />
            </button>
          </div>
          <label className={`flex items-center gap-3 text-sm ${data.settings.require2fa === false ? "opacity-50" : ""}`}>
            <input
              type="checkbox"
              disabled={data.settings.require2fa === false}
              checked={Boolean(data.settings.require2faForAll)}
              onChange={(e) => saveRule({ require2faForAll: e.target.checked }, e.target.checked ? "2FA is now compulsory for all staff" : "2FA is compulsory only for approvers and the owner")}
            />
            Also compulsory for every staff member, not only approvers
          </label>
          <p className="text-xs text-slate-500">
            5 wrong passwords or codes lock an account for 15 minutes. To sign someone out or reset their 2FA, use Staff &amp; Sub-Admin IDs.
          </p>
          <h3 className="font-semibold text-slate-900 pt-2">Security alerts (last 7 days)</h3>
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
