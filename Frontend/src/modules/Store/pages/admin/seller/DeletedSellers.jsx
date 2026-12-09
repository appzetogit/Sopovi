import { useCallback, useEffect, useState } from "react";
import { Search, Trash2, RotateCcw, Loader2, AlertTriangle, Store, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { adminAPI } from "@store/api";
import { canCurrentAdminAction } from "@store/utils/adminRbac";

const fmtDate = (d) =>
  d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

/**
 * Deleted Accounts → Sellers. Deleting a seller from Sellers List only hides it
 * (soft delete). Here it can be restored, or removed for good.
 */
export default function DeletedSellers() {
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [confirm, setConfirm] = useState(null); // { type: 'restore' | 'permanent', seller }
  const [typed, setTyped] = useState("");
  const canManage = canCurrentAdminAction("delete");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await adminAPI.getDeletedSellers({ page, limit: 20, search: query || undefined });
      const d = res?.data?.data || {};
      setItems(d.items || []);
      setTotal(d.total || 0);
      setTotalPages(d.totalPages || 1);
    } catch (e) {
      setError(e?.response?.data?.message || "Could not load deleted sellers.");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [page, query]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1);
      setQuery(search.trim());
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const close = () => {
    if (busyId) return;
    setConfirm(null);
    setTyped("");
  };

  const run = async () => {
    const { type, seller } = confirm;
    setBusyId(seller._id);
    try {
      if (type === "restore") {
        const res = await adminAPI.restoreSeller(seller._id);
        const n = res?.data?.data?.productsRestored || 0;
        toast.success(`"${seller.sellerName}" restored${n ? `, ${n} product(s) back on sale` : ""}.`);
      } else {
        await adminAPI.permanentlyDeleteSeller(seller._id);
        toast.success(`"${seller.sellerName}" deleted permanently.`);
      }
      setConfirm(null);
      setTyped("");
      load();
    } catch (e) {
      toast.error(e?.response?.data?.message || "Something went wrong. Please try again.");
    } finally {
      setBusyId(null);
    }
  };

  const permanentReady = confirm?.type !== "permanent" || typed.trim().toUpperCase() === "DELETE";

  return (
    <div className="p-4 lg:p-6 w-full">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 lg:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-2">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-slate-900">Deleted Sellers</h1>
            <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 text-sm font-semibold">{total}</span>
          </div>
          <div className="flex items-center gap-3">
            <div className="relative w-full lg:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by store, owner or phone"
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <button onClick={load} className="p-2.5 rounded-xl border border-slate-300 hover:bg-slate-50" title="Refresh">
              <RefreshCw className="w-4 h-4 text-slate-600" />
            </button>
          </div>
        </div>
        <p className="text-sm text-slate-500 mb-5">
          Sellers deleted from Sellers List. They can't sign in and their products are off sale. Restore brings a store
          back as it was; Delete permanently removes the store, its products and settings for good (orders and payment
          records are kept).
        </p>

        {error && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{error}</div>}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-600">
                <th className="px-4 py-3">SL</th>
                <th className="px-4 py-3">Seller</th>
                <th className="px-4 py-3">Owner</th>
                <th className="px-4 py-3">Zone</th>
                <th className="px-4 py-3">Deleted</th>
                <th className="px-4 py-3 text-center">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center text-slate-500">
                    <Loader2 className="w-6 h-6 animate-spin inline-block" />
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center text-slate-500">
                    {query ? "No deleted sellers match your search." : "No deleted sellers."}
                  </td>
                </tr>
              ) : (
                items.map((s, i) => (
                  <tr key={s._id} className="border-t border-slate-100 hover:bg-slate-50/60">
                    <td className="px-4 py-4 text-slate-700">{(page - 1) * 20 + i + 1}</td>
                    <td className="px-4 py-4">
                      <div className="flex items-center gap-3">
                        {s.profileImage ? (
                          <img src={s.profileImage} alt="" className="w-10 h-10 rounded-full object-cover border border-slate-200" />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center">
                            <Store className="w-5 h-5 text-slate-400" />
                          </div>
                        )}
                        <div>
                          <div className="font-semibold text-slate-900">{s.sellerName || "—"}</div>
                          <div className="text-xs text-slate-500">Added {fmtDate(s.createdAt).split(",")[0]}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-4">
                      <div className="font-medium text-slate-800">{s.ownerName || "—"}</div>
                      <div className="text-xs text-slate-500">{s.ownerPhone || ""}</div>
                    </td>
                    <td className="px-4 py-4 text-slate-700">{s.zoneId?.name || "—"}</td>
                    <td className="px-4 py-4">
                      <div className="text-slate-800">{fmtDate(s.deletedAt)}</div>
                      <div className="text-xs text-slate-500">by {s.deletedBy?.name || s.deletedBy?.email || "—"}</div>
                    </td>
                    <td className="px-4 py-4">
                      <div className="flex items-center justify-center gap-2">
                        <button
                          disabled={!canManage || busyId === s._id}
                          onClick={() => setConfirm({ type: "restore", seller: s })}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 text-emerald-700 hover:bg-emerald-50 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Restore
                        </button>
                        <button
                          disabled={!canManage || busyId === s._id}
                          onClick={() => setConfirm({ type: "permanent", seller: s })}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Delete permanently
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-end gap-2 mt-4">
            <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-3 py-1.5 rounded-lg border text-sm disabled:opacity-40">
              Previous
            </button>
            <span className="text-sm text-slate-600">
              Page {page} of {totalPages}
            </span>
            <button disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="px-3 py-1.5 rounded-lg border text-sm disabled:opacity-40">
              Next
            </button>
          </div>
        )}
      </div>

      {confirm && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={close}>
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-4 mb-4">
              <div className={`w-12 h-12 rounded-full flex items-center justify-center ${confirm.type === "restore" ? "bg-emerald-100" : "bg-red-100"}`}>
                {confirm.type === "restore" ? <RotateCcw className="w-6 h-6 text-emerald-600" /> : <AlertTriangle className="w-6 h-6 text-red-600" />}
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900">{confirm.type === "restore" ? "Restore seller" : "Delete permanently"}</h3>
                <p className="text-sm text-slate-600">{confirm.seller.sellerName}</p>
              </div>
            </div>
            {confirm.type === "restore" ? (
              <p className="text-sm text-slate-700 mb-6">
                The store comes back to Sellers List with the status it had before, and the products that were on sale go
                back on sale. The seller signs in again.
              </p>
            ) : (
              <div className="text-sm text-slate-700 mb-6 space-y-3">
                <p>
                  This removes the store, its products, private categories, timings, offers and wallet <b>for good</b>. It
                  can't be undone. Orders, payments, withdrawals and invoices are kept for accounts.
                </p>
                <label className="block">
                  <span className="text-slate-600">
                    Type <b>DELETE</b> to confirm
                  </span>
                  <input
                    autoFocus
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-red-500"
                  />
                </label>
              </div>
            )}
            <div className="flex items-center gap-3">
              <button onClick={close} disabled={!!busyId} className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 hover:bg-slate-50 disabled:opacity-50">
                Cancel
              </button>
              <button
                onClick={run}
                disabled={!!busyId || !permanentReady}
                className={`flex-1 px-4 py-2.5 text-sm font-medium rounded-lg text-white disabled:opacity-50 disabled:cursor-not-allowed ${confirm.type === "restore" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"}`}
              >
                {busyId ? (
                  <span className="flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" /> Working...
                  </span>
                ) : confirm.type === "restore" ? (
                  "Restore"
                ) : (
                  "Delete permanently"
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
