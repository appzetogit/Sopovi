import { useEffect, useMemo, useState } from "react";
import { MapPin } from "lucide-react";
import { adminAPI } from "@store/api";

// Zone (hub) / pincode / category access for one staff ID.
// value: { zoneIds: [], pincodes: [], categoryIds: [] }. Empty = no limit.
// mine: the signed-in admin's own scope (null = not limited). A limited admin can
// only pick inside their own scope, and can't leave a limited dimension empty.

const pickList = (res, keys) => {
  const d = res?.data?.data ?? res?.data ?? {};
  if (Array.isArray(d)) return d;
  for (const k of keys) if (Array.isArray(d?.[k])) return d[k];
  return [];
};

export const emptyScope = () => ({ zoneIds: [], pincodes: [], categoryIds: [] });

export const scopeSummary = (scope) => {
  const s = scope || {};
  const parts = [];
  if (s.zoneIds?.length) parts.push(`${s.zoneIds.length} zone${s.zoneIds.length > 1 ? "s" : ""}`);
  if (s.pincodes?.length) parts.push(`${s.pincodes.length} pincode${s.pincodes.length > 1 ? "s" : ""}`);
  if (s.categoryIds?.length) parts.push(`${s.categoryIds.length} categor${s.categoryIds.length > 1 ? "ies" : "y"}`);
  return parts.length ? parts.join(" · ") : "All zones";
};

export default function StaffScopeFields({ value, onChange, mine = null, disabled = false }) {
  const [zones, setZones] = useState([]);
  const [categories, setCategories] = useState([]);
  const [pinText, setPinText] = useState((value?.pincodes || []).join(", "));
  const v = value || emptyScope();

  useEffect(() => {
    setPinText((value?.pincodes || []).join(", "));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(value?.pincodes || [])]);

  useEffect(() => {
    adminAPI
      .getZones()
      .then((res) => setZones(pickList(res, ["items", "zones", "data", "docs"])))
      .catch(() => setZones([]));
    adminAPI
      .getCategories({ limit: 1000 })
      .then((res) => setCategories(pickList(res, ["items", "categories", "data", "docs"])))
      .catch(() => setCategories([]));
  }, []);

  const zoneOptions = useMemo(() => {
    const allowed = mine?.zoneIds?.length ? new Set(mine.zoneIds.map(String)) : null;
    return zones.filter((z) => !allowed || allowed.has(String(z._id)));
  }, [zones, mine]);

  const categoryOptions = useMemo(() => {
    const allowed = mine?.categoryIds?.length ? new Set(mine.categoryIds.map(String)) : null;
    return categories
      .filter((c) => (allowed ? allowed.has(String(c._id)) : !c.parentId))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }, [categories, mine]);

  const toggle = (key, id) => {
    if (disabled) return;
    const cur = (v[key] || []).map(String);
    const next = cur.includes(String(id)) ? cur.filter((x) => x !== String(id)) : [...cur, String(id)];
    onChange({ ...v, [key]: next });
  };

  const commitPins = (text) => {
    const pins = [...new Set(String(text).split(/[\s,]+/).map((p) => p.replace(/\D/g, "")).filter((p) => p.length === 6))];
    onChange({ ...v, pincodes: pins });
  };

  const limited = (key) => Boolean(mine?.[key]?.length);
  const chip = (on) =>
    `px-2.5 py-1 rounded-full border text-xs ${on ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-slate-300 text-slate-700"} ${disabled ? "opacity-60" : ""}`;

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3">
      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        <MapPin className="w-4 h-4 text-indigo-600" /> Zone & category access
      </div>
      <p className="text-xs text-slate-500">
        Nothing picked in a row means no limit on it.
        {mine ? " You can only give zones, pincodes and categories you work in yourself." : ""}
      </p>

      <div>
        <div className="text-xs font-semibold text-slate-600 mb-1">
          Zones (hubs){limited("zoneIds") ? " – pick at least one" : ""}
        </div>
        <div className="flex flex-wrap gap-2">
          {zoneOptions.map((z) => (
            <button type="button" key={z._id} disabled={disabled} onClick={() => toggle("zoneIds", z._id)} className={chip(v.zoneIds?.map(String).includes(String(z._id)))}>
              {z.name || z.zoneName || "Zone"}
            </button>
          ))}
          {!zoneOptions.length && <span className="text-xs text-slate-400">No zones yet</span>}
        </div>
      </div>

      <label className="block">
        <span className="text-xs font-semibold text-slate-600">
          Pincodes{limited("pincodes") ? ` – only from: ${mine.pincodes.join(", ")}` : ""}
        </span>
        <input
          className="mt-1 border rounded-lg px-3 py-2 w-full text-sm disabled:bg-slate-50"
          placeholder="e.g. 452001, 452010"
          value={pinText}
          disabled={disabled}
          onChange={(e) => setPinText(e.target.value)}
          onBlur={(e) => commitPins(e.target.value)}
        />
      </label>

      <div>
        <div className="text-xs font-semibold text-slate-600 mb-1">
          Categories (sub-categories included){limited("categoryIds") ? " – pick at least one" : ""}
        </div>
        <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto">
          {categoryOptions.map((c) => (
            <button type="button" key={c._id} disabled={disabled} onClick={() => toggle("categoryIds", c._id)} className={chip(v.categoryIds?.map(String).includes(String(c._id)))}>
              {c.name}
            </button>
          ))}
          {!categoryOptions.length && <span className="text-xs text-slate-400">No categories</span>}
        </div>
      </div>
    </div>
  );
}
