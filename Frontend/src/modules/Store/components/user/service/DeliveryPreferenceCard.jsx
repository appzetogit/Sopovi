import { CalendarClock } from "lucide-react"

export const DELIVERY_SLOTS = [
  ["", "Any time"],
  ["morning", "Morning", "9 AM - 12 PM"],
  ["afternoon", "Afternoon", "12 - 4 PM"],
  ["evening", "Evening", "4 - 8 PM"],
]

/** "Fri, 2 Jan · Evening (4 - 8 PM)" for an order's deliveryPreference; "" when none was asked for. */
export function formatDeliveryPreference(pref) {
  const slot = DELIVERY_SLOTS.find(([v]) => v && v === pref?.slot)
  return [pref?.date ? dayLabel(pref.date) : "", slot ? `${slot[1]} (${slot[2]})` : ""].filter(Boolean).join(" · ")
}

const dayLabel = (ymd) =>
  new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })

function daysBetween(from, to) {
  const out = []
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`) && out.length < 31; t += 864e5) {
    out.push(new Date(t).toISOString().slice(0, 10))
  }
  return out
}

/** When the customer would like a Shop parcel. `range` is `shop.preference` of the service options. */
export default function DeliveryPreferenceCard({ range, value, onChange, className = "" }) {
  if (!range?.from || !range?.to) return null
  return (
    <section className={`rounded-2xl border border-slate-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#1a1a1a] ${className}`}>
      <h3 className="flex items-center gap-2 text-sm font-bold text-gray-900 dark:text-white">
        <CalendarClock className="h-4 w-4 text-wh-brand-ink" aria-hidden="true" />
        When would you like it?
      </h3>
      <label className="mt-3 block text-xs font-semibold text-gray-700 dark:text-gray-300">
        Preferred day
        <select
          value={value.date}
          onChange={(e) => onChange({ ...value, date: e.target.value })}
          className="mt-1 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 dark:border-gray-700 dark:bg-[#222222] dark:text-white"
        >
          <option value="">As soon as possible</option>
          {daysBetween(range.from, range.to).map((d) => (
            <option key={d} value={d}>{dayLabel(d)}</option>
          ))}
        </select>
      </label>
      <fieldset className="mt-3">
        <legend className="text-xs font-semibold text-gray-700 dark:text-gray-300">Preferred time</legend>
        <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {DELIVERY_SLOTS.map(([slot, name, hours]) => (
            <button
              key={slot || "any"}
              type="button"
              aria-pressed={value.slot === slot}
              onClick={() => onChange({ ...value, slot })}
              className={`min-h-[44px] rounded-lg border px-2 py-1.5 text-xs font-semibold ${value.slot === slot ? "border-wh-brand-ink bg-[#FFF7ED] text-gray-900" : "border-gray-300 bg-white text-gray-700 dark:border-gray-700 dark:bg-[#222222] dark:text-gray-200"}`}
            >
              {name}
              {hours ? <span className="block text-[10px] font-medium">{hours}</span> : null}
            </button>
          ))}
        </div>
      </fieldset>
      <p className="mt-2 text-[11px] text-gray-600 dark:text-gray-400">We share this with the store. The courier decides the final day and time.</p>
    </section>
  )
}
