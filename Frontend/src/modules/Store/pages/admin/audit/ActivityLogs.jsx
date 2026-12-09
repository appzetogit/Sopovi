import { Fragment, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Download, History, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";

const SCOPE_LABELS = {
  all: "You can see every entry.",
  team: "You can see your own actions and those of people who report to you.",
  own: "You can see your own actions only.",
  module: "You can see your own actions and actions in the sections you manage.",
};

const OUTCOME_STYLE = {
  success: "bg-emerald-50 text-emerald-700",
  failure: "bg-amber-50 text-amber-700",
  denied: "bg-rose-50 text-rose-700",
};

const emptyFilters = () => ({
  actorId: "",
  action: "",
  section: "",
  targetType: "",
  outcome: "",
  zoneId: "",
  from: "",
  to: "",
  q: "",
});

const errorMessage = (e, fallback) => e?.response?.data?.message || e?.message || fallback;
const pretty = (s = "") => String(s).replace(/[._]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const when = (d) =>
  new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const cleanParams = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== "" && v != null));

/** Readable value for the before/after table. */
const show = (v) => {
  if (v === undefined) return "—";
  if (v === null) return "null";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

function ChangeTable({ entry }) {
  const before = entry.before && typeof entry.before === "object" ? entry.before : {};
  const after = entry.after && typeof entry.after === "object" ? entry.after : {};
  const keys = entry.changes?.length ? entry.changes : [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (!keys.length) return <p className="text-xs text-slate-500">No field changes recorded.</p>;
  return (
    <table className="w-full text-xs border border-slate-200 rounded">
      <thead className="bg-slate-100 text-slate-600">
        <tr>
          <th className="text-left px-2 py-1 w-48">Field</th>
          <th className="text-left px-2 py-1">Before</th>
          <th className="text-left px-2 py-1">After</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => (
          <tr key={k} className="border-t border-slate-200 align-top">
            <td className="px-2 py-1 font-medium text-slate-700">{k}</td>
            <td className="px-2 py-1 text-rose-700 break-all">{show(before[k])}</td>
            <td className="px-2 py-1 text-emerald-700 break-all">{show(after[k])}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function ActivityLogs() {
  const [filters, setFilters] = useState(emptyFilters());
  const [applied, setApplied] = useState(emptyFilters());
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ items: [], pagination: { page: 1, pages: 1, total: 0 }, scope: "" });
  const [facets, setFacets] = useState({ actions: [], sections: [], targetTypes: [], actors: [] });
  const [zones, setZones] = useState([]);
  const [open, setOpen] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    adminAPI
      .getAuditLogFacets()
      .then((res) => setFacets({ actions: [], sections: [], targetTypes: [], actors: [], ...(res?.data?.data || {}) }))
      .catch(() => {});
    adminAPI
      .getZones()
      .then((res) => {
        const d = res?.data?.data;
        setZones(d?.zones || d?.items || (Array.isArray(d) ? d : []));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    adminAPI
      .getAuditLogs({ ...cleanParams(applied), page, limit: 25 })
      .then((res) => {
        if (!cancelled) setData(res?.data?.data || { items: [], pagination: { page: 1, pages: 1, total: 0 } });
      })
      .catch((e) => !cancelled && toast.error(errorMessage(e, "Could not load the activity log")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [applied, page]);

  const set = (key) => (e) => setFilters((f) => ({ ...f, [key]: e.target.value }));
  const apply = (e) => {
    e?.preventDefault();
    setPage(1);
    setOpen(null);
    setApplied({ ...filters });
  };
  const reset = () => {
    setFilters(emptyFilters());
    setApplied(emptyFilters());
    setPage(1);
  };

  const exportExcel = async () => {
    setExporting(true);
    try {
      const res = await adminAPI.exportAuditLogs(cleanParams(applied));
      const url = URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement("a");
      a.href = url;
      a.download = `activity-log-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      if (res.headers?.["x-truncated"]) toast.info("Only the latest 20,000 entries were exported. Narrow the filters for the rest.");
    } catch (e) {
      toast.error(e?.response?.status === 403 ? "You don't have permission to export the activity log" : "Export failed");
    } finally {
      setExporting(false);
    }
  };

  const { items, pagination } = data;
  const input = "border border-slate-300 rounded-lg px-3 py-2 text-sm w-full bg-white";

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <History className="w-6 h-6 text-indigo-600" /> Activity Log
          </h1>
          <p className="text-sm text-slate-600 mt-1 max-w-3xl">
            Every change made by admin staff: who did it, what changed, and why. Entries cannot be edited or deleted by
            anyone. {SCOPE_LABELS[data.scope] || ""}
          </p>
        </div>
        <button
          onClick={exportExcel}
          disabled={exporting}
          className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 text-white rounded-lg text-sm disabled:opacity-60">
          <Download className="w-4 h-4" /> {exporting ? "Exporting..." : "Export to Excel"}
        </button>
      </div>

      <form onSubmit={apply} className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <label className="block xl:col-span-2">
          <span className="text-xs font-semibold text-slate-600">Search</span>
          <div className="relative mt-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input className={`${input} pl-9`} placeholder="Target name, ID, officer or reason" value={filters.q} onChange={set("q")} />
          </div>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Person</span>
          <select className={`${input} mt-1`} value={filters.actorId} onChange={set("actorId")}>
            <option value="">Anyone</option>
            {facets.actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name || a.email}
                {a.roleName ? ` (${a.roleName})` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Action</span>
          <select className={`${input} mt-1`} value={filters.action} onChange={set("action")}>
            <option value="">Any action</option>
            {facets.actions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Target</span>
          <select className={`${input} mt-1`} value={filters.targetType} onChange={set("targetType")}>
            <option value="">Any target</option>
            {facets.targetTypes.map((t) => (
              <option key={t} value={t}>
                {pretty(t)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Section</span>
          <select className={`${input} mt-1`} value={filters.section} onChange={set("section")}>
            <option value="">Any section</option>
            {facets.sections.map((s) => (
              <option key={s} value={s}>
                {pretty(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Zone</span>
          <select className={`${input} mt-1`} value={filters.zoneId} onChange={set("zoneId")}>
            <option value="">Any zone</option>
            {zones.map((z) => (
              <option key={z._id} value={z._id}>
                {z.name || z.zoneName || z._id}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Outcome</span>
          <select className={`${input} mt-1`} value={filters.outcome} onChange={set("outcome")}>
            <option value="">Any</option>
            <option value="success">Success</option>
            <option value="failure">Failed</option>
            <option value="denied">Denied</option>
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">From</span>
          <input type="date" className={`${input} mt-1`} value={filters.from} onChange={set("from")} />
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">To</span>
          <input type="date" className={`${input} mt-1`} value={filters.to} onChange={set("to")} />
        </label>
        <div className="flex items-end gap-2 md:col-span-3 xl:col-span-5 justify-end">
          <button type="button" onClick={reset} className="inline-flex items-center gap-1 px-4 py-2 border border-slate-300 rounded-lg text-sm">
            <RefreshCw className="w-4 h-4" /> Reset
          </button>
          <button type="submit" className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm">
            Apply filters
          </button>
        </div>
      </form>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
            <tr>
              <th className="w-8" />
              <th className="text-left px-3 py-2">Time</th>
              <th className="text-left px-3 py-2">Person</th>
              <th className="text-left px-3 py-2">Action</th>
              <th className="text-left px-3 py-2">Target</th>
              <th className="text-left px-3 py-2">Reason</th>
              <th className="text-left px-3 py-2">Outcome</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  Loading...
                </td>
              </tr>
            )}
            {!loading && !items.length && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  No activity matches these filters.
                </td>
              </tr>
            )}
            {!loading &&
              items.map((e) => (
                <Fragment key={e._id}>
                  <tr
                    className="border-t border-slate-100 hover:bg-slate-50 cursor-pointer align-top"
                    onClick={() => setOpen(open === e._id ? null : e._id)}>
                    <td className="px-2 py-2 text-slate-400">
                      {open === e._id ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-600">{when(e.createdAt)}</td>
                    <td className="px-3 py-2">
                      <div className="font-medium text-slate-900">{e.actor?.name || (e.actor?.type === "system" ? "System" : "Unknown")}</div>
                      <div className="text-xs text-slate-500">{e.actor?.roleName || e.actor?.email || ""}</div>
                    </td>
                    <td className="px-3 py-2">
                      <code className="text-xs bg-slate-100 rounded px-1.5 py-0.5">{e.action}</code>
                      {e.section && <div className="text-xs text-slate-500 mt-1">{pretty(e.section)}</div>}
                    </td>
                    <td className="px-3 py-2">
                      <div className="text-slate-900">{e.target?.label || e.target?.id || "—"}</div>
                      {e.target?.type && <div className="text-xs text-slate-500">{pretty(e.target.type)}</div>}
                    </td>
                    <td className="px-3 py-2 text-slate-700 max-w-xs">{e.reason || e.message || "—"}</td>
                    <td className="px-3 py-2">
                      <span className={`text-xs font-semibold rounded px-2 py-0.5 ${OUTCOME_STYLE[e.outcome] || "bg-slate-100 text-slate-600"}`}>
                        {pretty(e.outcome || "success")}
                      </span>
                    </td>
                  </tr>
                  {open === e._id && (
                    <tr className="bg-slate-50/60">
                      <td />
                      <td colSpan={6} className="px-3 py-3 space-y-3">
                        <ChangeTable entry={e} />
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1 text-xs text-slate-600">
                          <div>
                            <span className="font-semibold">Officer:</span> {e.actor?.email || "—"} {e.actor?.id ? `(ID ${e.actor.id})` : ""}
                          </div>
                          <div>
                            <span className="font-semibold">Target ID:</span> {e.target?.id || "—"}
                          </div>
                          <div>
                            <span className="font-semibold">IP:</span> {e.ip || "—"}
                          </div>
                          <div className="break-all">
                            <span className="font-semibold">Device:</span> {e.userAgent || "—"}
                          </div>
                          <div>
                            <span className="font-semibold">Request:</span> {[e.method, e.path].filter(Boolean).join(" ") || "—"}
                            {e.statusCode ? ` → ${e.statusCode}` : ""}
                          </div>
                          <div>
                            <span className="font-semibold">Request ID:</span> {e.requestId || "—"}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
          </tbody>
        </table>
        <div className="flex items-center justify-between px-4 py-3 border-t border-slate-100 text-sm text-slate-600">
          <span>{pagination.total || 0} entries</span>
          <div className="flex items-center gap-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="px-3 py-1 border border-slate-300 rounded disabled:opacity-40">
              Previous
            </button>
            <span>
              Page {pagination.page || page} of {pagination.pages || 1}
            </span>
            <button
              disabled={page >= (pagination.pages || 1)}
              onClick={() => setPage((p) => p + 1)}
              className="px-3 py-1 border border-slate-300 rounded disabled:opacity-40">
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
