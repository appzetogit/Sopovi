import { useCallback, useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { AlertTriangle, Copy, RefreshCw, Users, X } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";
import { getCurrentUser } from "@store/utils/auth";
import { isSuperAdmin } from "@store/utils/adminRbac";
import AccountKycPanel from "@store/components/admin/AccountKycPanel";

// Phase 7: resellers, their commission, invites and the owner's rules.
// Reseller payouts live on their own page (payout permission): ?tab=payouts.

const errorMessage = (e, fallback) => e?.response?.data?.message || e?.message || fallback;
const rupee = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const day = (d) => (d ? new Date(d).toLocaleDateString() : "—");
const cell = "px-3 py-2";
const input = "rounded-md border border-slate-300 px-2 py-1.5 text-sm";
const btn = "rounded-md px-3 py-1.5 text-sm font-medium";

const STATUS_COLOR = {
  active: "bg-green-100 text-green-700",
  pending: "bg-amber-100 text-amber-700",
  needs_info: "bg-amber-100 text-amber-700",
  draft: "bg-slate-100 text-slate-600",
  suspended: "bg-red-100 text-red-700",
  rejected: "bg-red-100 text-red-700",
  confirmed: "bg-green-100 text-green-700",
  reversed: "bg-red-100 text-red-700",
  requested: "bg-amber-100 text-amber-700",
  checker_pending: "bg-amber-100 text-amber-700",
  approved: "bg-blue-100 text-blue-700",
  paid: "bg-green-100 text-green-700",
};
const Badge = ({ s }) => <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLOR[s] || "bg-slate-100 text-slate-600"}`}>{String(s || "").replace("_", " ")}</span>;

function ResellerList({ onOpen }) {
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const load = useCallback(async () => {
    try {
      const res = await adminAPI.getResellers({ status: status || undefined, search: search || undefined });
      setItems(res?.data?.data?.items || []);
    } catch (e) {
      toast.error(errorMessage(e, "Could not load resellers"));
    }
  }, [status, search]);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <input className={input} placeholder="Name, phone or code" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {["pending", "needs_info", "active", "suspended", "rejected", "draft"].map((s) => (
            <option key={s} value={s}>{s.replace("_", " ")}</option>
          ))}
        </select>
      </div>
      <div className="overflow-x-auto rounded-lg border bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-slate-500">
            <tr>
              <th className={cell}>Reseller</th><th className={cell}>Code</th><th className={cell}>Tier</th><th className={cell}>Status</th>
              <th className={cell}>Orders</th><th className={cell}>Pending</th><th className={cell}>Confirmed</th><th className={cell}>Alerts</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? <tr><td className={cell} colSpan={8}>No resellers yet.</td></tr> : null}
            {items.map((r) => (
              <tr key={r._id} className="border-t hover:bg-slate-50 cursor-pointer" onClick={() => onOpen(r._id)}>
                <td className={cell}><div className="font-medium">{r.name}</div><div className="text-xs text-slate-500">{r.phone}</div></td>
                <td className={cell}>{r.code}</td>
                <td className={cell}>{r.tier}</td>
                <td className={cell}><Badge s={r.accountStatus} /></td>
                <td className={cell}>{r.stats.orders}</td>
                <td className={cell}>{rupee(r.stats.pending)}</td>
                <td className={cell}>{rupee(r.stats.confirmed)}</td>
                <td className={cell}>{r.stats.flagged ? <span className="inline-flex items-center gap-1 text-red-600"><AlertTriangle className="h-4 w-4" />{r.stats.flagged}</span> : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ResellerDetail({ id, tiers, onClose }) {
  const [d, setD] = useState(null);
  const load = useCallback(async () => {
    try {
      const res = await adminAPI.getReseller(id);
      setD(res?.data?.data);
    } catch (e) {
      toast.error(errorMessage(e, "Could not open the reseller"));
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);
  const setTier = async (tier) => {
    try {
      await adminAPI.setResellerTier(id, tier);
      toast.success("Tier changed");
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not change the tier"));
    }
  };
  const r = d?.reseller;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div className="h-full w-full max-w-3xl overflow-y-auto bg-slate-50 p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{r ? `${r.name} · ${r.code}` : "Reseller"}</h2>
          <button onClick={onClose} aria-label="Close"><X className="h-5 w-5" /></button>
        </div>
        {r ? (
          <>
            <div className="grid grid-cols-2 gap-3 rounded-lg bg-white p-4 text-sm md:grid-cols-4">
              <div><p className="text-slate-500">Phone</p><p>{r.phone}</p></div>
              <div><p className="text-slate-500">Joined</p><p>{r.joinedVia} · {day(r.createdAt)}</p></div>
              <div>
                <p className="text-slate-500">Tier</p>
                <select className={input} value={r.tier} onChange={(e) => setTier(e.target.value)}>
                  {tiers.map((t) => <option key={t.key} value={t.key}>{t.label} ({t.rate}%)</option>)}
                </select>
              </div>
              <div><p className="text-slate-500">Available</p><p className="font-semibold">{rupee(d.balance.available)}</p></div>
              <div><p className="text-slate-500">Pending</p><p>{rupee(d.balance.pending)}</p></div>
              <div><p className="text-slate-500">Confirmed</p><p>{rupee(d.balance.confirmed)}</p></div>
              <div><p className="text-slate-500">Paid</p><p>{rupee(d.balance.paid)}</p></div>
              <div><p className="text-slate-500">Reversed</p><p>{rupee(d.balance.reversed)}</p></div>
            </div>
            <div className="rounded-lg bg-white p-4">
              <AccountKycPanel type="resellers" id={id} onChanged={load} />
            </div>
            <div className="rounded-lg bg-white p-4">
              <h3 className="mb-2 font-semibold">Orders</h3>
              <CommissionTable items={d.commissions} onChanged={load} />
            </div>
          </>
        ) : <p>Loading…</p>}
      </div>
    </div>
  );
}

function CommissionTable({ items, onChanged, showReseller = false }) {
  const reverse = async (c) => {
    const reason = window.prompt(`Reverse ${rupee(c.amount)} on ${c.orderCode}? Reason:`);
    if (!reason) return;
    try {
      await adminAPI.reverseResellerCommission(c._id, reason);
      toast.success("Commission reversed");
      onChanged?.();
    } catch (e) {
      toast.error(errorMessage(e, "Could not reverse"));
    }
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-slate-500">
          <tr>
            <th className={cell}>Order</th>{showReseller ? <th className={cell}>Reseller</th> : null}<th className={cell}>Order value</th>
            <th className={cell}>Commission</th><th className={cell}>Status</th><th className={cell}>Date</th><th className={cell} />
          </tr>
        </thead>
        <tbody>
          {(items || []).length === 0 ? <tr><td className={cell} colSpan={7}>Nothing here.</td></tr> : null}
          {(items || []).map((c) => (
            <tr key={c._id} className="border-t">
              <td className={cell}>
                {c.orderCode}
                {c.flagged ? <div className="flex items-center gap-1 text-xs text-red-600"><AlertTriangle className="h-3 w-3" />{c.flagReason}</div> : null}
              </td>
              {showReseller ? <td className={cell}>{c.resellerId?.name} <span className="text-xs text-slate-500">{c.resellerId?.code}</span></td> : null}
              <td className={cell}>{rupee(c.orderAmount)}</td>
              <td className={cell}>{rupee(c.amount)}</td>
              <td className={cell}><Badge s={c.status} />{c.reason ? <div className="text-xs text-slate-500">{c.reason}</div> : null}</td>
              <td className={cell}>{day(c.createdAt)}</td>
              <td className={cell}>
                {["pending", "confirmed"].includes(c.status) ? <button className="text-xs text-red-600 underline" onClick={() => reverse(c)}>Reverse</button> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Commissions() {
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState("");
  const [flagged, setFlagged] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await adminAPI.getResellerCommissions({ status: status || undefined, flagged: flagged ? "true" : undefined });
      setItems(res?.data?.data?.items || []);
    } catch (e) {
      toast.error(errorMessage(e, "Could not load commission"));
    }
  }, [status, flagged]);
  useEffect(() => {
    load();
  }, [load]);
  const settle = async () => {
    try {
      const res = await adminAPI.settleResellerCommissions();
      const d = res?.data?.data || {};
      toast.success(`Confirmed ${d.confirmed || 0}, reversed ${d.reversed || 0}`);
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not update"));
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option>
          {["pending", "confirmed", "reversed", "rejected"].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} /> Fraud alerts only</label>
        <button className={`${btn} border`} onClick={settle}><RefreshCw className="mr-1 inline h-4 w-4" />Check return windows now</button>
      </div>
      <p className="text-xs text-slate-500">Commission is confirmed automatically every hour once an order's return window closes, and reversed on cancel, return or refund.</p>
      <div className="rounded-lg border bg-white p-2"><CommissionTable items={items} onChanged={load} showReseller /></div>
    </div>
  );
}

function Payouts() {
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState("requested");
  const load = useCallback(async () => {
    try {
      const res = await adminAPI.getResellerPayouts({ status: status || undefined });
      setItems(res?.data?.data?.items || []);
    } catch (e) {
      toast.error(errorMessage(e, "Could not load payouts"));
    }
  }, [status]);
  useEffect(() => {
    load();
  }, [load]);
  const act = async (fn, ok) => {
    try {
      await fn();
      toast.success(ok);
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not update the payout"));
    }
  };
  return (
    <div className="space-y-3">
      <select className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">All</option>
        {["requested", "checker_pending", "approved", "paid", "rejected"].map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
      </select>
      <div className="overflow-x-auto rounded-lg border bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-slate-500">
            <tr><th className={cell}>Reseller</th><th className={cell}>Amount</th><th className={cell}>To</th><th className={cell}>Status</th><th className={cell}>Approvals</th><th className={cell}>Requested</th><th className={cell} /></tr>
          </thead>
          <tbody>
            {items.length === 0 ? <tr><td className={cell} colSpan={7}>Nothing here.</td></tr> : null}
            {items.map((p) => (
              <tr key={p._id} className="border-t">
                <td className={cell}>{p.resellerId?.name} <span className="text-xs text-slate-500">{p.resellerId?.code}</span></td>
                <td className={cell}>{rupee(p.amount)}</td>
                <td className={cell} style={{ whiteSpace: "nowrap" }}>
                  {p.method === "upi" ? p.destination?.upiId : `${p.destination?.accountNumber || ""} · ${p.destination?.ifscCode || ""}`}
                </td>
                <td className={cell}><Badge s={p.status} />{p.reference ? <div className="text-xs text-slate-500">UTR {p.reference}</div> : null}{p.reason ? <div className="text-xs text-slate-500">{p.reason}</div> : null}</td>
                <td className={cell}>{(p.approvals || []).map((a) => a.byName).join(", ") || "—"}</td>
                <td className={cell}>{day(p.createdAt)}</td>
                <td className={`${cell} space-x-2 whitespace-nowrap`}>
                  {["requested", "checker_pending"].includes(p.status) ? (
                    <button className={`${btn} bg-emerald-600 text-white`} onClick={() => act(() => adminAPI.approveResellerPayout(p._id), "Approved")}>Approve</button>
                  ) : null}
                  {p.status === "approved" ? (
                    <button className={`${btn} bg-emerald-600 text-white`} onClick={() => { const ref = window.prompt("Bank / UPI reference (UTR):"); if (ref) act(() => adminAPI.markResellerPayoutPaid(p._id, ref), "Marked paid"); }}>Mark paid</button>
                  ) : null}
                  {["requested", "checker_pending", "approved"].includes(p.status) ? (
                    <button className={`${btn} border text-red-600`} onClick={() => { const reason = window.prompt("Reason for rejecting:"); if (reason) act(() => adminAPI.rejectResellerPayout(p._id, reason), "Rejected"); }}>Reject</button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">Payouts above the owner's limit need two different people to approve (the owner's approval alone is enough).</p>
    </div>
  );
}

function Invites({ tiers }) {
  const [items, setItems] = useState([]);
  const [note, setNote] = useState("");
  const [tier, setTier] = useState("");
  const [days, setDays] = useState(14);
  const load = useCallback(async () => {
    try {
      const res = await adminAPI.getResellerInvites();
      setItems(res?.data?.data?.items || []);
    } catch (e) {
      toast.error(errorMessage(e, "Could not load invites"));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const linkOf = (t) => `${window.location.origin}/profile/reseller?invite=${t}`;
  const create = async () => {
    try {
      const res = await adminAPI.createResellerInvite({ note, tier: tier || undefined, days: Number(days) });
      const token = res?.data?.data?.token;
      if (token) {
        await navigator.clipboard?.writeText(linkOf(token)).catch(() => {});
        toast.success("Invite link created and copied");
      }
      setNote("");
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not create the invite"));
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-white p-3">
        <input className={input} placeholder="Who is it for? (note)" value={note} onChange={(e) => setNote(e.target.value)} />
        <select className={input} value={tier} onChange={(e) => setTier(e.target.value)}>
          <option value="">Standard tier</option>
          {tiers.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select>
        <label className="text-sm">Valid for <input type="number" min="1" max="90" className={`${input} w-16`} value={days} onChange={(e) => setDays(e.target.value)} /> days</label>
        <button className={`${btn} bg-emerald-600 text-white`} onClick={create}>Create invite link</button>
      </div>
      <div className="overflow-x-auto rounded-lg border bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-slate-500"><tr><th className={cell}>Note</th><th className={cell}>Tier</th><th className={cell}>By</th><th className={cell}>Expires</th><th className={cell}>Used</th><th className={cell} /></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i._id} className="border-t">
                <td className={cell}>{i.note || "—"}</td><td className={cell}>{i.tier || "standard"}</td><td className={cell}>{i.createdByName}</td>
                <td className={cell}>{day(i.expiresAt)}</td><td className={cell}>{i.usedAt ? day(i.usedAt) : "Not yet"}</td>
                <td className={cell}>{!i.usedAt ? <button aria-label="Copy invite link" onClick={() => navigator.clipboard?.writeText(linkOf(i.token)).then(() => toast.success("Copied"))}><Copy className="h-4 w-4" /></button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Rules({ settings, onSaved, owner }) {
  const [s, setS] = useState(settings);
  useEffect(() => setS(settings), [settings]);
  if (!s) return null;
  const num = (k) => (e) => setS({ ...s, [k]: e.target.value });
  const save = async () => {
    try {
      const body = {
        enabled: s.enabled, signupMode: s.signupMode, defaultRate: Number(s.defaultRate), attributionDays: Number(s.attributionDays),
        minPayout: Number(s.minPayout), payoutCheckerAbove: Number(s.payoutCheckerAbove), fraudRepeatThreshold: Number(s.fraudRepeatThreshold),
        tiers: s.tiers.map((t) => ({ key: t.key, label: t.label, rate: Number(t.rate) })),
        categoryRates: (s.categoryRates || []).map((c) => ({ categoryId: c.categoryId, rate: Number(c.rate) })),
      };
      const res = await adminAPI.updateResellerSettings(body);
      toast.success("Rules saved");
      onSaved(res?.data?.data);
    } catch (e) {
      toast.error(errorMessage(e, "Could not save the rules"));
    }
  };
  const setTier = (i, k, v) => setS({ ...s, tiers: s.tiers.map((t, j) => (j === i ? { ...t, [k]: v } : t)) });
  const setCat = (i, k, v) => setS({ ...s, categoryRates: s.categoryRates.map((c, j) => (j === i ? { ...c, [k]: v } : c)) });
  return (
    <div className="max-w-2xl space-y-4 rounded-lg border bg-white p-4 text-sm">
      {!owner ? <p className="text-amber-700">Only the owner can change these rules.</p> : null}
      <fieldset disabled={!owner} className="space-y-4">
        <label className="flex items-center gap-2"><input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Reseller programme open</label>
        <label className="flex items-center gap-2">Sign-up:
          <select className={input} value={s.signupMode} onChange={(e) => setS({ ...s, signupMode: e.target.value })}>
            <option value="open">Open to every customer</option>
            <option value="invite_only">Referral code or invite link only</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label>Default commission %<input className={`${input} w-full`} type="number" value={s.defaultRate} onChange={num("defaultRate")} /></label>
          <label>Link remembered for (days)<input className={`${input} w-full`} type="number" value={s.attributionDays} onChange={num("attributionDays")} /></label>
          <label>Smallest payout (₹)<input className={`${input} w-full`} type="number" value={s.minPayout} onChange={num("minPayout")} /></label>
          <label>Two approvers above (₹)<input className={`${input} w-full`} type="number" value={s.payoutCheckerAbove} onChange={num("payoutCheckerAbove")} /></label>
          <label>Alert after N orders from one device/address in 7 days<input className={`${input} w-full`} type="number" value={s.fraudRepeatThreshold} onChange={num("fraudRepeatThreshold")} /></label>
        </div>
        <div>
          <p className="mb-1 font-medium">Tiers</p>
          {s.tiers.map((t, i) => (
            <div key={i} className="mb-1 flex gap-2">
              <input className={input} placeholder="key" value={t.key} disabled={t.key === "standard"} onChange={(e) => setTier(i, "key", e.target.value)} />
              <input className={input} placeholder="Label" value={t.label} onChange={(e) => setTier(i, "label", e.target.value)} />
              <input className={`${input} w-20`} type="number" value={t.rate} onChange={(e) => setTier(i, "rate", e.target.value)} />%
              {t.key !== "standard" ? <button type="button" onClick={() => setS({ ...s, tiers: s.tiers.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></button> : null}
            </div>
          ))}
          <button type="button" className="text-emerald-700 underline" onClick={() => setS({ ...s, tiers: [...s.tiers, { key: "", label: "", rate: s.defaultRate }] })}>Add tier</button>
        </div>
        <div>
          <p className="mb-1 font-medium">Category rates <span className="font-normal text-slate-500">(beat the tier rate; a parent category covers its children)</span></p>
          {(s.categoryRates || []).map((c, i) => (
            <div key={i} className="mb-1 flex gap-2">
              <input className={input} placeholder="Category ID" value={c.categoryId} onChange={(e) => setCat(i, "categoryId", e.target.value)} />
              <span className="self-center text-slate-500">{c.categoryName || ""}</span>
              <input className={`${input} w-20`} type="number" value={c.rate} onChange={(e) => setCat(i, "rate", e.target.value)} />%
              <button type="button" onClick={() => setS({ ...s, categoryRates: s.categoryRates.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></button>
            </div>
          ))}
          <button type="button" className="text-emerald-700 underline" onClick={() => setS({ ...s, categoryRates: [...(s.categoryRates || []), { categoryId: "", rate: s.defaultRate }] })}>Add category rate</button>
        </div>
        <button type="button" className={`${btn} bg-emerald-600 text-white`} onClick={save}>Save rules</button>
      </fieldset>
    </div>
  );
}

const TABS = [
  ["list", "Resellers"],
  ["commission", "Commission"],
  ["payouts", "Payouts"],
  ["invites", "Invites"],
  ["rules", "Rules"],
];

export default function Resellers({ initialTab }) {
  const location = useLocation();
  const [tab, setTab] = useState(initialTab || new URLSearchParams(location.search).get("tab") || "list");
  const [open, setOpen] = useState(null);
  const [settings, setSettings] = useState(null);
  const owner = isSuperAdmin(getCurrentUser("admin"));
  useEffect(() => {
    adminAPI.getResellerSettings().then((res) => setSettings(res?.data?.data)).catch(() => {});
  }, []);
  const tiers = settings?.tiers || [{ key: "standard", label: "Standard", rate: 5 }];
  const tabs = initialTab === "payouts" ? TABS.filter(([k]) => k === "payouts") : TABS;
  return (
    <div className="space-y-4 p-4">
      <h1 className="flex items-center gap-2 text-xl font-semibold"><Users className="h-6 w-6 text-emerald-600" /> {initialTab === "payouts" ? "Reseller Payouts" : "Resellers"}</h1>
      {tabs.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {tabs.map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)} className={`${btn} ${tab === k ? "bg-slate-900 text-white" : "bg-white border"}`}>{label}</button>
          ))}
        </div>
      ) : null}
      {tab === "list" ? <ResellerList onOpen={setOpen} /> : null}
      {tab === "commission" ? <Commissions /> : null}
      {tab === "payouts" ? <Payouts /> : null}
      {tab === "invites" ? <Invites tiers={tiers} /> : null}
      {tab === "rules" ? <Rules settings={settings} owner={owner} onSaved={setSettings} /> : null}
      {open ? <ResellerDetail id={open} tiers={tiers} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
