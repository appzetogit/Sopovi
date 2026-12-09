import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, Copy, Share2, IndianRupee, Clock3, CircleCheck, CircleX, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import AnimatedPage from "@store/components/user/AnimatedPage";
import { resellerAPI } from "@store/api";

const STATUS_LABEL = {
  draft: "Details needed",
  pending: "Under review",
  needs_info: "More info needed",
  active: "Active",
  suspended: "Suspended",
  rejected: "Rejected",
};
const COMMISSION = {
  pending: { label: "Pending", className: "bg-amber-100 text-amber-700", icon: Clock3 },
  confirmed: { label: "Confirmed", className: "bg-green-100 text-green-700", icon: CircleCheck },
  reversed: { label: "Reversed", className: "bg-red-100 text-red-700", icon: CircleX },
  rejected: { label: "Not eligible", className: "bg-gray-100 text-gray-600", icon: CircleX },
};
const PAYOUT = {
  requested: "Requested",
  checker_pending: "Awaiting second approval",
  approved: "Approved",
  paid: "Paid",
  rejected: "Rejected",
  cancelled: "Cancelled",
};
const rupee = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const err = (e, fallback) => e?.response?.data?.message || fallback;
const input = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm dark:bg-[#1a1a1a] dark:border-gray-700";

function KycForm({ initial = {}, submitLabel, onSubmit, busy }) {
  const [f, setF] = useState({
    name: initial.name || "",
    panNumber: "",
    nameOnPan: initial.nameOnPan || "",
    accountNumber: "",
    ifscCode: initial.ifscCode || "",
    accountHolderName: initial.accountHolderName || "",
    upiId: initial.upiId || "",
  });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = (e) => {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(f).filter(([, v]) => String(v).trim() !== ""));
    onSubmit(body);
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      {"name" in initial || !initial.id ? (
        <input className={input} placeholder="Your name" value={f.name} onChange={set("name")} />
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <input className={input} placeholder={initial.panNumber || "PAN (ABCDE1234F)"} value={f.panNumber} onChange={set("panNumber")} />
        <input className={input} placeholder="Name on PAN" value={f.nameOnPan} onChange={set("nameOnPan")} />
      </div>
      <p className="text-xs text-gray-500">Where we pay you: a bank account or a UPI ID.</p>
      <div className="grid grid-cols-2 gap-2">
        <input className={input} placeholder={initial.accountNumber || "Account number"} value={f.accountNumber} onChange={set("accountNumber")} />
        <input className={input} placeholder="IFSC" value={f.ifscCode} onChange={set("ifscCode")} />
      </div>
      <input className={input} placeholder="Account holder name" value={f.accountHolderName} onChange={set("accountHolderName")} />
      <input className={input} placeholder="UPI ID (name@bank)" value={f.upiId} onChange={set("upiId")} />
      <button disabled={busy} className="w-full rounded-lg bg-emerald-600 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
        {busy ? "Saving…" : submitLabel}
      </button>
    </form>
  );
}

export default function ResellerPanel() {
  const [params] = useSearchParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("orders");
  const [commissions, setCommissions] = useState([]);
  const [payouts, setPayouts] = useState([]);
  const [amount, setAmount] = useState("");
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await resellerAPI.me();
      const d = res?.data?.data;
      setData(d);
      if (d?.reseller) {
        const [c, p] = await Promise.all([resellerAPI.commissions(), resellerAPI.payouts()]);
        setCommissions(c?.data?.data?.items || []);
        setPayouts(p?.data?.data?.items || []);
      }
    } catch (e) {
      toast.error(err(e, "Could not load your reseller account"));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const signUp = async (body) => {
    setBusy(true);
    try {
      await resellerAPI.signUp({
        ...body,
        referralCode: params.get("join") || undefined,
        inviteToken: params.get("invite") || undefined,
      });
      toast.success("Reseller ID created");
      await load();
    } catch (e) {
      toast.error(err(e, "Could not sign up"));
    } finally {
      setBusy(false);
    }
  };
  const saveKyc = async (body, submit) => {
    setBusy(true);
    try {
      await resellerAPI.update({ ...body, submit });
      toast.success(submit ? "Sent for review" : "Saved");
      setEditing(false);
      await load();
    } catch (e) {
      toast.error(err(e, "Could not save"));
    } finally {
      setBusy(false);
    }
  };
  const requestPayout = async () => {
    setBusy(true);
    try {
      await resellerAPI.requestPayout({ amount: Number(amount) });
      toast.success("Payout requested");
      setAmount("");
      await load();
    } catch (e) {
      toast.error(err(e, "Could not request a payout"));
    } finally {
      setBusy(false);
    }
  };

  const r = data?.reseller;
  const link = r ? `${window.location.origin}/?ref=${r.code}` : "";
  const joinLink = r ? `${window.location.origin}/profile/reseller?join=${r.code}` : "";
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied");
    } catch {
      toast.error("Could not copy");
    }
  };
  const share = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: "Shop with me", url: link });
        return;
      } catch {
        /* closed */
      }
    }
    copy(link);
  };

  return (
    <AnimatedPage className="min-h-screen bg-gray-50 dark:bg-[#121212] pb-24">
      <div className="sticky top-0 z-10 flex items-center gap-3 bg-white dark:bg-[#1a1a1a] px-4 py-3 border-b border-gray-100 dark:border-gray-800">
        <Link to="/profile" aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <h1 className="text-base font-semibold">Resell &amp; Earn</h1>
      </div>

      <div className="mx-auto max-w-2xl space-y-4 p-4">
        {loading ? (
          <p className="text-sm text-gray-500">Loading…</p>
        ) : !r ? (
          <div className="rounded-xl bg-white dark:bg-[#1a1a1a] p-4 space-y-3">
            <h2 className="font-semibold">Become a reseller</h2>
            {!data?.program?.enabled ? (
              <p className="text-sm text-gray-600">The reseller programme is closed right now.</p>
            ) : (
              <>
                <p className="text-sm text-gray-600">
                  Share products with your links. Earn up to {data.program.defaultRate}% on orders placed within{" "}
                  {data.program.attributionDays} days of someone opening your link, once the return window is over.
                </p>
                {data.program.signupMode === "invite_only" && !params.get("join") && !params.get("invite") ? (
                  <p className="text-sm text-amber-700">Joining needs a reseller's referral link or an invite link.</p>
                ) : null}
                <KycForm submitLabel="Create my reseller ID" onSubmit={signUp} busy={busy} />
              </>
            )}
          </div>
        ) : (
          <>
            <div className="rounded-xl bg-white dark:bg-[#1a1a1a] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-gray-500">Your code</p>
                  <p className="text-lg font-bold tracking-wide">{r.code}</p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${r.accountStatus === "active" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"}`}>
                  {STATUS_LABEL[r.accountStatus] || r.accountStatus}
                </span>
              </div>
              <p className="text-xs text-gray-500">
                {data.program.tierLabel} tier · {data.program.tierRate ?? data.program.defaultRate}% commission
              </p>
              {r.statusReason ? <p className="text-sm text-red-600">{r.statusReason}</p> : null}
            </div>

            {r.accountStatus !== "active" || editing ? (
              <div className="rounded-xl bg-white dark:bg-[#1a1a1a] p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-emerald-600" />
                  <h2 className="font-semibold">PAN and payout details</h2>
                </div>
                {(data.kyc?.documents || []).map((d) => (
                  <p key={d.key} className="text-sm">
                    {d.label}: <span className="font-medium">{d.status}</span>
                    {d.reason ? <span className="text-red-600"> — {d.reason}</span> : null}
                  </p>
                ))}
                <KycForm
                  initial={{ ...r, id: r.id }}
                  submitLabel={r.accountStatus === "draft" ? "Send for review" : "Save details"}
                  onSubmit={(body) => saveKyc(body, r.accountStatus === "draft")}
                  busy={busy}
                />
              </div>
            ) : (
              <button onClick={() => setEditing(true)} className="text-sm text-emerald-700 underline">
                Change PAN or payout details
              </button>
            )}

            {r.accountStatus === "active" ? (
              <>
                <div className="rounded-xl bg-white dark:bg-[#1a1a1a] p-4 space-y-3">
                  <h2 className="font-semibold">Share</h2>
                  <p className="text-xs text-gray-500">
                    Orders within {data.program.attributionDays} days of opening your link count for you. Add{" "}
                    <code>?ref={r.code}</code> to any product link.
                  </p>
                  <div className="flex gap-2">
                    <input readOnly value={link} className={input} />
                    <button onClick={() => copy(link)} className="rounded-lg border px-3" aria-label="Copy link">
                      <Copy className="h-4 w-4" />
                    </button>
                    <button onClick={share} className="rounded-lg bg-emerald-600 px-3 text-white" aria-label="Share link">
                      <Share2 className="h-4 w-4" />
                    </button>
                  </div>
                  <button onClick={() => copy(joinLink)} className="text-xs text-emerald-700 underline">
                    Copy a link that invites others to become resellers
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {[
                    ["Pending", data.balance.pending],
                    ["Available", data.balance.available],
                    ["Paid", data.balance.paid],
                  ].map(([label, v]) => (
                    <div key={label} className="rounded-xl bg-white dark:bg-[#1a1a1a] p-3 text-center">
                      <p className="text-xs text-gray-500">{label}</p>
                      <p className="font-bold">{rupee(v)}</p>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-gray-500">
                  Pending commission is confirmed once the order's return window is over. Returns, refunds and cancellations reverse it.
                </p>

                <div className="rounded-xl bg-white dark:bg-[#1a1a1a] p-4 space-y-2">
                  <h2 className="font-semibold">Withdraw</h2>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <IndianRupee className="absolute left-2 top-2.5 h-4 w-4 text-gray-400" />
                      <input type="number" min="0" className={`${input} pl-7`} placeholder={`Min ${data.program.minPayout}`} value={amount} onChange={(e) => setAmount(e.target.value)} />
                    </div>
                    <button disabled={busy || !amount} onClick={requestPayout} className="rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white disabled:opacity-60">
                      Request
                    </button>
                  </div>
                </div>
              </>
            ) : null}

            <div className="flex gap-2">
              {[
                ["orders", "Orders & commission"],
                ["payouts", "Payouts"],
              ].map(([k, label]) => (
                <button key={k} onClick={() => setTab(k)} className={`rounded-full px-3 py-1.5 text-sm ${tab === k ? "bg-gray-900 text-white" : "bg-white dark:bg-[#1a1a1a]"}`}>
                  {label}
                </button>
              ))}
            </div>
            {tab === "orders" ? (
              <div className="space-y-2">
                {commissions.length === 0 ? <p className="text-sm text-gray-500">No orders through your links yet.</p> : null}
                {commissions.map((c) => {
                  const m = COMMISSION[c.status] || COMMISSION.pending;
                  const Icon = m.icon;
                  return (
                    <div key={c._id} className="flex items-center justify-between rounded-xl bg-white dark:bg-[#1a1a1a] p-3">
                      <div>
                        <p className="text-sm font-medium">{c.orderCode}</p>
                        <p className="text-xs text-gray-500">
                          Order {rupee(c.orderAmount)} · {new Date(c.createdAt).toLocaleDateString()}
                          {c.reason ? ` · ${c.reason}` : ""}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold">{rupee(c.amount)}</p>
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${m.className}`}>
                          <Icon className="h-3 w-3" /> {m.label}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2">
                {payouts.length === 0 ? <p className="text-sm text-gray-500">No payouts yet.</p> : null}
                {payouts.map((p) => (
                  <div key={p._id} className="flex items-center justify-between rounded-xl bg-white dark:bg-[#1a1a1a] p-3">
                    <div>
                      <p className="text-sm font-medium">{rupee(p.amount)} by {p.method === "upi" ? "UPI" : "bank"}</p>
                      <p className="text-xs text-gray-500">
                        {new Date(p.createdAt).toLocaleDateString()}
                        {p.reference ? ` · Ref ${p.reference}` : ""}
                        {p.reason ? ` · ${p.reason}` : ""}
                      </p>
                    </div>
                    <span className="text-xs font-semibold">{PAYOUT[p.status] || p.status}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </AnimatedPage>
  );
}
