import { useCallback, useEffect, useState } from "react"
import { Download, ExternalLink, FileText, Loader2, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { adminAPI } from "@/services/api"
import { getCurrentUser } from "@store/utils/auth"
import { canAdminAccess } from "@store/utils/adminRbac"

const errorData = (err) => err?.response?.data?.data || {}
const errorMessage = (err, fallback) => err?.response?.data?.message || fallback

/**
 * The seller's tax invoice + shipping label for one order, as the seller prints
 * it: shown inline, with Download. When the seller has not made it yet and the
 * order is accepted, admin with order edit access can make it (seller numbering).
 */
export default function OrderInvoicePanel({ orderId }) {
  const adminUser = getCurrentUser("admin")
  const canViewInvoice = canAdminAccess(adminUser, "order_management", "view")
  const canGenerateInvoice = canAdminAccess(adminUser, "order_management", "edit")

  const [state, setState] = useState(() => ({ status: canViewInvoice ? "loading" : "forbidden" }))
  const [pdfUrl, setPdfUrl] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (isActive = () => true) => {
    if (!canViewInvoice) {
      setState({ status: "forbidden" })
      setPdfUrl(null)
      return
    }
    setState({ status: "loading" })
    setPdfUrl(null)
    try {
      const res = await adminAPI.getOrderInvoice(orderId)
      const invoice = res?.data?.data?.invoice
      const pdf = await adminAPI.getOrderInvoicePdf(orderId)
      const objectUrl = URL.createObjectURL(new Blob([pdf.data], { type: "application/pdf" }))
      if (!isActive()) {
        URL.revokeObjectURL(objectUrl)
        return
      }
      setPdfUrl(objectUrl)
      setState({ status: "ready", invoice })
    } catch (err) {
      if (!isActive()) return
      const status = err?.response?.status
      const data = errorData(err)
      if (status === 403) setState({ status: "forbidden" })
      else if (data.code === "INVOICE_NOT_GENERATED") setState({ status: "none", canGenerate: !!data.canGenerate })
      else if (status === 400 && data.code === "NO_SELLER") setState({ status: "none", canGenerate: false })
      else setState({ status: "error", message: errorMessage(err, "Could not load the invoice") })
    }
  }, [orderId, canViewInvoice])

  useEffect(() => {
    if (!orderId) return undefined
    let active = true
    load(() => active)
    return () => {
      active = false
    }
  }, [orderId, load])

  // Free the PDF from memory when it is replaced or the dialog closes.
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl) }, [pdfUrl])

  if (!canViewInvoice || state.status === "forbidden") {
    return null
  }

  const generate = async () => {
    setBusy(true)
    try {
      await adminAPI.generateOrderInvoice(orderId)
      toast.success("Invoice generated")
      await load()
    } catch (err) {
      toast.error(errorMessage(err, "Could not generate the invoice"))
    } finally {
      setBusy(false)
    }
  }

  const fileName = state.invoice
    ? `invoice-${state.invoice.invoiceNumber}-${state.invoice.orderNumber}.pdf`.replace(/[^A-Za-z0-9._-]/g, "_")
    : "invoice.pdf"

  return (
    <div className="border-t border-slate-200 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h3 className="text-sm font-semibold text-slate-700 flex items-center gap-2">
          <FileText className="w-4 h-4 text-orange-600" />
          Tax Invoice &amp; Shipping Label
          {state.invoice?.invoiceNumber && (
            <span className="text-xs font-normal text-slate-500">({state.invoice.invoiceNumber})</span>
          )}
        </h3>
        {state.status === "ready" && pdfUrl && (
          <div className="flex items-center gap-2">
            <a
              href={pdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
            >
              <ExternalLink className="w-4 h-4" />
              Open
            </a>
            <a
              href={pdfUrl}
              download={fileName}
              className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
            >
              <Download className="w-4 h-4" />
              Download
            </a>
          </div>
        )}
      </div>

      {state.status === "loading" && (
        <p className="text-sm text-slate-500 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading invoice…
        </p>
      )}

      {state.status === "ready" && pdfUrl && (
        <iframe
          title="Tax invoice"
          src={`${pdfUrl}#toolbar=0&view=FitH`}
          className="w-full h-[720px] border border-slate-300 rounded-xl bg-white"
        />
      )}

      {state.status === "none" && (
        <div className="p-4 bg-slate-50 rounded-lg text-sm text-slate-600 flex flex-wrap items-center justify-between gap-3">
          <span>
            {state.canGenerate
              ? "The seller has not generated the invoice for this order yet."
              : "The invoice can be made once the order is accepted. Cancelled orders have no invoice."}
          </span>
          {state.canGenerate && canGenerateInvoice && (
            <button
              type="button"
              onClick={generate}
              disabled={busy}
              className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-60 rounded-lg"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
              Generate invoice
            </button>
          )}
        </div>
      )}

      {state.status === "error" && (
        <div className="p-4 bg-rose-50 rounded-lg text-sm text-rose-700 flex items-center justify-between gap-3">
          <span>{state.message}</span>
          <button type="button" onClick={() => load()} className="inline-flex items-center gap-1 text-rose-700 underline">
            <RefreshCw className="w-4 h-4" /> Retry
          </button>
        </div>
      )}
    </div>
  )
}
