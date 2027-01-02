import { useCallback, useEffect, useRef, useState } from "react"
import { Download, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@/services/api"
import { QUICK_IN_ADMIN } from "@store/components/admin/useAdminPanel"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@store/components/ui/dialog"
import { getCurrentUser } from "@store/utils/auth"
import { canAdminAccess } from "@store/utils/adminRbac"

/** Today in India as YYYY-MM-DD, whatever the computer's own time zone. */
const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)

const errorMessage = async (err, fallback) => {
  const data = err?.response?.data
  // A failed PDF request brings its error as a blob.
  if (data instanceof Blob) {
    try {
      return JSON.parse(await data.text())?.message || fallback
    } catch {
      return fallback
    }
  }
  return data?.message || fallback
}

const saveFile = (blob, name) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

/**
 * All invoices of the orders placed on one day, as one PDF with an order per
 * page. Can first make the invoices the sellers have not made.
 */
export default function DayInvoicesDialog({ isOpen, onOpenChange }) {
  const canGenerate = canAdminAccess(getCurrentUser("admin"), "order_management", "edit")
  const [date, setDate] = useState(todayIST)
  const [mode, setMode] = useState(QUICK_IN_ADMIN ? "" : "standard")
  const [includeMissing, setIncludeMissing] = useState(true)
  const [summary, setSummary] = useState(null)
  const [error, setError] = useState("")
  const [progress, setProgress] = useState("")
  const requestRef = useRef(0)

  const loadSummary = useCallback(async () => {
    const id = ++requestRef.current
    setSummary(null)
    setError("")
    if (!date) return
    try {
      const res = await adminAPI.getDayInvoiceSummary({ date, fulfilmentMode: mode || undefined })
      if (id === requestRef.current) setSummary(res?.data?.data || null)
    } catch (err) {
      const message = await errorMessage(err, "Could not load this day's orders")
      if (id === requestRef.current) setError(message)
    }
  }, [date, mode])

  useEffect(() => {
    if (isOpen) loadSummary()
  }, [isOpen, loadSummary])

  const makeMissing = canGenerate && includeMissing && summary?.missing > 0
  const total = summary ? summary.ready + (makeMissing ? summary.missing : 0) : 0
  const busy = Boolean(progress)

  const download = async () => {
    const params = { date, fulfilmentMode: mode || undefined }
    try {
      let current = summary
      if (makeMissing) {
        let failed = 0
        for (;;) {
          setProgress("Making missing invoices…")
          const { data } = (await adminAPI.generateDayInvoices(params)).data
          failed = data.failed.length
          // Stop when all are made, or when a round makes no progress.
          if (!data.remaining || !data.generated) break
        }
        if (failed) toast.error(`${failed} invoice(s) could not be made`)
        current = (await adminAPI.getDayInvoiceSummary(params)).data.data
      }
      const parts = Math.ceil(current.ready / current.perPart)
      if (!parts) {
        toast.error("No invoices to download for this day")
        return
      }
      for (let part = 1; part <= parts; part++) {
        setProgress(parts > 1 ? `Preparing PDF ${part} of ${parts}…` : "Preparing PDF…")
        const res = await adminAPI.getDayInvoicesPdf({ ...params, part })
        const suffix = `${mode ? (mode === "quick" ? "-quick" : "-shop") : ""}${parts > 1 ? `-part-${part}` : ""}`
        saveFile(new Blob([res.data], { type: "application/pdf" }), `invoices-${date}${suffix}.pdf`)
      }
      toast.success(`${current.ready} invoice(s) downloaded`)
    } catch (err) {
      toast.error(await errorMessage(err, "Could not download the invoices"))
    } finally {
      setProgress("")
      loadSummary()
    }
  }

  const field = "w-full px-3 py-2.5 text-sm rounded-lg border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-400"

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !busy && onOpenChange(open)}>
      <DialogContent className="max-w-md bg-white p-6">
        <DialogHeader>
          <DialogTitle>Download invoices by day</DialogTitle>
          <DialogDescription>Every order placed on this day, in one PDF. One order per page.</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3 mt-2">
          <label className="text-sm font-medium text-slate-700 space-y-1">
            <span>Order date</span>
            <input type="date" value={date} max={todayIST()} disabled={busy} onChange={(e) => setDate(e.target.value)} className={field} />
          </label>
          <label className="text-sm font-medium text-slate-700 space-y-1">
            <span>Orders</span>
            <select value={mode} disabled={busy} onChange={(e) => setMode(e.target.value)} className={field}>
              {QUICK_IN_ADMIN && <option value="">Quick + Shop</option>}
              {QUICK_IN_ADMIN && <option value="quick">Quick only</option>}
              <option value="standard">Shop only</option>
            </select>
          </label>
        </div>

        <div className="mt-4 p-4 rounded-lg bg-slate-50 text-sm text-slate-700 min-h-[104px]" aria-live="polite">
          {error ? (
            <p className="text-rose-700">{error}</p>
          ) : !date ? (
            <p>Choose a date.</p>
          ) : !summary ? (
            <p className="flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Counting orders…</p>
          ) : summary.orders === 0 ? (
            <p>No orders were placed on this day.</p>
          ) : (
            <dl className="space-y-1.5">
              <Row label="Orders placed" value={summary.orders} />
              <Row label="Invoice ready" value={summary.ready} />
              {summary.missing > 0 && <Row label="Invoice not made yet" value={summary.missing} />}
              {summary.notEligible > 0 && <Row label="Not accepted or cancelled (no invoice)" value={summary.notEligible} />}
            </dl>
          )}
        </div>

        {canGenerate && summary?.missing > 0 && (
          <label className="mt-3 flex items-start gap-2 text-sm text-slate-700 cursor-pointer">
            <input type="checkbox" className="mt-0.5" checked={includeMissing} disabled={busy} onChange={(e) => setIncludeMissing(e.target.checked)} />
            <span>Also make the {summary.missing} missing invoice(s). Each gets the seller&apos;s next invoice number, which cannot be undone.</span>
          </label>
        )}

        <button
          type="button"
          onClick={download}
          disabled={busy || !total}
          className="mt-4 w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          {progress || (total ? `Download ${total} invoice${total === 1 ? "" : "s"}` : "Download")}
        </button>
      </DialogContent>
    </Dialog>
  )
}

function Row({ label, value }) {
  return (
    <div className="flex justify-between gap-4">
      <dt>{label}</dt>
      <dd className="font-semibold text-slate-900">{value}</dd>
    </div>
  )
}
