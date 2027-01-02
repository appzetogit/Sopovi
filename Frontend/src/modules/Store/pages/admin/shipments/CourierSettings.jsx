import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import { AlertTriangle, Copy, Loader2, Truck } from "lucide-react"
import { adminAPI } from "@store/api"
import { QUICK_IN_ADMIN } from "@store/components/admin/useAdminPanel"
import { getCurrentUser } from "@store/utils/auth"
import { isSuperAdmin } from "@store/utils/adminRbac"
import { API_BASE_URL } from "@store/api/config"
import { errorMessage } from "../reports/reportShared"

const COURIERS = [
  ["auto", "Automatic (Shiprocket if set up, else Shadowfax)"],
  ["shiprocket", "Shiprocket"],
  ["shadowfax", "Shadowfax"],
  ["mock", "Test courier (no real parcels)"],
]
const NAMES = { mock: "Test courier", shiprocket: "Shiprocket", shadowfax: "Shadowfax" }

const inputCls = "w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
const buttonCls = "inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-50"

function Field({ label, hint, ...props }) {
  return (
    <label className="block">
      <span className="block text-sm font-medium text-slate-700 mb-1">{label}</span>
      <input className={inputCls} autoComplete="off" {...props} />
      {hint ? <span className="block mt-1 text-xs text-slate-500">{hint}</span> : null}
    </label>
  )
}

/** A saved secret is never sent back, so the box stays empty and says one is saved. */
function SecretField({ label, isSet, hint, ...props }) {
  return (
    <Field
      label={label}
      type="password"
      autoComplete="new-password"
      placeholder={isSet ? "Saved. Type to replace it" : "Not set"}
      hint={hint}
      {...props}
    />
  )
}

function Toggle({ label, checked, onChange }) {
  return (
    <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
      <input type="checkbox" className="h-4 w-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

function Card({ title, note, children }) {
  return (
    <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
        {note ? <p className="mt-1 text-sm text-slate-500">{note}</p> : null}
      </div>
      {children}
    </section>
  )
}

function Warning({ children }) {
  return (
    <div className="flex gap-2 rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
      <div>{children}</div>
    </div>
  )
}

function CopyRow({ label, value }) {
  const copy = () =>
    navigator.clipboard.writeText(value).then(
      () => toast.success("Copied"),
      () => toast.error("Could not copy"),
    )
  return (
    <div>
      <span className="block text-sm font-medium text-slate-700 mb-1">{label}</span>
      <div className="flex gap-2">
        <code className="flex-1 min-w-0 break-all rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700">{value}</code>
        <button type="button" onClick={copy} aria-label={`Copy ${label}`} className="px-3 rounded-lg border border-slate-300 text-slate-600">
          <Copy className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}

/** Courier logins for Shop parcels, and Shadowfax riders for Quick orders. Owner only. */
export default function CourierSettings() {
  const [view, setView] = useState(null)
  const [provider, setProvider] = useState("auto")
  const [sr, setSr] = useState({})
  const [fx, setFx] = useState({})
  const [busy, setBusy] = useState("")
  const [loadError, setLoadError] = useState("")

  const show = useCallback((data) => {
    setView(data)
    setProvider(data.savedProvider || "auto")
    setSr({ enabled: data.shiprocket.enabled, email: data.shiprocket.email, password: "" })
    setFx({
      enabled: data.shadowfax.enabled,
      flashEnabled: data.shadowfax.flashEnabled,
      flashClientCode: data.shadowfax.flashClientCode,
      baseUrl: data.shadowfax.baseUrl,
      flashBaseUrl: data.shadowfax.flashBaseUrl,
      apiToken: "",
      flashApiToken: "",
      flashWebhookSecret: "",
    })
  }, [])

  useEffect(() => {
    if (!isSuperAdmin(getCurrentUser("admin"))) {
      setLoadError("Only the owner can view or edit courier settings.")
      return
    }
    adminAPI.getShippingSettings()
      .then((res) => show(res.data.data))
      .catch((err) => setLoadError(errorMessage(err, "Could not load courier settings")))
  }, [show])

  // Empty secret boxes mean "keep the saved one", so they are left out.
  const shiprocketBody = () => {
    const { password, ...rest } = sr
    return password ? { ...rest, password } : rest
  }
  const shadowfaxBody = () =>
    Object.fromEntries(Object.entries(fx).filter(([k, v]) => v !== "" || !["apiToken", "flashApiToken", "flashWebhookSecret"].includes(k)))

  const run = async (name, action) => {
    setBusy(name)
    try {
      await action()
    } catch (err) {
      toast.error(errorMessage(err, "Something went wrong"))
    } finally {
      setBusy("")
    }
  }

  const save = () =>
    run("save", async () => {
      const res = await adminAPI.updateShippingSettings({ provider, shiprocket: shiprocketBody(), shadowfax: shadowfaxBody() })
      show(res.data.data)
      toast.success("Courier settings saved")
    })

  const test = (name, body) =>
    run(name, async () => {
      const res = await adminAPI.testShippingSettings(body)
      toast.success(res.data.message || "Connected")
    })

  const srSet = (k) => (e) => setSr((p) => ({ ...p, [k]: e.target.value }))
  const fxSet = (k) => (e) => setFx((p) => ({ ...p, [k]: e.target.value }))

  if (loadError) return <div className="p-6 text-sm text-red-700">{loadError}</div>
  if (!view) return <div className="p-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>

  const secretMissing = !view.shadowfax.flashWebhookSecretSet && (view.shadowfax.apiTokenSet || view.shadowfax.flashApiTokenSet)
  const testButton = (name, body) => (
    <button type="button" disabled={Boolean(busy)} onClick={() => test(name, body())} className={`${buttonCls} border border-slate-300 text-slate-700`}>
      {busy === name ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Test connection
    </button>
  )

  return (
    <div className="p-4 lg:p-6 max-w-4xl space-y-5">
      <div className="flex items-center gap-3">
        <Truck className="w-6 h-6 text-indigo-600" />
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Courier Settings</h1>
          <p className="text-sm text-slate-500">
            Shop parcels now go with: <strong>{NAMES[view.active] || view.active}</strong>.
            {QUICK_IN_ADMIN && (
              <> Quick orders go with: <strong>{view.shadowfax.flashActive && !view.forcedMock ? "Shadowfax riders, then your own" : "your own riders"}</strong>.</>
            )}
          </p>
        </div>
      </div>

      {view.forcedMock ? (
        <Warning>
          The server is set to the test courier (SHIPPING_PROVIDER=mock), so no real parcel is booked whatever you save here. Remove that setting on the server to go live.
        </Warning>
      ) : null}

      <Card title="Courier for new Shop parcels" note="Parcels already booked stay with the courier that has them.">
        <select className={inputCls} value={provider} onChange={(e) => setProvider(e.target.value)}>
          {COURIERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Card>

      <Card
        title="Shiprocket"
        note="Use the API user from Shiprocket > Settings > API. Each store's address is added to your Shiprocket account as a pickup location on its first booking; Shiprocket may ask you to verify that store's phone number."
      >
        <Toggle label="Use Shiprocket" checked={Boolean(sr.enabled)} onChange={(v) => setSr((p) => ({ ...p, enabled: v }))} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="API user email" type="email" value={sr.email || ""} onChange={srSet("email")} />
          <SecretField label="API user password" isSet={view.shiprocket.passwordSet} value={sr.password || ""} onChange={srSet("password")} />
        </div>
        {testButton("sr", () => ({ shiprocket: shiprocketBody() }))}
      </Card>

      <Card title="Shadowfax for Shop parcels" note="Collected from each store's own address. Return pickups cannot be booked with Shadowfax yet.">
        <Toggle label="Use Shadowfax for parcels" checked={Boolean(fx.enabled)} onChange={(v) => setFx((p) => ({ ...p, enabled: v }))} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <SecretField label="API token" isSet={view.shadowfax.apiTokenSet} value={fx.apiToken || ""} onChange={fxSet("apiToken")} />
          <Field label="Server address" value={fx.baseUrl || ""} onChange={fxSet("baseUrl")} placeholder="https://dale.shadowfax.in/api" hint="Leave empty for live. Change only for Shadowfax's test server." />
        </div>
        {testButton("fx", () => ({ provider: "shadowfax", shadowfax: shadowfaxBody() }))}
      </Card>

      {QUICK_IN_ADMIN && (
      <Card title="Shadowfax riders for Quick orders" note="When on, Shadowfax is asked first. If it refuses or cancels before pickup, the order goes to your own riders.">
        <Toggle label="Use Shadowfax riders" checked={Boolean(fx.flashEnabled)} onChange={(v) => setFx((p) => ({ ...p, flashEnabled: v }))} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <SecretField label="Flash API token" isSet={view.shadowfax.flashApiTokenSet} value={fx.flashApiToken || ""} onChange={fxSet("flashApiToken")} />
          <Field label="Client code" value={fx.flashClientCode || ""} onChange={fxSet("flashClientCode")} />
          <Field label="Server address" value={fx.flashBaseUrl || ""} onChange={fxSet("flashBaseUrl")} placeholder="https://api.shadowfax.in" hint="Leave empty for live." />
        </div>
        {testButton("flash", () => ({ provider: "shadowfax", mode: "flash", shadowfax: shadowfaxBody() }))}
      </Card>
      )}

      <Card title="Shadowfax status updates" note="Give Shadowfax these addresses and the same secret. They must send it in the x-shadowfax-secret header.">
        {secretMissing ? <Warning>No secret is set, so updates sent by Shadowfax are refused. Orders still update, but a few minutes late.</Warning> : null}
        <SecretField label="Shared secret" isSet={view.shadowfax.flashWebhookSecretSet} value={fx.flashWebhookSecret || ""} onChange={fxSet("flashWebhookSecret")} hint="Any long random text, at least 20 characters." />
        <CopyRow label="Address for Shop parcels" value={`${API_BASE_URL}/delivery/webhooks/shadowfax-express`} />
        {QUICK_IN_ADMIN && <CopyRow label="Address for Quick orders" value={`${API_BASE_URL}/delivery/webhooks/shadowfax-flash`} />}
      </Card>

      <button type="button" disabled={Boolean(busy)} onClick={save} className={`${buttonCls} bg-indigo-600 text-white`}>
        {busy === "save" ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Save settings
      </button>
    </div>
  )
}
