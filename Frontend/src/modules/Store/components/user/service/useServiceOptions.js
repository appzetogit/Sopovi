import { useEffect, useState } from "react"
import { catalogAPI } from "@/services/api"
import { useDeliveryLocation } from "@store/context/DeliveryLocationContext"
import { isModuleAuthenticated } from "@store/utils/auth"
import { locationPincode } from "../desktop/useDeliveryEstimates"

const TTL_MS = 2 * 60 * 1000
const cache = new Map() // key -> { at, promise, data }

function load(key, params) {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit
  const entry = { at: Date.now(), data: null }
  entry.promise = catalogAPI
    .getServiceOptions(params)
    .then((res) => {
      entry.data = res?.data?.data || null
      return entry.data
    })
    .catch(() => {
      cache.delete(key)
      return null
    })
  cache.set(key, entry)
  return entry
}

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v))

/**
 * What can be ordered at a place, and when it would arrive:
 * `{ quick, shop, cod }` from GET /catalog/service-options, or null while it is
 * loading, when it failed, or when the place is not known yet.
 */
export function useServiceOptionsFor({ pincode = "", lat, lng } = {}) {
  const y = num(lat)
  const x = num(lng)
  const onMap = y !== null && x !== null
  const signedIn = isModuleAuthenticated("user")
  const key = pincode || onMap ? [pincode, onMap ? `${y.toFixed(4)},${x.toFixed(4)}` : "", signedIn ? "in" : "out"].join("|") : ""
  const [state, setState] = useState({ key: "", data: null })

  useEffect(() => {
    if (!key) return undefined
    let alive = true
    load(key, { ...(pincode ? { pincode } : {}), ...(onMap ? { lat: y, lng: x } : {}) }).promise.then(
      (data) => alive && setState({ key, data }),
    )
    return () => {
      alive = false
    }
    // `key` stands for every value the request uses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return key && state.key === key ? state.data : key ? cache.get(key)?.data || null : null
}

/** The same for the place the customer is browsing. */
export function useServiceOptions() {
  const { effectiveLocation } = useDeliveryLocation()
  return useServiceOptionsFor({
    pincode: locationPincode(effectiveLocation),
    lat: effectiveLocation?.latitude,
    lng: effectiveLocation?.longitude,
  })
}

/** Whether the Shop | Quick switch should offer a store: hidden once we know it can't be used here. */
export function showsStore(options, mode, currentMode) {
  if (!options || mode === currentMode) return true
  const o = mode === "quick" ? options.quick : options.shop
  return o.available || Boolean(o.needsLocation)
}
