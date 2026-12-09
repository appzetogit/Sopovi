import { isValidAadhaar } from "@store/utils/aadhaar"
import { useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { AlertTriangle, CheckCircle2, Clock3, ShieldCheck, Upload, XCircle } from "lucide-react"
import { Button } from "@store/components/ui/button"
import { useCompanyName } from "@store/hooks/useCompanyName"
import { sellerAPI } from "@store/api"
import {
  clearSellerPendingPhone,
  getModuleToken,
  getSellerPendingPhone,
} from "@store/utils/auth"

// Documents the seller can upload again from here, and the profile field each one is saved to.
const UPLOAD_FIELD = {
  aadhaar: [["aadhaarFrontImage", "Upload front photo"], ["aadhaarBackImage", "Upload back photo"]],
  pan: [["panImage", "Upload new photo"]],
  gst: [["gstImage", "Upload new photo"]],
  fssai: [["fssaiImage", "Upload new photo"]],
}

const DOC_BADGE = {
  verified: { cls: "text-emerald-700 bg-emerald-50", icon: CheckCircle2, label: "Verified" },
  rejected: { cls: "text-rose-700 bg-rose-50", icon: XCircle, label: "Upload again" },
  pending: { cls: "text-amber-700 bg-amber-50", icon: Clock3, label: "Being checked" },
  missing: { cls: "text-slate-500 bg-slate-100", icon: AlertTriangle, label: "Not uploaded" },
}

const HEADLINE = {
  need_reupload: { tag: "Action needed", title: "Please upload some documents again", tone: "purple" },
  on_hold: { tag: "On hold", title: "Your application is on hold", tone: "orange" },
  under_review: { tag: "Under review", title: "We are checking your documents", tone: "amber" },
}

export default function VerificationPending() {
  const companyName = useCompanyName()
  const navigate = useNavigate()
  const location = useLocation()
  const [checkingStatus, setCheckingStatus] = useState(true)
  const [kyc, setKyc] = useState(null)
  const [uploading, setUploading] = useState("")
  const [refreshKey, setRefreshKey] = useState(0)

  const [aadhaarNo, setAadhaarNo] = useState("")
  const saveAadhaarNumber = async () => {
    if (!isValidAadhaar(aadhaarNo)) {
      alert("Aadhaar number is not valid. Check the 12 digits.")
      return
    }
    setUploading("aadhaarNumber")
    try {
      await sellerAPI.updateProfile({ aadhaarNumber: aadhaarNo })
      setAadhaarNo("")
      setRefreshKey((k) => k + 1)
    } catch (e) {
      alert(e?.response?.data?.message || e?.message || "Could not save, please try again")
    } finally {
      setUploading("")
    }
  }

  const uploadAgain = async (doc, field, file) => {
    if (!file) return
    setUploading(field)
    try {
      const form = new FormData()
      form.append("file", file)
      form.append("folder", doc.key)
      const up = await sellerAPI.uploadAttachment(form)
      const url = up?.data?.data?.url || up?.data?.url
      if (!url) throw new Error("Upload failed")
      await sellerAPI.updateProfile({ [field]: url })
      setRefreshKey((k) => k + 1)
    } catch (e) {
      alert(e?.response?.data?.message || e?.message || "Upload failed, please try again")
    } finally {
      setUploading("")
    }
  }

  const pendingPhone = useMemo(() => {
    return (
      location.state?.phone ||
      getSellerPendingPhone() ||
      ""
    )
  }, [location.state?.phone])

  useEffect(() => {
    let cancelled = false

    const checkApprovalStatus = async () => {
      const token = getModuleToken("seller")
      if (!token) {
        if (!cancelled) setCheckingStatus(false)
        return
      }

      try {
        const response = await sellerAPI.getCurrentSeller()
        const seller =
          response?.data?.data?.seller ||
          response?.data?.seller ||
          response?.data?.data?.user ||
          response?.data?.user

        if (cancelled) return

        if (String(seller?.status || "").toLowerCase() === "approved") {
          clearSellerPendingPhone()
          navigate("/seller", { replace: true })
          return
        }
        try {
          const k = await sellerAPI.getKyc()
          if (!cancelled) setKyc(k?.data?.data || null)
        } catch (_) {
          // Older accounts or a network error: keep the generic screen.
        }
      } catch (_) {
        // Keep the pending screen visible if the status check fails.
      } finally {
        if (!cancelled) setCheckingStatus(false)
      }
    }

    checkApprovalStatus()

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        checkApprovalStatus()
      }
    }

    window.addEventListener("focus", handleVisibilityOrFocus)
    document.addEventListener("visibilitychange", handleVisibilityOrFocus)

    return () => {
      cancelled = true
      window.removeEventListener("focus", handleVisibilityOrFocus)
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus)
    }
  }, [navigate, refreshKey])

  return (
    <div className="min-h-screen bg-[#f8fafc] px-6 py-10">
      <div className="mx-auto flex min-h-[calc(100vh-80px)] max-w-md flex-col justify-center">
        <div className="rounded-[28px] border border-slate-200 bg-white p-8 shadow-[0_24px_70px_rgba(15,23,42,0.08)]">
          <div className="mb-6 flex items-center justify-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 text-amber-600">
              <Clock3 className="h-8 w-8" />
            </div>
          </div>

          <div className="mb-6 text-center">
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.32em] text-amber-600">
              {HEADLINE[kyc?.accountStatus]?.tag || "Verification Pending"}
            </p>
            <h1 className="text-3xl font-extrabold text-slate-950">
              {HEADLINE[kyc?.accountStatus]?.title || "Your seller is under review"}
            </h1>
            {kyc?.statusReason ? (
              <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">{kyc.statusReason}</p>
            ) : null}
            <p className="mt-3 text-sm leading-6 text-slate-600">
              {companyName} received your onboarding details successfully. Our team will verify your seller and activate your dashboard once approval is complete.
            </p>
            {checkingStatus ? (
              <p className="mt-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-400">
                Checking latest approval status...
              </p>
            ) : null}
          </div>

          {kyc?.documents?.length ? (
            <div className="mb-6 space-y-2">
              <p className="text-sm font-semibold text-slate-900">Your documents</p>
              {kyc.documents.filter((d) => d.present || d.required).map((doc) => {
                const badge = DOC_BADGE[doc.status] || DOC_BADGE.pending
                const Icon = badge.icon
                const canUpload = doc.status === "rejected" || (doc.required && doc.status === "missing")
                return (
                  <div key={doc.key} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-800">{doc.label}</span>
                      <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold ${badge.cls}`}>
                        <Icon className="h-3.5 w-3.5" /> {badge.label}
                      </span>
                    </div>
                    {doc.reason ? <p className="mt-1 text-xs text-rose-700">{doc.reason}</p> : null}
                    {canUpload && doc.key === "aadhaar" && doc.status === "missing" ? (
                      <div className="mt-2 flex gap-2">
                        <input
                          value={aadhaarNo.replace(/(\d{4})(?=\d)/g, "$1 ")}
                          onChange={(e) => setAadhaarNo(e.target.value.replace(/\D/g, "").slice(0, 12))}
                          inputMode="numeric"
                          placeholder="Aadhaar number"
                          className="flex-1 rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
                        />
                        <button
                          className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                          disabled={Boolean(uploading) || aadhaarNo.length !== 12}
                          onClick={saveAadhaarNumber}
                        >
                          {uploading === "aadhaarNumber" ? "Saving…" : "Save"}
                        </button>
                      </div>
                    ) : null}
                    {canUpload && UPLOAD_FIELD[doc.key] ? (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {UPLOAD_FIELD[doc.key].map(([field, text]) => (
                          <label key={field} className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white">
                            <Upload className="h-3.5 w-3.5" />
                            {uploading === field ? "Uploading…" : text}
                            <input
                              type="file"
                              accept="image/*,application/pdf"
                              className="hidden"
                              disabled={Boolean(uploading)}
                              onChange={(e) => uploadAgain(doc, field, e.target.files?.[0])}
                            />
                          </label>
                        ))}
                      </div>
                    ) : null}
                    {canUpload && doc.key === "bank" ? (
                      <button
                        className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white"
                        onClick={() => navigate("/seller/update-bank-details")}
                      >
                        Update bank details
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}

          <div className="mb-6 rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-start gap-3">
              <ShieldCheck className="mt-0.5 h-5 w-5 text-emerald-600" />
              <div className="text-sm text-slate-700">
                <p className="font-semibold text-slate-900">What happens next</p>
                <p className="mt-1">We will notify you once the verification is approved.</p>
                {pendingPhone ? (
                  <p className="mt-2 text-slate-500">
                    Registered phone: <span className="font-medium text-slate-700">{pendingPhone}</span>
                  </p>
                ) : null}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <Button
              className="h-12 w-full rounded-xl bg-blue-600 text-base font-semibold hover:bg-blue-700"
              onClick={() => {
                clearSellerPendingPhone()
                navigate("/seller/login", { replace: true })
              }}
            >
              Back to login
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
