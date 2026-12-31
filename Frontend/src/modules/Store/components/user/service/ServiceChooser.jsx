import { Check, MapPin, Truck, Zap } from "lucide-react"
import { useDeliveryLocation } from "@store/context/DeliveryLocationContext"
import { useStoreMode } from "@store/context/StoreModeContext"
import { useLocationSelector } from "../UserLayout"
import { formatDeliveryWindow, locationPincode } from "../desktop/useDeliveryEstimates"
import { useServiceOptions } from "./useServiceOptions"

/**
 * "How do you want it?" on both home pages: Quick and Shop with when each would
 * arrive. Only what is available at the customer's place is offered; when the
 * store they are in is not, it says so and points to the one that is.
 */
export default function ServiceChooser() {
  const options = useServiceOptions()
  const { mode } = useStoreMode()
  const { effectiveLocation, setCommerceMode } = useDeliveryLocation()
  const { openLocationSelector } = useLocationSelector()
  if (!options) return null

  const place = locationPincode(effectiveLocation) || effectiveLocation?.area || effectiveLocation?.city || "your location"
  const services = [
    { mode: "quick", commerce: "quick", name: "Quick", Icon: Zap, when: `In ${options.quick.etaMinutes} minutes`, how: "Brought by a rider", ...options.quick },
    { mode: "shop", commerce: "standard", name: "Shop", Icon: Truck, when: formatDeliveryWindow(options.shop), how: "Sent by courier", ...options.shop },
  ]
  const offered = services.filter((s) => s.available)
  const here = services.find((s) => s.mode === mode)

  return (
    <section aria-label="Choose delivery service" className="mx-auto w-full max-w-[1500px] px-3 pt-3 lg:px-[20px]">
      <div className="rounded-xl border border-wh-border bg-wh-surface p-3">
        <div className="flex items-center justify-between gap-3">
          <p className="flex min-w-0 items-center gap-1.5 text-[13px] text-wh-text">
            <MapPin className="h-4 w-4 shrink-0 text-wh-brand-ink" aria-hidden="true" />
            <span className="truncate">
              {offered.length ? "Delivery options for" : "We don't deliver yet to"} <strong>{place}</strong>
            </span>
          </p>
          <button type="button" onClick={openLocationSelector} className="shrink-0 text-[13px] font-semibold text-wh-link hover:underline">
            Change
          </button>
        </div>

        {!here.available ? (
          <p role="status" className="mt-2 rounded-lg bg-[#FFF4E5] px-3 py-2 text-[13px] text-[#7A3E00]">
            {here.reason}
          </p>
        ) : null}

        {offered.length ? (
          <div className="mt-2 grid grid-cols-2 gap-2 lg:max-w-[720px]">
            {offered.map(({ mode: m, commerce, name, Icon, when, how }) => {
              const active = m === mode
              return (
                <button
                  key={m}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setCommerceMode(commerce)}
                  className={`flex min-w-0 items-start gap-2 rounded-lg border-2 p-2.5 text-left transition-colors ${active ? "border-wh-brand-ink bg-[#FFF7ED]" : "border-wh-border bg-white hover:border-gray-400"}`}
                >
                  <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${m === "quick" ? "text-wh-quick" : "text-wh-brand-ink"}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 text-[14px] font-bold text-gray-900">
                      {name}
                      {active ? <Check className="h-4 w-4 text-wh-brand-ink" strokeWidth={3} aria-hidden="true" /> : null}
                    </span>
                    <span className="block text-[12px] font-semibold text-gray-900">{when}</span>
                    <span className="block text-[11px] text-gray-600">{how}</span>
                  </span>
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
    </section>
  )
}
