import { useCallback, useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { Loader2, MapPin, Pencil, Plus, Search, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@store/api"
import { QUICK_IN_ADMIN, useAdminBase } from "@store/components/admin/useAdminPanel"
import { canCurrentAdminAction } from "@store/utils/adminRbac"

const PAGE_SIZE = 50
const SWITCHES = [
  ...(QUICK_IN_ADMIN ? [["quick", "Quick"]] : []),
  ["shop", "Shop"],
  ["cod", "Cash on Delivery"],
]
const messageOf = (e, fallback) => e?.response?.data?.message || fallback

function Switch({ on, label, disabled, onChange }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-60 ${on ? "bg-green-600" : "bg-slate-300"}`}
    >
      <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
    </button>
  )
}

/** Services, stores and Cash on Delivery for each pincode. */
export default function Pincodes() {
  const adminBase = useAdminBase()
  const canEdit = canCurrentAdminAction("edit", "/pincodes")
  const canCreate = canCurrentAdminAction("create", "/pincodes")
  const canDelete = canCurrentAdminAction("delete", "/pincodes")
  const [query, setQuery] = useState({ search: "", off: "", page: 1 })
  const [draft, setDraft] = useState("")
  const [data, setData] = useState({ pincodes: [], total: 0, unlistedPincodes: "allowed" })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [editing, setEditing] = useState(null) // null | {} (adding) | row

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await adminAPI.getPincodes({ ...query, limit: PAGE_SIZE })
      setData(res.data.data)
    } catch (e) {
      toast.error(messageOf(e, "Could not load pincodes"))
    } finally {
      setLoading(false)
    }
  }, [query])
  useEffect(() => { load() }, [load])

  const change = async (row, key, value) => {
    setBusy(row.pincode + key)
    try {
      await adminAPI.updatePincode(row.pincode, { [key]: value })
      setData((d) => ({ ...d, pincodes: d.pincodes.map((r) => (r.pincode === row.pincode ? { ...r, [key]: value } : r)) }))
    } catch (e) {
      toast.error(messageOf(e, "Could not save"))
    } finally {
      setBusy("")
    }
  }

  const remove = async (row) => {
    const after = data.unlistedPincodes === "blocked" ? "Nobody at this pincode will be able to order." : "It will then follow the setting for other pincodes: open."
    if (!window.confirm(`Remove ${row.pincode} from the list? ${after}`)) return
    try {
      await adminAPI.deletePincode(row.pincode)
      toast.success(`${row.pincode} removed`)
      load()
    } catch (e) {
      toast.error(messageOf(e, "Could not remove"))
    }
  }

  const changeUnlisted = async (value) => {
    if (value === "blocked" && !window.confirm("Stop orders from every pincode that is not in this list?")) return
    setBusy("unlisted")
    try {
      await adminAPI.savePincodeSettings({ unlistedPincodes: value })
      setData((d) => ({ ...d, unlistedPincodes: value }))
      toast.success("Saved")
    } catch (e) {
      toast.error(messageOf(e, "Could not save"))
    } finally {
      setBusy("")
    }
  }

  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE))
  const field = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900">
            <MapPin className="h-5 w-5 text-slate-600" aria-hidden="true" /> Pincodes
          </h1>
          <p className="text-sm text-slate-600">Choose what runs at each pincode: {QUICK_IN_ADMIN ? "Quick, " : ""}Shop, Cash on Delivery and which stores deliver.</p>
        </div>
        {canCreate ? (
          <button type="button" onClick={() => setEditing({})} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">
            <Plus className="h-4 w-4" /> Add pincodes
          </button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-900">
        <label htmlFor="unlisted" className="font-semibold">Pincodes not in this list</label>
        <select id="unlisted" className={field} value={data.unlistedPincodes} disabled={!canEdit || busy === "unlisted"} onChange={(e) => changeUnlisted(e.target.value)}>
          <option value="allowed">Can order (open)</option>
          <option value="blocked">Cannot order (closed)</option>
        </select>
        {QUICK_IN_ADMIN ? <span className="text-slate-600">Quick also needs a zone on the map; a pincode here does not make one.</span> : null}
      </div>

      <form
        onSubmit={(e) => { e.preventDefault(); setQuery((q) => ({ ...q, search: draft.trim(), page: 1 })) }}
        className="flex flex-wrap gap-2"
      >
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" aria-hidden="true" />
          <input className={`${field} w-full pl-9`} placeholder="Pincode or area" aria-label="Search pincodes" value={draft} onChange={(e) => setDraft(e.target.value)} />
        </div>
        <select className={field} aria-label="Show" value={query.off} onChange={(e) => setQuery((q) => ({ ...q, off: e.target.value, page: 1 }))}>
          <option value="">All</option>
          {QUICK_IN_ADMIN ? <option value="quick">Quick is off</option> : null}
          <option value="shop">Shop is off</option>
          <option value="cod">Cash on Delivery is off</option>
        </select>
        <button type="submit" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900">Search</button>
      </form>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-600">
            <tr>
              {["Pincode", ...SWITCHES.map(([, name]) => name), "Stores that deliver", "Zone", ""].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-slate-500"><Loader2 className="inline h-5 w-5 animate-spin" /></td></tr>
            ) : !data.pincodes.length ? (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-slate-600">{query.search || query.off ? "No pincode matches" : "No pincodes added yet"}</td></tr>
            ) : data.pincodes.map((row) => (
              <tr key={row.pincode}>
                <td className="px-4 py-3">
                  <p className="font-semibold text-slate-900">{row.pincode}</p>
                  {row.area ? <p className="text-xs text-slate-600">{row.area}</p> : null}
                </td>
                {SWITCHES.map(([key, name]) => (
                  <td key={key} className="px-4 py-3">
                    <Switch on={row[key]} label={`${name} at ${row.pincode}`} disabled={!canEdit || busy === row.pincode + key} onChange={(v) => change(row, key, v)} />
                  </td>
                ))}
                <td className="px-4 py-3 text-slate-900">
                  {row.sellers.length ? (
                    <span title={row.sellers.map((s) => s.name).join(", ")}>{row.sellers.slice(0, 2).map((s) => s.name).join(", ")}{row.sellers.length > 2 ? ` +${row.sellers.length - 2}` : ""}</span>
                  ) : "All stores"}
                  <p className="text-xs text-slate-600">{row.storesHere} located here</p>
                </td>
                <td className="px-4 py-3">
                  {row.zones.length ? row.zones.map((z) => (
                    <Link key={z._id} to={`${adminBase}/zone-setup/edit/${z._id}`} className="block text-blue-700 hover:underline">{z.name}{z.isActive ? "" : " (off)"}</Link>
                  )) : (
                    <Link to={`${adminBase}/zone-setup/add?pincode=${row.pincode}`} className="text-blue-700 hover:underline">Draw zone</Link>
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right">
                  {canEdit ? <button type="button" onClick={() => setEditing(row)} aria-label={`Edit ${row.pincode}`} className="rounded p-2 text-slate-700 hover:bg-slate-100"><Pencil className="h-4 w-4" /></button> : null}
                  {canDelete ? <button type="button" onClick={() => remove(row)} aria-label={`Remove ${row.pincode}`} className="rounded p-2 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pages > 1 ? (
        <div className="flex items-center justify-end gap-2 text-sm text-slate-900">
          <button type="button" disabled={query.page <= 1} onClick={() => setQuery((q) => ({ ...q, page: q.page - 1 }))} className="rounded-md border px-3 py-1 disabled:opacity-50">Prev</button>
          <span>Page {query.page} of {pages}</span>
          <button type="button" disabled={query.page >= pages} onClick={() => setQuery((q) => ({ ...q, page: q.page + 1 }))} className="rounded-md border px-3 py-1 disabled:opacity-50">Next</button>
        </div>
      ) : null}

      {editing ? <PincodeForm row={editing.pincode ? editing : null} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} /> : null}
    </div>
  )
}

/** Adds many pincodes with one set of choices, or edits one. */
function PincodeForm({ row, onClose, onSaved }) {
  const [form, setForm] = useState({ pincodes: "", area: row?.area || "", quick: row?.quick ?? true, shop: row?.shop ?? true, cod: row?.cod ?? true })
  const [chosen, setChosen] = useState(row?.sellers || [])
  const [some, setSome] = useState(Boolean(row?.sellers?.length))
  const [stores, setStores] = useState([])
  const [find, setFind] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!some) return undefined
    const timer = setTimeout(() => {
      adminAPI.getSellers({ status: "approved", limit: 50, ...(find.trim() ? { search: find.trim() } : {}) })
        .then((res) => setStores((res.data?.data?.sellers || []).map((s) => ({ _id: String(s._id || s.id), name: s.sellerName || s.name || "", pincode: s.location?.pincode || s.pincode || "" }))))
        .catch((e) => toast.error(messageOf(e, "Could not load stores")))
    }, 300)
    return () => clearTimeout(timer)
  }, [some, find])

  const save = async (e) => {
    e.preventDefault()
    if (some && !chosen.length) {
      toast.error("Choose at least one store, or pick All stores")
      return
    }
    setSaving(true)
    const { pincodes, ...rest } = form
    // Not on screen, so leave the saved Quick choice as it is.
    if (!QUICK_IN_ADMIN) delete rest.quick
    const body = { ...rest, sellerIds: some ? chosen.map((s) => s._id) : [] }
    try {
      if (row) {
        await adminAPI.updatePincode(row.pincode, body)
        toast.success(`${row.pincode} saved`)
      } else {
        const { added, updated } = (await adminAPI.savePincodes({ ...body, pincodes })).data.data
        toast.success(`${added} added${updated ? `, ${updated} already there were changed` : ""}`)
      }
      onSaved()
    } catch (err) {
      toast.error(messageOf(err, "Could not save"))
      setSaving(false)
    }
  }

  const field = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
  const isChosen = (s) => chosen.some((c) => c._id === s._id)
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={row ? `Edit ${row.pincode}` : "Add pincodes"}>
      <form onSubmit={save} className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-xl bg-white p-5 text-sm text-slate-900 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{row ? `Pincode ${row.pincode}` : "Add pincodes"}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>
        {row ? null : (
          <label className="block font-semibold">
            Pincodes
            <textarea required rows={3} value={form.pincodes} onChange={(e) => setForm({ ...form, pincodes: e.target.value })} className={field} placeholder="452001, 452002, 452010-452015" />
            <span className="mt-1 block text-xs font-normal text-slate-600">Separate with commas, spaces or new lines. A dash adds the whole range.</span>
          </label>
        )}
        <label className="block font-semibold">
          Area or city (optional)
          <input value={form.area} maxLength={120} onChange={(e) => setForm({ ...form, area: e.target.value })} className={field} />
        </label>
        <div className="space-y-2">
          {SWITCHES.map(([key, name]) => (
            <div key={key} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
              <span className="font-semibold">{name}</span>
              <Switch on={form[key]} label={name} onChange={(v) => setForm({ ...form, [key]: v })} />
            </div>
          ))}
        </div>
        <fieldset className="space-y-2">
          <legend className="font-semibold">Stores that deliver here</legend>
          {[[false, "All stores"], [true, "Only the stores I choose"]].map(([value, name]) => (
            <label key={name} className="flex items-center gap-2">
              <input type="radio" name="stores" checked={some === value} onChange={() => setSome(value)} /> {name}
            </label>
          ))}
          {some ? (
            <div className="rounded-lg border border-slate-200 p-2">
              {chosen.length ? (
                <div className="mb-2 flex flex-wrap gap-1">
                  {chosen.map((s) => (
                    <button key={s._id} type="button" onClick={() => setChosen((l) => l.filter((c) => c._id !== s._id))} aria-label={`Remove ${s.name}`} className="inline-flex items-center gap-1 rounded-full bg-slate-900 px-2.5 py-1 text-xs text-white">
                      {s.name} <X className="h-3 w-3" />
                    </button>
                  ))}
                </div>
              ) : null}
              <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a store" aria-label="Find a store" className={field} />
              <div className="mt-2 max-h-40 overflow-y-auto">
                {stores.filter((s) => !isChosen(s)).map((s) => (
                  <button key={s._id} type="button" onClick={() => setChosen((l) => [...l, s])} className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-slate-100">
                    <span>{s.name}</span><span className="text-xs text-slate-600">{s.pincode}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </fieldset>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold">Cancel</button>
          <button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white disabled:opacity-60">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save
          </button>
        </div>
      </form>
    </div>
  )
}
