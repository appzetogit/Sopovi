import { useCallback, useEffect, useState } from "react";
import { AlertCircle, ClipboardCheck, Clock, RefreshCw, Settings2, X } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";
import { getCurrentUser } from "@store/utils/auth";
import { isSuperAdmin } from "@store/utils/adminRbac";
import AccountKycPanel from "@store/components/admin/AccountKycPanel";

// Maker-checker approval queue: IDs waiting for me, ones I sent, ones sent back to me.

const TABS = [
  { key: "waiting", label: "Waiting for me" },
  { key: "sent", label: "Sent by me" },
  { key: "returned", label: "Returned to me" },
];
const TYPE_LABEL = { seller: "Store", rider: "Delivery partner", staff: "Staff ID", reseller: "Reseller" };
const KYC_TYPE = { seller: "sellers", rider: "riders", reseller: "resellers" };

const errorMessage = (e, fallback) => e?.response?.data?.message || e?.message || fallback;
const age = (h) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`);

export default function ApprovalQueue() {
  const isOwner = isSuperAdmin(getCurrentUser("admin"));
  const [box, setBox] = useState("waiting");
  const [data, setData] = useState({ items: [], slaHours: 24 });
  const [counts, setCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [openItem, setOpenItem] = useState(null);
  const [showRules, setShowRules] = useState(false);
  const [rules, setRules] = useState(null);
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [q, c] = await Promise.all([adminAPI.getApprovalQueue(box), adminAPI.getApprovalCounts()]);
      setData(q?.data?.data || { items: [] });
      setCounts(c?.data?.data || {});
    } catch (e) {
      toast.error(errorMessage(e, "Could not load the approval queue"));
    } finally {
      setLoading(false);
    }
  }, [box]);

  useEffect(() => {
    load();
  }, [load]);

  const openRules = async () => {
    setShowRules(true);
    try {
      const res = await adminAPI.getMakerCheckerSettings();
      setRules(res?.data?.data || null);
    } catch (e) {
      toast.error(errorMessage(e, "Could not load the rules"));
    }
  };

  const saveRules = async () => {
    try {
      const res = await adminAPI.updateMakerCheckerSettings({
        seller: rules.seller,
        staff: rules.staff,
        rider: rules.rider,
        reseller: rules.reseller,
        slaHours: Number(rules.slaHours),
      });
      setRules(res?.data?.data);
      toast.success("Rules saved");
      setShowRules(false);
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not save"));
    }
  };

  const staffAction = async (item, action) => {
    let reason = "";
    if (action === "return") {
      reason = window.prompt(`What should be fixed in ${item.name}'s staff ID?`) || "";
      if (!reason.trim()) return;
    }
    setBusyId(item.id);
    try {
      if (action === "approve") await adminAPI.approveStaff(item.id);
      else if (action === "return") await adminAPI.returnStaff(item.id, reason);
      else await adminAPI.resubmitStaff(item.id);
      toast.success(action === "approve" ? "Staff ID approved" : action === "return" ? "Sent back" : "Sent for approval again");
      load();
    } catch (e) {
      toast.error(errorMessage(e, "Could not update"));
    } finally {
      setBusyId("");
    }
  };

  const countFor = (key) => counts[key] ?? 0;

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ClipboardCheck className="w-6 h-6 text-indigo-600" /> Approval Queue
          </h1>
          <p className="text-sm text-slate-600 mt-1 max-w-3xl">
            Stores, delivery partners and staff IDs waiting for a decision. Whoever prepared an ID can't approve it;
            a second person does. Review target: {data.slaHours} hours.
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="inline-flex items-center gap-2 px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
            <RefreshCw className="w-4 h-4" /> Refresh
          </button>
          {isOwner && (
            <button onClick={openRules} className="inline-flex items-center gap-2 px-3 py-2 bg-slate-900 text-white rounded-lg text-sm">
              <Settings2 className="w-4 h-4" /> Rules
            </button>
          )}
        </div>
      </div>

      {showRules && rules && (
        <div className="bg-white border border-indigo-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-slate-900">Maker-checker rules</h2>
            <button onClick={() => setShowRules(false)}>
              <X className="w-4 h-4 text-slate-500" />
            </button>
          </div>
          <p className="text-sm text-slate-600">When a rule is on, the person who prepared an ID can't approve it. The owner is never blocked.</p>
          {[
            ["seller", "Stores (sellers)"],
            ["staff", "Staff IDs"],
            ["rider", "Delivery partners"],
            ["reseller", "Resellers"],
          ].map(([key, label]) => (
            <label key={key} className="flex items-center gap-3 text-sm">
              <input type="checkbox" checked={Boolean(rules[key])} onChange={(e) => setRules({ ...rules, [key]: e.target.checked })} />
              Second person must approve: <span className="font-medium">{label}</span>
            </label>
          ))}
          <label className="flex items-center gap-3 text-sm">
            Review target (hours)
            <input
              type="number"
              min={1}
              max={720}
              value={rules.slaHours}
              onChange={(e) => setRules({ ...rules, slaHours: e.target.value })}
              className="border border-slate-300 rounded-lg px-2 py-1 w-24"
            />
          </label>
          <div className="flex justify-end">
            <button onClick={saveRules} className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm">
              Save rules
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setBox(t.key)}
            className={`px-4 py-2 rounded-lg text-sm border ${box === t.key ? "bg-slate-900 text-white border-slate-900" : "bg-white border-slate-300 text-slate-700"}`}>
            {t.label} <span className="ml-1 opacity-70">({countFor(t.key)})</span>
            {t.key === "waiting" && counts.overdue > 0 && (
              <span className="ml-2 rounded-full bg-rose-600 text-white text-[11px] px-1.5">{counts.overdue} overdue</span>
            )}
          </button>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
            <tr>
              <th className="text-left px-3 py-2">ID</th>
              <th className="text-left px-3 py-2">Type</th>
              <th className="text-left px-3 py-2">Status</th>
              <th className="text-left px-3 py-2">Prepared by</th>
              <th className="text-left px-3 py-2">Waiting</th>
              <th className="text-right px-3 py-2">Action</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                  Loading…
                </td>
              </tr>
            )}
            {!loading && !data.items.length && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                  Nothing here.
                </td>
              </tr>
            )}
            {!loading &&
              data.items.map((item) => (
                <tr key={`${item.type}-${item.id}`} className="border-t border-slate-100 align-top">
                  <td className="px-3 py-2">
                    <div className="font-medium text-slate-900">{item.name || "—"}</div>
                    {item.roleName && <div className="text-xs text-slate-500">{item.roleName}</div>}
                    {item.reason && <div className="text-xs text-rose-700 mt-0.5">“{item.reason}”</div>}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{TYPE_LABEL[item.type]}</td>
                  <td className="px-3 py-2">
                    <span className="text-xs font-semibold rounded px-2 py-0.5 bg-slate-100 text-slate-700">
                      {item.notSubmitted ? "Draft – not submitted" : item.statusLabel}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{item.preparedByName || "—"}</td>
                  <td className="px-3 py-2">
                    <span className={`inline-flex items-center gap-1 text-xs ${item.overdue ? "text-rose-700 font-semibold" : "text-slate-600"}`}>
                      {item.overdue ? <AlertCircle className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                      {age(item.ageHours)}
                      {item.overdue ? " · over target" : ""}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {item.type !== "staff" && (
                      <button onClick={() => setOpenItem(item)} className="px-3 py-1 rounded-lg border border-slate-300 text-xs">
                        Open
                      </button>
                    )}
                    {item.type === "staff" && box === "waiting" && (
                      <>
                        <button
                          disabled={busyId === item.id}
                          onClick={() => staffAction(item, "approve")}
                          className="px-3 py-1 rounded-lg bg-emerald-600 text-white text-xs mr-2">
                          Approve
                        </button>
                        <button
                          disabled={busyId === item.id}
                          onClick={() => staffAction(item, "return")}
                          className="px-3 py-1 rounded-lg border border-slate-300 text-xs">
                          Send back
                        </button>
                      </>
                    )}
                    {item.type === "staff" && box === "returned" && (
                      <button
                        disabled={busyId === item.id}
                        onClick={() => staffAction(item, "resubmit")}
                        className="px-3 py-1 rounded-lg bg-indigo-600 text-white text-xs">
                        Send again
                      </button>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {openItem && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center p-4 overflow-y-auto" onClick={() => setOpenItem(null)}>
          <div className="bg-white rounded-xl w-full max-w-2xl mt-10 p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-slate-900">
                {TYPE_LABEL[openItem.type]}: {openItem.name}
              </h2>
              <button onClick={() => setOpenItem(null)}>
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <AccountKycPanel type={KYC_TYPE[openItem.type]} id={openItem.id} onChanged={() => load()} />
          </div>
        </div>
      )}
    </div>
  );
}
