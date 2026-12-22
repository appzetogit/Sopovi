import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, ExternalLink, FileText, History, ShieldCheck, XCircle } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";

// Account status and per-document KYC for one seller or rider.
// type: "sellers" | "riders". The server decides which buttons this admin gets.

const STATUS_STYLE = {
  draft: "bg-slate-100 text-slate-700",
  pending: "bg-amber-50 text-amber-700",
  under_review: "bg-sky-50 text-sky-700",
  on_hold: "bg-orange-50 text-orange-700",
  need_reupload: "bg-purple-50 text-purple-700",
  active: "bg-emerald-50 text-emerald-700",
  suspended: "bg-rose-50 text-rose-700",
  rejected: "bg-rose-50 text-rose-700",
};

const DOC_STYLE = {
  verified: { cls: "text-emerald-700 bg-emerald-50", icon: CheckCircle2, label: "Verified" },
  rejected: { cls: "text-rose-700 bg-rose-50", icon: XCircle, label: "Rejected" },
  pending: { cls: "text-amber-700 bg-amber-50", icon: Clock, label: "Not checked" },
  missing: { cls: "text-slate-500 bg-slate-100", icon: AlertTriangle, label: "Not uploaded" },
};

const ACTION_STYLE = {
  activate: "bg-emerald-600 text-white",
  reactivate: "bg-emerald-600 text-white",
  reject: "bg-rose-600 text-white",
  suspend: "bg-rose-600 text-white",
};

const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "");
const pretty = (s = "") => String(s).replace(/_/g, " ");
const errorMessage = (e, fallback) => e?.response?.data?.message || e?.message || fallback;

export default function AccountKycPanel({ type, id, onChanged }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  // { kind: "doc", doc } or { kind: "action", action }
  const [prompt, setPrompt] = useState(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const res = await adminAPI.getAccountKyc(type, id);
      setData(res?.data?.data || null);
    } catch (e) {
      setData(null);
      if (e?.response?.status !== 403) toast.error(errorMessage(e, "Could not load account status"));
    } finally {
      setLoading(false);
    }
  }, [type, id]);

  useEffect(() => {
    load();
  }, [load]);

  const done = (res, msg) => {
    setData(res?.data?.data || data);
    setPrompt(null);
    setReason("");
    toast.success(res?.data?.message || msg);
    onChanged?.(res?.data?.data);
  };

  const verifyDoc = async (doc) => {
    setBusy(true);
    try {
      done(await adminAPI.reviewKycDocument(type, id, doc.key, "verified"), "Document verified");
    } catch (e) {
      toast.error(errorMessage(e, "Could not verify"));
    } finally {
      setBusy(false);
    }
  };

  const submitPrompt = async () => {
    const text = reason.trim();
    if (prompt.kind === "doc") {
      if (!text) return toast.error("Write what is wrong so the applicant can fix it");
      setBusy(true);
      try {
        done(await adminAPI.reviewKycDocument(type, id, prompt.doc.key, "rejected", text), "Document rejected");
      } catch (e) {
        toast.error(errorMessage(e, "Could not reject"));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (prompt.action.reasonRequired && !text) return toast.error("A reason is required");
    setBusy(true);
    try {
      done(await adminAPI.changeAccountStatus(type, id, prompt.action.key, text), "Status changed");
    } catch (e) {
      toast.error(errorMessage(e, "Could not change status"));
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) return <div className="rounded-xl border border-slate-200 p-4 text-sm text-slate-500">Loading account status…</div>;
  if (!data) return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold text-slate-900 flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-indigo-600" /> Account status & KYC
        </h4>
        <span className={`text-xs font-semibold rounded-full px-3 py-1 ${STATUS_STYLE[data.accountStatus] || STATUS_STYLE.draft}`}>
          {data.statusLabel}
        </span>
      </div>
      {data.preparedBy && (
        <p className="text-xs text-slate-500">
          Prepared by <span className="font-medium text-slate-700">{data.preparedBy.name || "staff"}</span>
          {data.preparedBy.at ? ` · ${when(data.preparedBy.at)}` : ""}
        </p>
      )}
      {data.statusReason && (
        <p className="text-sm text-slate-700 bg-slate-50 rounded-lg px-3 py-2">
          <span className="font-semibold">Reason:</span> {data.statusReason}
        </p>
      )}

      <div className="space-y-2">
        {data.documents.map((doc) => {
          const st = DOC_STYLE[doc.status] || DOC_STYLE.pending;
          const Icon = st.icon;
          return (
            <div key={doc.key} className="rounded-lg border border-slate-200 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-sm text-slate-900 flex items-center gap-2">
                    <FileText className="w-4 h-4 text-slate-400" /> {doc.label}
                    {doc.required ? <span className="text-[10px] uppercase text-rose-600 font-semibold">required</span> : <span className="text-[10px] uppercase text-slate-400">optional</span>}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap gap-x-3">
                    {doc.number && <span>No. {doc.number}</span>}
                    {doc.files?.map((f) => (
                      <a key={f.field} href={f.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-indigo-600 hover:underline">
                        View file <ExternalLink className="w-3 h-3" />
                      </a>
                    ))}
                    {doc.reviewedByName && doc.status !== "pending" && <span>by {doc.reviewedByName} {when(doc.reviewedAt)}</span>}
                  </div>
                  {doc.reason && <div className="text-xs text-rose-700 mt-1">Rejected: {doc.reason}</div>}
                </div>
                <div className="flex items-center gap-2">
                  <span className={`inline-flex items-center gap-1 text-xs font-semibold rounded px-2 py-0.5 ${st.cls}`}>
                    <Icon className="w-3.5 h-3.5" /> {st.label}
                  </span>
                  {data.canReviewDocuments && doc.present && (
                    <>
                      {doc.status !== "verified" && (
                        <button disabled={busy} onClick={() => verifyDoc(doc)} className="text-xs px-2 py-1 rounded border border-emerald-300 text-emerald-700 hover:bg-emerald-50">
                          Verify
                        </button>
                      )}
                      {doc.status !== "rejected" && (
                        <button
                          disabled={busy}
                          onClick={() => {
                            setPrompt({ kind: "doc", doc });
                            setReason("");
                          }}
                          className="text-xs px-2 py-1 rounded border border-rose-300 text-rose-700 hover:bg-rose-50">
                          Reject
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {data.blockers?.length > 0 && (
        <p className="text-xs text-slate-600">
          Can't be activated yet. Still to verify: {data.blockers.map((b) => b.label).join(", ")}.
        </p>
      )}

      {data.actions?.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {data.actions.map((a) => (
            <button
              key={a.key}
              disabled={busy || a.blockedBy?.length > 0}
              title={a.blockedBy?.length ? `Verify first: ${a.blockedBy.join(", ")}` : ""}
              onClick={() => {
                setPrompt({ kind: "action", action: a });
                setReason("");
              }}
              className={`text-sm px-3 py-1.5 rounded-lg border disabled:opacity-40 ${ACTION_STYLE[a.key] || "border-slate-300 text-slate-700 bg-white hover:bg-slate-50"}`}>
              {a.label}
            </button>
          ))}
        </div>
      )}

      {prompt && (
        <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
          <div className="text-sm font-semibold text-slate-900">
            {prompt.kind === "doc" ? `Reject ${prompt.doc.label}` : prompt.action.label}
          </div>
          <textarea
            rows={2}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={
              prompt.kind === "doc"
                ? "What is wrong? The applicant sees this."
                : prompt.action.reasonRequired
                  ? "Reason (required). The applicant sees this."
                  : "Note (optional)"
            }
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
          />
          <div className="flex justify-end gap-2">
            <button onClick={() => setPrompt(null)} className="text-sm px-3 py-1.5 rounded-lg border border-slate-300 bg-white">
              Cancel
            </button>
            <button disabled={busy} onClick={submitPrompt} className="text-sm px-3 py-1.5 rounded-lg bg-slate-900 text-white disabled:opacity-50">
              {busy ? "Saving…" : "Confirm"}
            </button>
          </div>
        </div>
      )}

      {data.history?.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-slate-600 flex items-center gap-1">
            <History className="w-4 h-4" /> Status history ({data.history.length})
          </summary>
          <ol className="mt-2 space-y-1.5 border-l border-slate-200 pl-3">
            {data.history.map((h, i) => (
              <li key={i} className="text-xs text-slate-600">
                <span className="font-medium text-slate-800">{pretty(h.from || "—")} → {pretty(h.to)}</span>
                {" · "}
                {pretty(h.action)} by {h.byName || h.byType} · {when(h.at)}
                {h.reason && <div className="text-slate-500">“{h.reason}”</div>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
