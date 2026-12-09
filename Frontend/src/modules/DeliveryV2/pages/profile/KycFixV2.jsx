import { useCallback, useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { AlertTriangle, CheckCircle2, Clock3, LogOut, Upload, XCircle } from "lucide-react"
import { deliveryAPI } from "@store/api"
import { clearModuleAuth } from "@store/utils/auth"

// Shown to a rider whose account needs documents uploaded again: which ones,
// why, and an upload button for each. Bank details are fixed on the bank page.

// Document → the file field PATCH /delivery/profile accepts.
const UPLOAD_FIELD = {
  aadhaar: "aadharPhoto",
  pan: "panPhoto",
  licence: "drivingLicensePhoto",
  rc: "rcPhoto",
  selfie: "selfiePhoto",
}

const BADGE = {
  verified: { cls: "text-emerald-700 bg-emerald-50", icon: CheckCircle2, label: "Verified" },
  rejected: { cls: "text-rose-700 bg-rose-50", icon: XCircle, label: "Upload again" },
  pending: { cls: "text-amber-700 bg-amber-50", icon: Clock3, label: "Being checked" },
  missing: { cls: "text-slate-500 bg-slate-100", icon: AlertTriangle, label: "Not uploaded" },
}

export default function KycFixV2() {
  const navigate = useNavigate()
  const [kyc, setKyc] = useState(null)
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState("")
  const [error, setError] = useState("")

  const load = useCallback(async () => {
    try {
      const res = await deliveryAPI.getKyc()
      const data = res?.data?.data || null
      setKyc(data)
      if (data?.accountStatus === "active") navigate("/food/delivery", { replace: true })
    } catch (e) {
      setError(e?.response?.data?.message || "Could not load your documents")
    } finally {
      setLoading(false)
    }
  }, [navigate])

  useEffect(() => {
    load()
  }, [load])

  const upload = async (doc, file) => {
    if (!file) return
    setUploading(doc.key)
    setError("")
    try {
      const form = new FormData()
      form.append(UPLOAD_FIELD[doc.key], file)
      await deliveryAPI.updateProfileMultipart(form)
      await load()
    } catch (e) {
      setError(e?.response?.data?.message || "Upload failed, please try again")
    } finally {
      setUploading("")
    }
  }

  const logout = () => {
    clearModuleAuth("delivery")
    navigate("/food/delivery/login", { replace: true })
  }

  const waiting = kyc && kyc.accountStatus !== "need_reupload"

  return (
    <div className="min-h-screen bg-zinc-50 px-5 py-8">
      <div className="mx-auto max-w-md space-y-5">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-purple-600">
            {waiting ? "Sent for review" : "Action needed"}
          </p>
          <h1 className="mt-1 text-2xl font-black text-zinc-900">
            {waiting ? "Thanks, we are checking your documents" : "Please upload these documents again"}
          </h1>
          {kyc?.statusReason && !waiting ? (
            <p className="mt-3 rounded-xl bg-purple-50 px-3 py-2 text-sm text-purple-800">{kyc.statusReason}</p>
          ) : null}
          {waiting ? (
            <p className="mt-2 text-sm text-zinc-500">We will notify you once your account is approved.</p>
          ) : null}
        </div>

        {loading ? <p className="text-sm text-zinc-500">Loading…</p> : null}
        {error ? <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null}

        <div className="space-y-3">
          {(kyc?.documents || [])
            .filter((d) => d.present || d.required)
            .map((doc) => {
              const badge = BADGE[doc.status] || BADGE.pending
              const Icon = badge.icon
              const needs = doc.status === "rejected" || (doc.required && doc.status === "missing")
              return (
                <div key={doc.key} className="rounded-2xl border border-zinc-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-800">{doc.label}</span>
                    <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-bold ${badge.cls}`}>
                      <Icon className="h-3.5 w-3.5" /> {badge.label}
                    </span>
                  </div>
                  {doc.reason ? <p className="mt-1 text-sm text-rose-700">{doc.reason}</p> : null}
                  {needs && UPLOAD_FIELD[doc.key] ? (
                    <label className="mt-3 flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#00B761] text-sm font-bold text-white">
                      <Upload className="h-4 w-4" />
                      {uploading === doc.key ? "Uploading…" : "Upload new photo"}
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        disabled={Boolean(uploading)}
                        onChange={(e) => upload(doc, e.target.files?.[0])}
                      />
                    </label>
                  ) : null}
                  {needs && doc.key === "bank" ? (
                    <button
                      onClick={() => navigate("/food/delivery/profile/bank")}
                      className="mt-3 h-12 w-full rounded-xl bg-[#00B761] text-sm font-bold text-white"
                    >
                      Update bank details
                    </button>
                  ) : null}
                </div>
              )
            })}
        </div>

        <button onClick={logout} className="mx-auto flex items-center gap-2 text-sm font-semibold text-zinc-500">
          <LogOut className="h-4 w-4" /> Log out
        </button>
      </div>
    </div>
  )
}
