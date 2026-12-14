import { useState } from "react"
import { useLocation } from "react-router-dom"
import { FileSpreadsheet, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { canCurrentAdminAction } from "@store/utils/adminRbac"
import { getAdminSubPath, useAdminPanel } from "../useAdminPanel"
import { exportSectionFor } from "./exportSections"
import { MAX_ROWS, runExport } from "./runExport"

/** "Download Excel" on every admin section that lists something. Needs the section's export permission. */
export default function ExcelDownloadButton() {
  const { pathname } = useLocation()
  const { panel, fulfilmentMode } = useAdminPanel()
  const [busy, setBusy] = useState(false)
  const section = exportSectionFor(getAdminSubPath(pathname))
  if (!section || !canCurrentAdminAction("export", pathname)) return null

  const download = async () => {
    setBusy(true)
    try {
      const { rows, truncated, missed } = await runExport(section, { panel, fulfilmentMode })
      if (!rows) toast.info("Nothing to download here yet")
      else if (truncated) toast.warning(`Only the first ${MAX_ROWS.toLocaleString("en-IN")} rows were downloaded. Use a filter to get the rest.`)
      else if (missed) toast.warning(`Downloaded ${rows.toLocaleString("en-IN")} rows; ${missed} changed meanwhile. Download again for the full list.`)
      else toast.success(`Downloaded ${rows.toLocaleString("en-IN")} ${rows === 1 ? "row" : "rows"}`)
    } catch (error) {
      toast.error(error?.response?.data?.message || "Could not download. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex justify-end px-4 pt-3">
      <button
        type="button"
        onClick={download}
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-lg bg-green-700 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-green-800 disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />}
        {busy ? "Preparing..." : "Download Excel"}
      </button>
    </div>
  )
}
