import { useState } from "react"
import { FileSpreadsheet, Loader2, Printer, X } from "lucide-react"
import { toast } from "sonner"
import { openPdf } from "@store/utils/openPdf"

const MAX_LABELS = 100
const REASONS = {
  NOT_BOOKED: "courier not booked yet",
  LABEL_TEXT_UNSUPPORTED: "address has letters the label can't print; use the courier label",
}

/** Keeps the chosen order ids; choosing works across pages. */
export function useOrderSelection() {
  const [ids, setIds] = useState([])
  const toggle = (id) => setIds((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]))
  /** All of a page on, or all off when they already are. */
  const togglePage = (page) =>
    setIds((list) => (page.every((id) => list.includes(id)) ? list.filter((id) => !page.includes(id)) : [...new Set([...list, ...page])]))
  return { ids, toggle, togglePage, clear: () => setIds([]), has: (id) => ids.includes(id), hasAll: (page) => page.length > 0 && page.every((id) => ids.includes(id)) }
}

async function readError(err) {
  const data = err?.response?.data
  // A blob request gets its error message as a blob too.
  const body = data instanceof Blob ? await data.text().then(JSON.parse).catch(() => null) : data
  return body?.message || "Could not download. Please try again."
}

/**
 * Shown once orders are chosen: prints their labels in one PDF, or downloads
 * them as Excel. `api` is adminAPI or sellerAPI.
 */
export default function BulkOrderBar({ api, selection, canExport = true, canPrint = true }) {
  const [layout, setLayout] = useState("roll")
  const [busy, setBusy] = useState("")
  const count = selection.ids.length
  if (!count) return null

  const print = async () => {
    if (count > MAX_LABELS) {
      toast.error(`Choose at most ${MAX_LABELS} orders for labels at once`)
      return
    }
    setBusy("labels")
    try {
      let skipped = ""
      let printed = 0
      await openPdf(async () => {
        const res = await api.getBulkLabelsPdf({ orderIds: selection.ids, layout })
        skipped = res.headers?.["x-label-skipped"] || ""
        printed = Number(res.headers?.["x-label-count"]) || 0
        return res
      })
      if (skipped) {
        const lines = skipped.split(",").map((s) => {
          const at = s.lastIndexOf(":")
          return `${s.slice(0, at)}: ${REASONS[s.slice(at + 1)] || "no label"}`
        })
        toast.warning(`${printed} labels ready, ${lines.length} left out`, { description: lines.slice(0, 5).join("\n") + (lines.length > 5 ? `\n+${lines.length - 5} more` : ""), duration: 10000 })
      } else toast.success(`${printed} ${printed === 1 ? "label" : "labels"} ready`)
    } catch (err) {
      toast.error(err.message)
    } finally {
      setBusy("")
    }
  }

  const download = async () => {
    setBusy("excel")
    try {
      const res = await api.exportOrders({ orderIds: selection.ids })
      const url = URL.createObjectURL(new Blob([res.data]))
      const a = document.createElement("a")
      a.href = url
      a.download = `orders-${new Date().toLocaleDateString("en-CA")}.xlsx`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      toast.success(`${res.headers?.["x-order-count"] || count} orders downloaded`)
    } catch (err) {
      toast.error(await readError(err))
    } finally {
      setBusy("")
    }
  }

  const button = "inline-flex min-h-[40px] items-center gap-2 rounded-lg px-3 text-sm font-semibold disabled:opacity-60"
  return (
    <div role="region" aria-label="Chosen orders" className="sticky bottom-3 z-40 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white p-2 shadow-xl">
      <button type="button" onClick={selection.clear} aria-label="Clear choice" className={`${button} -mr-2 text-slate-600`}>
        <X className="h-4 w-4" />
      </button>
      <span className="px-2 text-sm font-semibold text-slate-900">{count} chosen</span>
      {canPrint ? (
        <>
          <select aria-label="Label size" value={layout} onChange={(e) => setLayout(e.target.value)} className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900">
            <option value="roll">Label roll (6 x 4 inch)</option>
            <option value="a4">A4 paper (3 on a page)</option>
          </select>
          <button type="button" onClick={print} disabled={Boolean(busy)} className={`${button} bg-slate-900 text-white`}>
            {busy === "labels" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
            Print labels
          </button>
        </>
      ) : null}
      {canExport ? (
        <button type="button" onClick={download} disabled={Boolean(busy)} className={`${button} bg-green-700 text-white`}>
          {busy === "excel" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
          Download Excel
        </button>
      ) : null}
    </div>
  )
}

/** The tick box of one order, or of a whole page. */
export function OrderCheckbox({ checked, onChange, label }) {
  return (
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      aria-label={label}
      className="h-5 w-5 shrink-0 cursor-pointer accent-slate-900"
    />
  )
}
