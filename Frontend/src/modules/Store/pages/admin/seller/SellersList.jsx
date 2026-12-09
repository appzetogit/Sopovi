import { useState, useMemo, useEffect, useRef } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { Search, Download, ChevronDown, ChevronLeft, ChevronRight, Eye, Settings, ArrowUpDown, Loader2, X, MapPin, Phone, Mail, Clock, Star, Building2, User, FileText, FileSpreadsheet, CreditCard, Calendar, Image as ImageIcon, ExternalLink, ShieldX, AlertTriangle, Trash2, Plus } from "lucide-react"
import { adminAPI, sellerAPI, uploadAPI } from "@store/api"
import { clearModuleAuth } from "@store/utils/auth"
import { resolveMediaUrl } from "../../../../../shared/utils/mediaUrl.js"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@store/components/ui/dropdown-menu"
import { getGoogleMapsApiKey } from "@store/utils/googleMapsApiKey"

// Import icons from Dashboard-icons
import locationIcon from "@store/assets/Dashboard-icons/image1.png"
import sellerIcon from "@store/assets/Dashboard-icons/image2.png"
import inactiveIcon from "@store/assets/Dashboard-icons/image3.png"
import { useAdminBase, useAdminPanel } from "@store/components/admin/useAdminPanel"
import { ChannelStatusBadges, SellerChannelsPanel } from "@store/components/admin/sellers/SellerChannels"
const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}

// Inline placeholder (no external request, avoids referrer policy / 500 from via.placeholder)
const PLACEHOLDER_40 = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'%3E%3Crect fill='%23e2e8f0' width='40' height='40'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='middle' text-anchor='middle' fill='%2394a3b8' font-size='12' font-family='sans-serif'%3E?%3C/text%3E%3C/svg%3E"
const PLACEHOLDER_128 = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='128' height='128'%3E%3Crect fill='%23e2e8f0' width='128' height='128'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='middle' text-anchor='middle' fill='%2394a3b8' font-size='32' font-family='sans-serif'%3E?%3C/text%3E%3C/svg%3E"
const DAY_ORDER = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
const PAGE_SIZE = 20

const zoneLabelFromSeller = (seller, zones = []) => {
  const zid = seller?.zoneId
  const zoneName =
    (typeof zid === "object" ? (zid?.name || zid?.zoneName) : "") ||
    ""
  if (zoneName) return zoneName

  const zoneIdString =
    typeof zid === "string"
      ? zid
      : (zid?._id || zid?.id || "")
  if (zoneIdString && Array.isArray(zones) && zones.length > 0) {
    const match = zones.find((z) => (z?._id || z?.id) === zoneIdString)
    const label = match?.name || match?.zoneName
    if (label) return label
  }

  return (
    seller?.zone ||
    seller?.location?.area ||
    seller?.location?.city ||
    seller?.area ||
    seller?.city ||
    "N/A"
  )
}

const mapRawSeller = (seller, index, zones) => ({
  id: seller._id || seller.id || index + 1,
  _id: seller._id,
  name: seller.name || seller.sellerName || "N/A",
  ownerName: seller.ownerName || "N/A",
  ownerPhone: seller.ownerPhone || seller.phone || "N/A",
  zone: zoneLabelFromSeller(seller, zones),
  approvalStatus: normalizeApprovalStatus(seller),
  isActive: seller.isActive !== false && seller.status === "approved",
  rating: seller.rating || seller.ratings?.average || 0,
  logo: getPrimarySellerImage(seller, PLACEHOLDER_40),
  originalData: seller,
})

const getSortByParam = (sortConfig) => {
  if (!sortConfig.key || sortConfig.key === "zone") return "created-desc"
  const dir = sortConfig.direction === "asc" ? "asc" : "desc"
  const fieldMap = {
    sl: "created",
    name: "name",
    owner: "owner",
    rating: "rating",
    status: "active",
  }
  const field = fieldMap[sortConfig.key]
  if (!field) return "created-desc"
  return `${field}-${dir}`
}

const normalizeApprovalStatus = (seller) => {
  const raw = String(seller?.status || "").trim().toLowerCase()
  if (raw === "approved" || raw === "pending" || raw === "rejected") return raw
  return "pending"
}

const approvalStatusLabel = (status) => {
  if (status === "approved") return "Approved"
  if (status === "rejected") return "Rejected"
  return "Pending"
}

const approvalStatusBadgeClass = (status) => {
  if (status === "approved") return "bg-emerald-100 text-emerald-700"
  if (status === "rejected") return "bg-rose-100 text-rose-700"
  return "bg-amber-100 text-amber-700"
}

const normalizeTimeValue = (value) => {
  const raw = String(value || "").trim()
  if (!raw) return ""
  const hhmm = raw.match(/^(\d{1,2}):(\d{2})$/)
  if (hhmm) {
    const h = Number(hhmm[1]); const m = Number(hhmm[2])
    if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return ""
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
  }
  const ampm = raw.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/)
  if (ampm) {
    let h = Number(ampm[1]); const m = Number(ampm[2]); const p = ampm[3].toUpperCase()
    if (!Number.isFinite(h) || !Number.isFinite(m) || h < 1 || h > 12 || m < 0 || m > 59) return ""
    if (p === "AM") h = h === 12 ? 0 : h
    if (p === "PM") h = h === 12 ? 12 : h + 12
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
  }
  const parsed = new Date(raw)
  if (!Number.isNaN(parsed.getTime())) {
    return `${String(parsed.getHours()).padStart(2, "0")}:${String(parsed.getMinutes()).padStart(2, "0")}`
  }
  return ""
}

const timeToMinutes = (value) => {
  const normalized = normalizeTimeValue(value)
  if (!normalized) return null
  const [h, m] = normalized.split(":").map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null
  return h * 60 + m
}

const formatTime12Hour = (value) => {
  const normalized = normalizeTimeValue(value)
  if (!normalized) return value || "N/A"
  const [h, m] = normalized.split(":").map(Number)
  const hour12 = h % 12 === 0 ? 12 : h % 12
  const period = h >= 12 ? "PM" : "AM"
  return `${String(hour12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${period}`
}

// Delegates to the shared resolver: the API returns RELATIVE paths ("/uploads/..."), and
// this panel is served from a different origin to the API, so a raw path resolves against
// the panel's own host and returns index.html instead of the image.
const normalizeImageUrl = (image) => resolveMediaUrl(image)

// Order matters: profileImage is the seller's own identity image and the one an admin
// edits here, so it must win. It previously ranked BELOW menuImages, so a card stayed
// pinned to an old photo of a menu card and appeared not to update after every upload.
// menuImages is a photo of a paper menu — only ever a last resort.
const getPrimarySellerImage = (seller, fallback = "") => {
  const firstOf = (value) =>
    (Array.isArray(value) ? value : []).map(normalizeImageUrl).find(Boolean) || ""

  return (
    normalizeImageUrl(seller?.profileImage) ||
    normalizeImageUrl(seller?.logo) ||
    normalizeImageUrl(seller?.sellerImage) ||
    normalizeImageUrl(seller?.coverImage) ||
    firstOf(seller?.coverImages) ||
    firstOf(seller?.menuImages) ||
    fallback
  )
}


export default function SellersList() {
  const adminBase = useAdminBase()
  const { channel, label: panelLabel } = useAdminPanel()
  const navigate = useNavigate()
  const [searchQuery, setSearchQuery] = useState("")
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("")
  const [sellers, setSellers] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [totalSellers, setTotalSellers] = useState(0)
  const [sellerStats, setSellerStats] = useState({ total: 0, active: 0, inactive: 0 })
  const [page, setPage] = useState(1)
  const [selectedSeller, setSelectedSeller] = useState(null)
  const [sellerDetails, setSellerDetails] = useState(null)
  const [sellerOutletTimings, setSellerOutletTimings] = useState(null)
  const [loadingDetails, setLoadingDetails] = useState(false)
  const [banConfirmDialog, setBanConfirmDialog] = useState(null) // { seller, action: 'ban' | 'unban' }
  const [banning, setBanning] = useState(false)
  const [deleteConfirmDialog, setDeleteConfirmDialog] = useState(null) // { seller }
  const [deleting, setDeleting] = useState(false)
  const [sortConfig, setSortConfig] = useState({ key: null, direction: "asc" })
  const [isEditingDetails, setIsEditingDetails] = useState(false)
  const [savingDetails, setSavingDetails] = useState(false)
  const [detailsForm, setDetailsForm] = useState({
    name: "",
    ownerName: "",
    ownerEmail: "",
    ownerPhone: "",
    primaryContactNumber: "",
    email: "",
    estimatedDeliveryTime: "",
    openingTime: "",
    closingTime: "",
    isActive: true,
  })
  const [profileImageFile, setProfileImageFile] = useState(null)
  const [profileImagePreview, setProfileImagePreview] = useState("")
  const [isEditingLocation, setIsEditingLocation] = useState(false)
  const [savingLocation, setSavingLocation] = useState(false)
  const [locationEditError, setLocationEditError] = useState("")
  const [zones, setZones] = useState([])
  const [zonesLoading, setZonesLoading] = useState(false)
  const [locationForm, setLocationForm] = useState({
    zoneId: "",
    latitude: "",
    longitude: "",
    formattedAddress: "",
    addressLine1: "",
    addressLine2: "",
    area: "",
    city: "",
    state: "",
    landmark: "",
    pincode: "",
  })
  const [locationSearchValue, setLocationSearchValue] = useState("")
  const [locationSuggestions, setLocationSuggestions] = useState([])
  const [showLocationSuggestions, setShowLocationSuggestions] = useState(false)
  const [isSearchingLocation, setIsSearchingLocation] = useState(false)
  const locationSearchInputRef = useRef(null)
  const autocompleteServiceRef = useRef(null)
  const placesServiceRef = useRef(null)
  const placesSessionTokenRef = useRef(null)
  const suggestionsDebounceRef = useRef(null)
  const suppressSuggestionFetchRef = useRef(false)

  // Format Seller ID to REST format (e.g., REST422829)
  const formatSellerId = (id) => {
    if (!id) return "REST000000"

    const idString = String(id)
    // Extract last 6 digits from the ID
    // Handle formats like "REST-1768045396242-2829" or "1768045396242-2829"
    const parts = idString.split(/[-.]/)
    let lastDigits = ""

    // Get the last part and extract digits
    if (parts.length > 0) {
      const lastPart = parts[parts.length - 1]
      // Extract only digits from the last part
      const digits = lastPart.match(/\d+/g)
      if (digits && digits.length > 0) {
        // Get last 6 digits from all digits found
        const allDigits = digits.join("")
        lastDigits = allDigits.slice(-6).padStart(6, "0")
      } else {
        // If no digits in last part, look for digits in all parts
        const allParts = parts.join("")
        const allDigits = allParts.match(/\d+/g)
        if (allDigits && allDigits.length > 0) {
          const combinedDigits = allDigits.join("")
          lastDigits = combinedDigits.slice(-6).padStart(6, "0")
        }
      }
    }

    // If no digits found, use a hash of the ID
    if (!lastDigits) {
      const hash = idString.split("").reduce((acc, char) => {
        return ((acc << 5) - acc) + char.charCodeAt(0) | 0
      }, 0)
      lastDigits = Math.abs(hash).toString().slice(-6).padStart(6, "0")
    }

    return `REST${lastDigits}`
  }

  // Fetch sellers from backend API
  useEffect(() => {
    let cancelled = false
    const fetchSellers = async () => {
      try {
        setLoading(true)
        setError(null)

        const response = await adminAPI.getApprovedSellers({
          page,
          limit: PAGE_SIZE,
          ...(debouncedSearchQuery && { search: debouncedSearchQuery }),
          sortBy: getSortByParam(sortConfig),
          includeStats: page === 1,
          // Panel scope: sellers that have this channel (any status except none).
          channel,
        })

        if (cancelled) return

        const body = response?.data
        const data = body?.data
        const rawList = Array.isArray(data?.sellers)
          ? data.sellers
          : Array.isArray(data)
            ? data
            : Array.isArray(body?.sellers)
              ? body.sellers
              : []

        if (rawList.length > 0 || body?.success === true) {
          const mappedSellers = rawList.map((seller, index) =>
            mapRawSeller(seller, index, zones)
          )
          if (!cancelled) {
            setSellers(mappedSellers)
            setTotalSellers(Number(data?.total) || mappedSellers.length)
            if (data?.stats) {
              setSellerStats({
                total: Number(data.stats.total) || 0,
                active: Number(data.stats.active) || 0,
                inactive: Number(data.stats.inactive) || 0,
              })
            }
          }
        } else if (!cancelled) {
          setSellers([])
          setTotalSellers(Number(data?.total) || 0)
        }
      } catch (err) {
        if (cancelled) return
        debugError("Error fetching sellers:", err)
        const status = err?.response?.status
        const serverMessage = err?.response?.data?.message || err?.response?.data?.error
        if (status === 401) {
          setError(serverMessage || "Session expired or not logged in. Please log in as admin.")
          setSellers([])
          setTotalSellers(0)
          try {
            clearModuleAuth("admin")
          } catch (_) {}
          navigate("/admin/login", { replace: true, state: { from: `${adminBase}/sellers` } })
          return
        }
        setError(serverMessage || err.message || "Failed to fetch sellers")
        setSellers([])
        setTotalSellers(0)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    const t = setTimeout(fetchSellers, 250)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [page, debouncedSearchQuery, sortConfig, zones, navigate, channel])

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(timeoutId)
  }, [searchQuery])

  const totalPages = Math.max(1, Math.ceil(totalSellers / PAGE_SIZE))
  const showingFrom = totalSellers === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const showingTo = Math.min(page * PAGE_SIZE, totalSellers)

  useEffect(() => {
    if (!loading && page > totalPages) {
      setPage(totalPages)
    }
  }, [loading, page, totalPages])

  const [searchParams] = useSearchParams()
  const sellerIdFromUrl = searchParams.get("sellerId")

  useEffect(() => {
    if (sellerIdFromUrl) {
      handleViewDetails({ _id: sellerIdFromUrl, id: sellerIdFromUrl })
    }
  }, [sellerIdFromUrl])

  const filteredSellers = useMemo(() => {
    if (sortConfig.key !== "zone") return sellers
    return [...sellers].sort((a, b) => {
      const aValue = a.zone.toLowerCase()
      const bValue = b.zone.toLowerCase()
      if (aValue < bValue) return sortConfig.direction === "asc" ? -1 : 1
      if (aValue > bValue) return sortConfig.direction === "asc" ? 1 : -1
      return 0
    })
  }, [sellers, sortConfig])

  const handleSort = (key) => {
    let direction = "asc"
    if (sortConfig.key === key && sortConfig.direction === "asc") {
      direction = "desc"
    }
    setPage(1)
    setSortConfig({ key, direction })
  }

  const activeSellers = sellerStats.active
  const inactiveSellers = sellerStats.inactive

  // Show full phone number without masking
  const formatPhone = (phone) => {
    if (!phone) return ""
    return phone
  }

  const renderStars = (rating) => {
    const fullStars = Math.floor(rating || 0);
    return (
      <div className="flex items-center gap-0.5">
        {[...Array(5)].map((_, i) => (
          <Star 
            key={i} 
            className={`w-3.5 h-3.5 ${i < fullStars ? 'fill-yellow-400 text-yellow-400' : 'text-slate-300'}`} 
          />
        ))}
        <span className="ml-1 text-slate-600">({rating || 0})</span>
      </div>
    )
  }

  const getLocationFromSeller = (seller) => {
    return (
      seller?.onboarding?.step1?.location ||
      seller?.location ||
      seller?.originalData?.location ||
      {}
    )
  }

  const formatLocationAddress = (location = {}, fallback = "N/A") => {
    if (!location || typeof location !== "object") return fallback
    if (location.formattedAddress) return location.formattedAddress
    if (location.address) return location.address
    const parts = [
      location.addressLine1,
      location.addressLine2,
      location.area,
      location.city,
      location.state,
      location.pincode || location.zipCode || location.postalCode,
    ].filter(Boolean)
    return parts.length > 0 ? parts.join(", ") : fallback
  }

  const normalizeLocationFormFromSeller = (seller) => {
    const loc = getLocationFromSeller(seller)
    const rawLat = loc.latitude ?? (Array.isArray(loc.coordinates) ? loc.coordinates[1] : "")
    const rawLng = loc.longitude ?? (Array.isArray(loc.coordinates) ? loc.coordinates[0] : "")
    const latNum = typeof rawLat === "number" ? rawLat : parseFloat(String(rawLat))
    const lngNum = typeof rawLng === "number" ? rawLng : parseFloat(String(rawLng))
    const hasValidNumbers = Number.isFinite(latNum) && Number.isFinite(lngNum)
    // Guard against common "unset" coordinates (0,0 or near-zero) that render as blank ocean.
    const looksUnset = hasValidNumbers && Math.abs(latNum) < 1 && Math.abs(lngNum) < 1
    const latitude = (hasValidNumbers && !looksUnset) ? latNum : ""
    const longitude = (hasValidNumbers && !looksUnset) ? lngNum : ""

    return {
      zoneId: seller?.zoneId || seller?.location?.zoneId || "",
      latitude: latitude || "",
      longitude: longitude || "",
      formattedAddress: loc.formattedAddress || loc.address || "",
      addressLine1: loc.addressLine1 || "",
      addressLine2: loc.addressLine2 || "",
      area: loc.area || "",
      city: loc.city || "",
      state: loc.state || "",
      landmark: loc.landmark || "",
      pincode: loc.pincode || loc.zipCode || loc.postalCode || "",
    }
  }

  const loadGoogleMapsScript = async () => {
    if (window.google?.maps?.places?.Autocomplete) return true

    const apiKey = await getGoogleMapsApiKey()
    if (!apiKey) {
      setLocationEditError("Google Maps API key is missing in Admin Environment Variables.")
      return false
    }

    // Surface auth/key/billing/referrer issues instead of showing a blank map.
    // Google invokes this global when the JS API loads but auth fails.
    window.gm_authFailure = () => {
      setLocationEditError(
        "Google Maps authentication failed. Check: Maps JavaScript API enabled, billing enabled, and HTTP referrer restrictions allow this domain."
      )
    }

    if (window.google?.maps && !window.google?.maps?.places?.Autocomplete) {
      if (typeof window.google.maps.importLibrary === "function") {
        try {
          await window.google.maps.importLibrary("places")
          if (window.google?.maps?.places?.Autocomplete) return true
        } catch {}
      }
    }

    const scripts = Array.from(document.getElementsByTagName("script"))
    const existingScript =
      document.getElementById("admin-google-maps-script") ||
      scripts.find((s) => s.src?.includes("maps.googleapis.com/maps/api/js"))

    if (existingScript && !existingScript.src.includes("libraries=places")) {
      existingScript.remove()
    } else if (existingScript) {
      await new Promise((resolve, reject) => {
        if (window.google?.maps?.places?.Autocomplete) {
          resolve()
          return
        }
        existingScript.addEventListener("load", resolve, { once: true })
        existingScript.addEventListener("error", reject, { once: true })
      })
      return !!window.google?.maps?.places?.Autocomplete
    }

    await new Promise((resolve, reject) => {
      const script = document.createElement("script")
      script.id = "admin-google-maps-script"
      script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=places&v=weekly`
      script.async = true
      script.defer = true
      script.onload = resolve
      script.onerror = reject
      document.head.appendChild(script)
    })

    return !!window.google?.maps?.places?.Autocomplete
  }

  const initPlacesAutocomplete = async () => {
    setLocationEditError("")
    const loaded = await loadGoogleMapsScript()
    if (!loaded || !window.google?.maps?.places) {
      setLocationEditError("Unable to load Google Places Autocomplete.")
      return
    }

    if (!autocompleteServiceRef.current && window.google.maps.places.AutocompleteService) {
      autocompleteServiceRef.current = new window.google.maps.places.AutocompleteService()
    }
    if (!placesServiceRef.current && window.google.maps.places.PlacesService) {
      const host = document.createElement("div")
      placesServiceRef.current = new window.google.maps.places.PlacesService(host)
    }
    if (!placesSessionTokenRef.current && window.google.maps.places.AutocompleteSessionToken) {
      placesSessionTokenRef.current = new window.google.maps.places.AutocompleteSessionToken()
    }
  }

  const parseGooglePlace = (place) => {
    const formattedAddress = place?.formatted_address || place?.name || ""
    const comps = Array.isArray(place?.address_components) ? place.address_components : []
    const get = (types) => comps.find((c) => types.some((t) => c.types?.includes(t)))?.long_name || ""
    const area =
      get(["sublocality_level_1", "sublocality", "neighborhood"]) ||
      get(["locality"])
    const city =
      get(["locality"]) ||
      get(["administrative_area_level_2"])
    const state = get(["administrative_area_level_1"])
    const pincode = get(["postal_code"])
    const lat = place?.geometry?.location?.lat?.()
    const lng = place?.geometry?.location?.lng?.()
    return {
      formattedAddress,
      area,
      city,
      state,
      pincode,
      latitude: Number.isFinite(lat) ? Number(lat.toFixed(6)) : "",
      longitude: Number.isFinite(lng) ? Number(lng.toFixed(6)) : "",
    }
  }

  const fetchLocationSuggestions = async (query) => {
    const q = String(query || "").trim()
    if (!q) {
      setLocationSuggestions([])
      return []
    }

    await initPlacesAutocomplete()
    if (!autocompleteServiceRef.current || !window.google?.maps?.places?.PlacesServiceStatus) {
      setLocationSuggestions([])
      return []
    }

    return await new Promise((resolve) => {
      autocompleteServiceRef.current.getPlacePredictions(
        {
          input: q,
          componentRestrictions: { country: "in" },
          sessionToken: placesSessionTokenRef.current || undefined,
        },
        (predictions = [], status) => {
          const ok = status === window.google?.maps?.places?.PlacesServiceStatus?.OK
          const mapped = ok && predictions.length > 0
            ? predictions.slice(0, 6).map((prediction) => ({
              id: prediction.place_id,
              placeId: prediction.place_id,
              display: prediction.description || "",
              mainText: prediction.structured_formatting?.main_text || "",
              secondaryText: prediction.structured_formatting?.secondary_text || "",
              source: "google",
            }))
            : []
          setLocationSuggestions(mapped)
          resolve(mapped)
        },
      )
    })
  }

  const handleLocationSearchChange = (event) => {
    const value = event.target.value
    setLocationSearchValue(value)
    setShowLocationSuggestions(true)
    setLocationEditError("")
    setLocationForm((prev) => ({
      ...prev,
      formattedAddress: value,
      addressLine1: value || prev.addressLine1,
    }))
  }

  const handleLocationSuggestionSelect = (suggestion) => {
    if (suggestion?.source === "google" && suggestion?.placeId && placesServiceRef.current) {
      placesServiceRef.current.getDetails(
        {
          placeId: suggestion.placeId,
          fields: ["formatted_address", "address_components", "geometry", "name"],
          sessionToken: placesSessionTokenRef.current || undefined,
        },
        (place, status) => {
          const ok = status === window.google?.maps?.places?.PlacesServiceStatus?.OK
          if (!ok || !place?.geometry?.location) return

          const parsed = parseGooglePlace(place)
          suppressSuggestionFetchRef.current = true
          setLocationSearchValue(parsed.formattedAddress)
          setLocationForm((prev) => ({
            ...prev,
            formattedAddress: parsed.formattedAddress || prev.formattedAddress,
            addressLine1: parsed.formattedAddress || prev.addressLine1,
            area: parsed.area || prev.area,
            city: parsed.city || prev.city,
            state: parsed.state || prev.state,
            pincode: parsed.pincode || prev.pincode,
            latitude: parsed.latitude !== "" ? parsed.latitude : prev.latitude,
            longitude: parsed.longitude !== "" ? parsed.longitude : prev.longitude,
          }))
          setShowLocationSuggestions(false)
          setLocationSuggestions([])
          if (window.google?.maps?.places?.AutocompleteSessionToken) {
            placesSessionTokenRef.current = new window.google.maps.places.AutocompleteSessionToken()
          }
        },
      )
      return
    }

    const { lat, lng, display, addr = {} } = suggestion || {}
    const area = addr.suburb || addr.neighbourhood || addr.city_district || addr.locality || ""
    const city = addr.city || addr.town || addr.village || ""
    const state = addr.state || ""
    const pincode = addr.postcode || ""

    suppressSuggestionFetchRef.current = true
    setLocationSearchValue(display || "")
    setLocationForm((prev) => ({
      ...prev,
      formattedAddress: display || prev.formattedAddress,
      addressLine1: display || prev.addressLine1,
      area: area || prev.area,
      city: city || prev.city,
      state: state || prev.state,
      pincode: pincode || prev.pincode,
      latitude: Number.isFinite(lat) ? Number(lat.toFixed(6)) : prev.latitude,
      longitude: Number.isFinite(lng) ? Number(lng.toFixed(6)) : prev.longitude,
    }))
    setShowLocationSuggestions(false)
    setLocationSuggestions([])
  }

  // Handle view seller details
  const handleViewDetails = async (seller) => {
    setIsEditingDetails(false)
    setProfileImageFile(null)
    setProfileImagePreview("")
    setIsEditingLocation(false)
    setSelectedSeller(seller)
    setLoadingDetails(true)
    setSellerDetails(null)
    setSellerOutletTimings(null)

    try {
      // Always fetch full details from Admin API so the modal matches the
      // original joining-request data instead of the compact list payload.
      const sellerId = seller._id || seller.id || seller.sellerId
      if (!sellerId || !adminAPI.getSellerById) {
        setSellerDetails(seller.originalData || seller)
        return
      }

      const [detailsRes, timingsRes] = await Promise.all([
        adminAPI.getSellerById(sellerId).catch(() => null),
        sellerAPI.getOutletTimingsBySellerId(sellerId, { noCache: true }).catch(() => null),
      ])

      const detailsData = detailsRes?.data?.data
      if (detailsData && (detailsData.sellerName || detailsData._id)) {
        setSellerDetails(detailsData)
      } else {
        setSellerDetails(seller.originalData || seller)
      }

      const outletTimings = timingsRes?.data?.data?.outletTimings
      if (outletTimings && typeof outletTimings === "object" && !Array.isArray(outletTimings)) {
        setSellerOutletTimings(outletTimings)
      }
    } catch (err) {
      debugError("Error fetching seller details:", err)
      // Use the seller data we already have
      setSellerDetails(seller.originalData || seller)
    } finally {
      setLoadingDetails(false)
    }
  }

  const handleEditLocation = async (seller) => {
    await handleViewDetails(seller)
    setIsEditingLocation(true)
  }

  const handleSaveLocation = async () => {
    if (!selectedSeller) return

    const sellerId = selectedSeller._id || selectedSeller.id
    const latitude = Number(locationForm.latitude)
    const longitude = Number(locationForm.longitude)

    if (!locationForm.zoneId) {
      alert("Please select a zone")
      return
    }
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !locationForm.formattedAddress) {
      alert("Please select a location from dropdown")
      return
    }

    try {
      setSavingLocation(true)
      const locationPayload = {
        zoneId: locationForm.zoneId,
        latitude,
        longitude,
        coordinates: [longitude, latitude],
        formattedAddress: locationForm.formattedAddress || "",
        address: locationForm.formattedAddress || "",
        addressLine1: locationForm.addressLine1 || locationForm.formattedAddress || "",
        addressLine2: locationForm.addressLine2 || "",
        area: locationForm.area || "",
        city: locationForm.city || "",
        state: locationForm.state || "",
        landmark: locationForm.landmark || "",
        pincode: locationForm.pincode || "",
        zipCode: locationForm.pincode || "",
        postalCode: locationForm.pincode || "",
      }

      const response = await adminAPI.updateSellerLocation(sellerId, locationPayload)
      const updatedSeller = response?.data?.data?.seller

      if (updatedSeller?.location) {
        setSellerDetails((prev) => ({
          ...(prev || {}),
          ...updatedSeller,
          location: updatedSeller.location,
          onboarding: {
            ...(prev?.onboarding || {}),
            step1: {
              ...(prev?.onboarding?.step1 || {}),
              location: updatedSeller.location,
            },
          },
        }))

        setSellers((prev) =>
          prev.map((item) =>
            (item._id === sellerId || item.id === sellerId)
              ? {
                ...item,
                zone:
                  updatedSeller.location.area ||
                  updatedSeller.location.city ||
                  item.zone,
                originalData: {
                  ...(item.originalData || {}),
                  location: updatedSeller.location,
                },
              }
              : item,
          ),
        )
      }

      setIsEditingLocation(false)
      alert("Seller location updated successfully")
    } catch (err) {
      debugError("Error saving seller location:", err)
      alert(err?.response?.data?.message || "Failed to update seller location")
    } finally {
      setSavingLocation(false)
    }
  }

  useEffect(() => {
    if (!isEditingLocation || !selectedSeller) return

    const sourceSeller = sellerDetails || selectedSeller?.originalData || selectedSeller
    const initialForm = normalizeLocationFormFromSeller(sourceSeller)
    setLocationForm(initialForm)
    setLocationSearchValue(initialForm.formattedAddress || "")
    setLocationSuggestions([])
    setShowLocationSuggestions(false)
    setIsSearchingLocation(false)
    setLocationEditError("")

    setZonesLoading(true)
    adminAPI.getZones({ limit: 1000 })
      .then((res) => {
        const list = res?.data?.data?.zones || res?.data?.data?.data?.zones || res?.data?.data?.zones || res?.data?.data || []
        setZones(Array.isArray(list) ? list : [])
      })
      .catch(() => setZones([]))
      .finally(() => setZonesLoading(false))

    // Init dropdown autocomplete after mount.
    requestAnimationFrame(() => initPlacesAutocomplete())

    return () => {
      if (suggestionsDebounceRef.current) {
        clearTimeout(suggestionsDebounceRef.current)
        suggestionsDebounceRef.current = null
      }
      autocompleteServiceRef.current = null
      placesServiceRef.current = null
      placesSessionTokenRef.current = null
      suppressSuggestionFetchRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditingLocation, selectedSeller, sellerDetails?._id])

  useEffect(() => {
    if (!isEditingLocation) return

    if (suppressSuggestionFetchRef.current) {
      suppressSuggestionFetchRef.current = false
      return
    }

    const q = String(locationSearchValue || "").trim()
    if (q.length < 3) {
      if (suggestionsDebounceRef.current) {
        clearTimeout(suggestionsDebounceRef.current)
        suggestionsDebounceRef.current = null
      }
      setLocationSuggestions([])
      setIsSearchingLocation(false)
      if (window.google?.maps?.places?.AutocompleteSessionToken) {
        placesSessionTokenRef.current = new window.google.maps.places.AutocompleteSessionToken()
      }
      return
    }

    if (suggestionsDebounceRef.current) {
      clearTimeout(suggestionsDebounceRef.current)
    }

    suggestionsDebounceRef.current = setTimeout(async () => {
      try {
        setIsSearchingLocation(true)
        await initPlacesAutocomplete()

        if (!placesSessionTokenRef.current && window.google?.maps?.places?.AutocompleteSessionToken) {
          placesSessionTokenRef.current = new window.google.maps.places.AutocompleteSessionToken()
        }

        const googleSuggestions = await fetchLocationSuggestions(q)
        if (googleSuggestions.length > 0) return

        const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=6&q=${encodeURIComponent(q)}&countrycodes=in`
        const res = await fetch(url, { headers: { Accept: "application/json" } })
        const json = await res.json()
        const mappedFallback = (Array.isArray(json) ? json : []).map((result) => ({
          id: `n-${result.place_id}`,
          display: result.display_name || "",
          lat: Number(result.lat),
          lng: Number(result.lon),
          addr: result.address || {},
          source: "nominatim",
        }))
        setLocationSuggestions(mappedFallback)
      } catch (err) {
        debugError("Location prediction search failed:", err)
        setLocationSuggestions([])
      } finally {
        setIsSearchingLocation(false)
      }
    }, 400)

    return () => {
      if (suggestionsDebounceRef.current) {
        clearTimeout(suggestionsDebounceRef.current)
        suggestionsDebounceRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationSearchValue, isEditingLocation])

  const getDetailsEditSource = () => {
    return sellerDetails || selectedSeller?.originalData || selectedSeller || null
  }

  const buildDetailsFormFromSeller = (seller) => {
    if (!seller) {
      return {
        name: "",
        ownerName: "",
        ownerEmail: "",
        ownerPhone: "",
        primaryContactNumber: "",
        email: "",
        estimatedDeliveryTime: "",
        openingTime: "",
        closingTime: "",
        isActive: true,
      }
    }

    const openingTimeValue =
      seller.openingTime ||
      seller.deliveryTimings?.openingTime ||
      seller.onboarding?.step2?.deliveryTimings?.openingTime ||
      ""
    const closingTimeValue =
      seller.closingTime ||
      seller.deliveryTimings?.closingTime ||
      seller.onboarding?.step2?.deliveryTimings?.closingTime ||
      ""
    const estimatedDeliveryTimeValue =
      seller.estimatedDeliveryTime ||
      seller.onboarding?.step4?.estimatedDeliveryTime ||
      ""

    return {
      name: seller.sellerName || seller.name || "",
      ownerName: seller.ownerName || "",
      ownerEmail: seller.ownerEmail || "",
      ownerPhone: seller.ownerPhone || seller.phone || "",
      primaryContactNumber: seller.primaryContactNumber || seller.ownerPhone || "",
      email: seller.email || seller.ownerEmail || "",
      estimatedDeliveryTime: estimatedDeliveryTimeValue,
      openingTime: openingTimeValue,
      closingTime: closingTimeValue,
      isActive: seller.isActive !== false,
    }
  }

  const handleStartEditDetails = () => {
    const source = getDetailsEditSource()
    setDetailsForm(buildDetailsFormFromSeller(source))
    setProfileImageFile(null)
    setProfileImagePreview(getPrimarySellerImage(source))
    setIsEditingLocation(true)
    setIsEditingDetails(true)
  }

  const handleCancelEditDetails = () => {
    setIsEditingDetails(false)
    setIsEditingLocation(false)
    setProfileImageFile(null)
    setProfileImagePreview("")
    setLocationSuggestions([])
    setShowLocationSuggestions(false)
    setIsSearchingLocation(false)
  }

  const handleSaveDetails = async () => {
    if (!selectedSeller) return
    const sellerId = selectedSeller._id || selectedSeller.id

    try {
      setSavingDetails(true)

      let profileImage = undefined
      if (profileImageFile) {
        const uploadRes = await uploadAPI.uploadMedia(profileImageFile, {
          folder: "sellers/profile",
        })
        const media = uploadRes?.data?.data?.file || uploadRes?.data?.data || uploadRes?.data?.file
        if (media?.url) {
          profileImage = { url: media.url, publicId: media.publicId || media.public_id }
        }
      }

      const normalizedOpeningTime = normalizeTimeValue(detailsForm.openingTime.trim())
      const normalizedClosingTime = normalizeTimeValue(detailsForm.closingTime.trim())
      const openingMinutes = timeToMinutes(normalizedOpeningTime)
      const closingMinutes = timeToMinutes(normalizedClosingTime)
      if (openingMinutes !== null && closingMinutes !== null) {
        if (openingMinutes === closingMinutes) {
          alert("Opening time and closing time cannot be same")
          return
        }
        if (closingMinutes < openingMinutes) {
          alert("Closing time cannot be less than opening time")
          return
        }
      }

      const payload = {
        name: detailsForm.name.trim(),
        ownerName: detailsForm.ownerName.trim(),
        ownerEmail: detailsForm.ownerEmail.trim(),
        ownerPhone: detailsForm.ownerPhone.trim(),
        primaryContactNumber: detailsForm.primaryContactNumber.trim(),
        email: detailsForm.email.trim(),
        estimatedDeliveryTime: detailsForm.estimatedDeliveryTime.trim(),
        openingTime: normalizedOpeningTime,
        closingTime: normalizedClosingTime,
        isActive: detailsForm.isActive,
      }

      if (profileImage) {
        payload.profileImage = profileImage
      }

      const response = await adminAPI.updateSeller(sellerId, payload)
      const updatedSeller = response?.data?.data?.seller

      if (updatedSeller) {
        setSellerDetails(updatedSeller)
        setSellers((prev) =>
          prev.map((item) =>
            (item._id === sellerId || item.id === sellerId)
              ? {
                ...item,
                name: updatedSeller.name || item.name,
                ownerName: updatedSeller.ownerName || item.ownerName,
                ownerPhone: updatedSeller.ownerPhone || updatedSeller.phone || item.ownerPhone,
                zone: updatedSeller.location?.area || updatedSeller.location?.city || item.zone,
                isActive: updatedSeller.isActive !== false,
                approvalStatus: normalizeApprovalStatus(updatedSeller),
                logo: getPrimarySellerImage(updatedSeller, item.logo),
                originalData: {
                  ...(item.originalData || {}),
                  ...updatedSeller,
                },
              }
              : item,
          ),
        )
      }

      setIsEditingDetails(false)
      setIsEditingLocation(false)
      setProfileImageFile(null)
      setLocationSuggestions([])
      setShowLocationSuggestions(false)
      setIsSearchingLocation(false)
      alert("Seller details updated successfully")
    } catch (err) {
      debugError("Error updating seller details:", err)
      alert(err?.response?.data?.message || "Failed to update seller details")
    } finally {
      setSavingDetails(false)
    }
  }

  const closeDetailsModal = () => {
    setIsEditingDetails(false)
    setProfileImageFile(null)
    setProfileImagePreview("")
    setIsEditingLocation(false)
    setLocationEditError("")
    setLocationSuggestions([])
    setShowLocationSuggestions(false)
    setIsSearchingLocation(false)
    setSelectedSeller(null)
    setSellerDetails(null)
    setSellerOutletTimings(null)
  }

  // Handle ban/unban seller
  const handleBanSeller = (seller) => {
    const isBanned = !seller.isActive
    setBanConfirmDialog({
      seller,
      action: isBanned ? 'unban' : 'ban'
    })
  }

  const confirmBanSeller = async () => {
    if (!banConfirmDialog) return

    const { seller, action } = banConfirmDialog
    const isBanning = action === 'ban'
    const newStatus = !isBanning // false for ban, true for unban
    // Ban = suspend; the seller sees this reason. Unban needs a note too.
    const reason = window.prompt(isBanning ? 'Why is this store being suspended? (the seller sees this)' : 'Reason for reactivating this store')
    if (reason === null) return
    if (!reason.trim()) {
      alert('A reason is required')
      return
    }

    try {
      setBanning(true)
      const sellerId = seller._id || seller.id

      // Update seller status via API
      try {
        await adminAPI.updateSellerStatus(sellerId, newStatus, reason)

        // Update local state on success
        setSellers(prevSellers =>
          prevSellers.map(r =>
            r.id === seller.id || r._id === seller._id
              ? { ...r, isActive: newStatus }
              : r
          )
        )

        // Close dialog
        setBanConfirmDialog(null)

        // Show success message
        debugLog(`Seller ${isBanning ? 'banned' : 'unbanned'} successfully`)
      } catch (apiErr) {
        debugError("API Error:", apiErr)
        setBanConfirmDialog(null)
        alert(apiErr?.response?.data?.message || `Could not ${isBanning ? 'suspend' : 'reactivate'} this store.`)
      }

    } catch (err) {
      debugError("Error banning/unbanning seller:", err)
      alert(`Failed to ${action} seller. Please try again.`)
    } finally {
      setBanning(false)
    }
  }

  const cancelBanSeller = () => {
    setBanConfirmDialog(null)
  }

  // Handle delete seller
  const handleDeleteSeller = (seller) => {
    setDeleteConfirmDialog({ seller })
  }

  const confirmDeleteSeller = async () => {
    if (!deleteConfirmDialog) return

    const { seller } = deleteConfirmDialog

    try {
      setDeleting(true)
      const sellerId = seller._id || seller.id

      // Delete seller via API
      try {
        await adminAPI.deleteSeller(sellerId)

        // Remove from local state on success
        setSellers(prevSellers =>
          prevSellers.filter(r =>
            r.id !== seller.id && r._id !== seller._id
          )
        )

        // Close dialog
        setDeleteConfirmDialog(null)

        // Show success message
        alert(`Seller "${seller.name}" moved to Deleted Sellers.`)
      } catch (apiErr) {
        debugError("API Error:", apiErr)
        alert(apiErr.response?.data?.message || "Failed to delete seller. Please try again.")
      }

    } catch (err) {
      debugError("Error deleting seller:", err)
      alert("Failed to delete seller. Please try again.")
    } finally {
      setDeleting(false)
    }
  }

  const cancelDeleteSeller = () => {
    setDeleteConfirmDialog(null)
  }

  // Handle export functionality
  const loadSellersExportUtils = () =>
    import("@store/components/admin/sellers/sellersExportUtils")

  const handleExport = async () => {
    const dataToExport = filteredSellers.length > 0 ? filteredSellers : sellers
    const filename = "sellers_list"
    const utils = await loadSellersExportUtils()
    utils.exportSellersToPDF(dataToExport, filename)
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="max-w-7xl mx-auto">
        {/* Page Header */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 mb-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-4">
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold text-slate-900">Sellers List <span className="text-base font-medium text-slate-500">({panelLabel} channel)</span></h1>
            </div>

          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
          {/* Total Sellers */}
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-slate-600 mb-1">Total sellers</p>
                <p className="text-2xl font-bold text-slate-900">{sellerStats.total || totalSellers}</p>
              </div>
              <div className="w-12 h-12 rounded-lg bg-blue-100 flex items-center justify-center">
                <img src={locationIcon} alt="Location" className="w-8 h-8" />
              </div>
            </div>
          </div>

          {/* Active Sellers */}
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-slate-600 mb-1">Active sellers</p>
                <p className="text-2xl font-bold text-slate-900">{activeSellers}</p>
              </div>
              <div className="w-12 h-12 rounded-lg bg-green-100 flex items-center justify-center">
                <img src={sellerIcon} alt="Seller" className="w-8 h-8" />
              </div>
            </div>
          </div>

          {/* Inactive Sellers */}
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-slate-600 mb-1">Inactive sellers</p>
                <p className="text-2xl font-bold text-slate-900">{inactiveSellers}</p>
              </div>
              <div className="w-12 h-12 rounded-lg bg-red-100 flex items-center justify-center">
                <img src={inactiveIcon} alt="Inactive" className="w-8 h-8" />
              </div>
            </div>
          </div>
        </div>

        {/* Sellers List Section */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold text-slate-900">Sellers List</h2>
              <span className="px-3 py-1 rounded-full text-sm font-semibold bg-slate-100 text-slate-700">
                {totalSellers}
              </span>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={() => navigate(`${adminBase}/sellers/add`)}
                className="px-4 py-2.5 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-2 transition-all"
              >
                <Plus className="w-4 h-4" />
                <span>Add Seller</span>
              </button>
              <div className="relative flex-1 sm:flex-initial min-w-[250px]">
                <input
                  type="text"
                  placeholder="Ex: search by Seller name, owner, or phone"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-10 pr-4 py-2.5 w-full text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              </div>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-2 transition-all">
                    <Download className="w-4 h-4" />
                    <span>Export</span>
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 bg-white border border-slate-200 rounded-lg shadow-lg z-50 animate-in fade-in-0 zoom-in-95 duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95">
                  <DropdownMenuLabel>Export Format</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleExport} className="cursor-pointer flex items-center gap-2">
                    <FileText className="w-4 h-4" />
                    PDF
                  </DropdownMenuItem>
                  <DropdownMenuItem 
                    onClick={async () => {
                      const dataToExport = filteredSellers.length > 0 ? filteredSellers : sellers
                      const filename = "sellers_list"
                      const utils = await loadSellersExportUtils()
                      utils.exportSellersToExcel(dataToExport, filename)
                    }} 
                    className="cursor-pointer flex items-center gap-2"
                  >
                    <FileSpreadsheet className="w-4 h-4" />
                    Excel
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <div className="text-sm text-slate-600 mb-4">
            {loading
              ? "Loading..."
              : `Showing ${showingFrom}-${showingTo} of ${totalSellers} sellers`}
          </div>

          {/* Table */}
          <div className="overflow-x-auto">
            {loading ? (
              <div className="flex items-center justify-center py-20">
                <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
                <span className="ml-3 text-slate-600">Loading sellers...</span>
              </div>
            ) : error ? (
              <div className="flex flex-col items-center justify-center py-20">
                <p className="text-lg font-semibold text-red-600 mb-1">Error Loading Data</p>
                <p className="text-sm text-slate-500 mb-4">{error}</p>
                <button
                  type="button"
                  onClick={() => navigate("/admin/login", { replace: true, state: { from: `${adminBase}/sellers` } })}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                >
                  Log in as admin
                </button>
              </div>
            ) : (
              <table className="w-full">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('sl')}
                    >
                      <div className="flex items-center gap-1">
                        <span>SL</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'sl' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('name')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Seller Info</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'name' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('owner')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Owner Info</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'owner' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('zone')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Zone</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'zone' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('rating')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Rating</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'rating' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th
                      className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider cursor-pointer hover:bg-slate-100 transition-colors"
                      onClick={() => handleSort('status')}
                    >
                      <div className="flex items-center gap-1">
                        <span>Status</span>
                        <ArrowUpDown className={`w-3 h-3 ${sortConfig.key === 'status' ? 'text-blue-600' : 'text-slate-400'}`} />
                      </div>
                    </th>
                    <th className="px-6 py-4 text-left text-[10px] font-bold text-slate-700 uppercase tracking-wider">Channels</th>
                    <th className="px-6 py-4 text-center text-[10px] font-bold text-slate-700 uppercase tracking-wider">Action</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-slate-100">
                  {filteredSellers.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-6 py-20 text-center">
                        <div className="flex flex-col items-center justify-center">
                          <p className="text-lg font-semibold text-slate-700 mb-1">No Data Found</p>
                          <p className="text-sm text-slate-500">No sellers match your search</p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredSellers.map((seller, index) => (
                      <tr
                        key={seller.id}
                        className="hover:bg-slate-50 transition-colors"
                      >
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span className="text-sm font-medium text-slate-700">{(page - 1) * PAGE_SIZE + index + 1}</span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-3">
                            <div 
                              className="w-10 h-10 rounded-full overflow-hidden bg-slate-100 flex items-center justify-center shrink-0 cursor-pointer hover:opacity-80 transition-all border border-slate-100"
                              onClick={() => handleViewDetails(seller)}
                            >
                              <img
                                src={seller.logo}
                                alt={seller.name}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  e.target.src = PLACEHOLDER_40
                                }}
                              />
                            </div>
                            <div className="flex flex-col">
                              <span 
                                className="text-sm font-medium text-slate-900 cursor-pointer hover:text-blue-600 transition-colors"
                                onClick={() => handleViewDetails(seller)}
                              >
                                {seller.name}
                              </span>
                              <span className="text-xs text-slate-500">ID #{formatSellerId(seller.originalData?.sellerId || seller.originalData?._id || seller._id || seller.id)}</span>
                              <span className="text-xs text-slate-500">{renderStars(seller.rating)}</span>
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-col">
                            <span className="text-sm font-medium text-slate-900">{seller.ownerName}</span>
                            <span className="text-xs text-slate-500">{formatPhone(seller.ownerPhone)}</span>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span className="text-sm text-slate-700">{seller.zone}</span>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                            <span className="text-sm font-semibold text-slate-900">
                              {(Number(seller.rating) || 0).toFixed(1)}
                            </span>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex flex-col gap-1">
                            <span className={`inline-flex w-fit items-center rounded-full px-2.5 py-1 text-xs font-semibold ${approvalStatusBadgeClass(seller.approvalStatus)}`}>
                              {approvalStatusLabel(seller.approvalStatus)}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              Outlet: {seller.isActive ? "Active" : "Inactive"}
                            </span>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <ChannelStatusBadges seller={seller.originalData} />
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={() => handleViewDetails(seller)}
                              className="p-1.5 rounded text-blue-600 hover:bg-blue-50 transition-colors"
                              title="View Details"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleBanSeller(seller)}
                              className={`p-1.5 rounded transition-colors ${!seller.isActive
                                ? "text-green-600 hover:bg-green-50"
                                : "text-red-600 hover:bg-red-50"
                                }`}
                              title={!seller.isActive ? "Unban Seller" : "Ban Seller"}
                            >
                              <ShieldX className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleDeleteSeller(seller)}
                              className="p-1.5 rounded text-red-600 hover:bg-red-50 transition-colors"
                              title="Delete Seller"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>

          {!loading && totalSellers > PAGE_SIZE ? (
            <div className="mt-6 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-200 pt-4">
              <p className="text-sm text-slate-600">
                Page {page} of {totalPages}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-200 text-sm disabled:opacity-50 hover:bg-slate-50"
                >
                  <ChevronLeft className="w-4 h-4" />
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-200 text-sm disabled:opacity-50 hover:bg-slate-50"
                >
                  Next
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Seller Details Modal */}
      {selectedSeller && (
        <div
          className="fixed inset-0 bg-slate-900/10 backdrop-blur-md z-100 flex items-center justify-center p-4 lg:p-8 transition-all duration-300"
          onClick={closeDetailsModal}
        >
          <div
            className="bg-white rounded-3xl shadow-[0_32px_64px_-12px_rgba(0,0,0,0.14)] border border-slate-200/60 max-w-4xl w-full max-h-[92vh] overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-400"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-8 py-6 border-b border-slate-100 flex items-center justify-between bg-white/80 backdrop-blur-md sticky top-0 z-10">
              <div>
                <h2 className="text-2xl font-bold text-slate-900">Seller Details</h2>
                <p className="text-sm text-slate-500 mt-1">Detailed overview and information</p>
              </div>
              <div className="flex items-center gap-2">
                {!isEditingDetails ? (
                  <button
                    onClick={handleStartEditDetails}
                    className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors"
                  >
                    Edit Details
                  </button>
                ) : (
                  <>
                    <button
                      onClick={handleCancelEditDetails}
                      disabled={savingDetails}
                      className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium transition-colors disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleSaveDetails}
                      disabled={savingDetails}
                      className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors disabled:opacity-60 flex items-center gap-2"
                    >
                      {savingDetails && <Loader2 className="w-4 h-4 animate-spin" />}
                      {savingDetails ? "Saving..." : "Save Changes"}
                    </button>
                  </>
                )}
                <button
                  onClick={closeDetailsModal}
                  className="p-2.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-all duration-200 bg-slate-50"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Content - Scrollable area */}
            <div className="p-8 overflow-y-auto">
              {loadingDetails && (
                <div className="flex flex-col items-center justify-center py-24">
                  <div className="relative">
                    <div className="w-12 h-12 rounded-full border-4 border-slate-100"></div>
                    <div className="absolute inset-0 w-12 h-12 rounded-full border-4 border-blue-600 border-t-transparent animate-spin"></div>
                  </div>
                  <span className="mt-4 text-slate-500 font-medium tracking-wide">Fetching seller data...</span>
                </div>
              )}
              {!loadingDetails && isEditingDetails && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="md:col-span-2">
                      <p className="text-xs text-slate-500 mb-2">Profile Image</p>
                      <div className="flex items-center gap-4">
                        <div className="w-24 h-24 rounded-xl overflow-hidden bg-slate-100 border border-slate-200">
                          {profileImagePreview ? (
                            <img src={profileImagePreview} alt="Profile preview" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-slate-400">
                              <ImageIcon className="w-6 h-6" />
                            </div>
                          )}
                        </div>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            setProfileImageFile(file || null)
                            if (file) {
                              const localUrl = URL.createObjectURL(file)
                              setProfileImagePreview(localUrl)
                            }
                          }}
                          className="block w-full text-sm text-slate-700 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-slate-100 file:text-slate-700 hover:file:bg-slate-200"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Seller Name</label>
                      <input type="text" value={detailsForm.name} onChange={(e) => setDetailsForm((prev) => ({ ...prev, name: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Seller Email</label>
                      <input type="email" value={detailsForm.email} onChange={(e) => setDetailsForm((prev) => ({ ...prev, email: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Owner Name</label>
                      <input type="text" value={detailsForm.ownerName} onChange={(e) => setDetailsForm((prev) => ({ ...prev, ownerName: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Owner Email</label>
                      <input type="email" value={detailsForm.ownerEmail} onChange={(e) => setDetailsForm((prev) => ({ ...prev, ownerEmail: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Owner Phone</label>
                      <input type="text" value={detailsForm.ownerPhone} onChange={(e) => setDetailsForm((prev) => ({ ...prev, ownerPhone: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Primary Contact</label>
                      <input type="text" value={detailsForm.primaryContactNumber} onChange={(e) => setDetailsForm((prev) => ({ ...prev, primaryContactNumber: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Opening Time</label>
                      <input type="text" value={detailsForm.openingTime} onChange={(e) => setDetailsForm((prev) => ({ ...prev, openingTime: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Closing Time</label>
                      <input type="text" value={detailsForm.closingTime} onChange={(e) => setDetailsForm((prev) => ({ ...prev, closingTime: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 mb-1">Estimated Delivery Time</label>
                      <input type="text" value={detailsForm.estimatedDeliveryTime} onChange={(e) => setDetailsForm((prev) => ({ ...prev, estimatedDeliveryTime: e.target.value }))} className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm" />
                    </div>
                  </div>

                  {isEditingLocation && (
                    <div className="border border-indigo-100 bg-indigo-50/40 rounded-2xl p-4 space-y-4">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <h4 className="text-base font-semibold text-slate-900">Location Editor</h4>
                          <p className="text-xs text-indigo-700 mt-1">
                            Update seller location using dropdown suggestions and service zone selection.
                          </p>
                        </div>
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-white text-indigo-700 text-xs font-semibold">
                          <Settings className="w-3.5 h-3.5" />
                          Editing Live
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="md:col-span-2">
                          <label className="block text-xs text-slate-600 mb-1 font-semibold">Service Zone*</label>
                          <select
                            value={locationForm.zoneId || ""}
                            onChange={(e) => setLocationForm((prev) => ({ ...prev, zoneId: e.target.value }))}
                            className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                          >
                            <option value="">{zonesLoading ? "Loading zones..." : "Select a zone"}</option>
                            {zones.map((z) => (
                              <option key={z._id || z.id} value={z._id || z.id}>
                                {z.name || z.zoneName || z.serviceLocation || "Zone"}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="md:col-span-2">
                          <label className="block text-xs text-slate-600 mb-1 font-semibold">Search location*</label>
                          <div className="relative">
                            <input
                              ref={locationSearchInputRef}
                              type="text"
                              value={locationSearchValue}
                              onChange={handleLocationSearchChange}
                              onFocus={() => {
                                if (locationSuggestions.length > 0) setShowLocationSuggestions(true)
                              }}
                              onBlur={() => {
                                setTimeout(() => setShowLocationSuggestions(false), 150)
                              }}
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm pr-10"
                              placeholder="Start typing your seller address..."
                            />
                            {isSearchingLocation && (
                              <div className="absolute right-3 top-1/2 -translate-y-1/2">
                                <div className="animate-spin rounded-full h-4 w-4 border-2 border-indigo-500 border-t-transparent" />
                              </div>
                            )}
                            {showLocationSuggestions && locationSuggestions.length > 0 && (
                              <div className="absolute left-0 right-0 top-full mt-2 rounded-2xl border border-slate-200 bg-white shadow-[0_18px_48px_rgba(15,23,42,0.14)] z-50 overflow-hidden max-h-60 overflow-y-auto">
                                {locationSuggestions.map((suggestion) => (
                                  <button
                                    key={suggestion.id || suggestion.placeId || suggestion.display}
                                    type="button"
                                    onMouseDown={(event) => {
                                      event.preventDefault()
                                      handleLocationSuggestionSelect(suggestion)
                                    }}
                                    className="w-full px-4 py-3 text-left hover:bg-slate-50 transition-colors border-b border-slate-100 last:border-b-0"
                                  >
                                    <span className="flex items-start gap-3">
                                      <MapPin className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                                      <span className="min-w-0">
                                        <span className="block text-sm font-medium text-slate-900 truncate">
                                          {suggestion.mainText || suggestion.display}
                                        </span>
                                        <span className="block text-xs text-slate-500 truncate">
                                          {suggestion.secondaryText || suggestion.display}
                                        </span>
                                      </span>
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 mt-1">
                            Same suggestion flow as onboarding. Select from dropdown to auto-fill address and coordinates.
                          </p>
                        </div>

                        <div className="md:col-span-2">
                          <label className="block text-xs text-slate-500 mb-1">Formatted Address</label>
                          <input
                            type="text"
                            value={locationForm.formattedAddress}
                            readOnly
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-500 mb-1">Area</label>
                          <input
                            type="text"
                            value={locationForm.area}
                            readOnly
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-500 mb-1">City</label>
                          <input
                            type="text"
                            value={locationForm.city}
                            readOnly
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-500 mb-1">State</label>
                          <input
                            type="text"
                            value={locationForm.state}
                            readOnly
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-500 mb-1">Pincode</label>
                          <input
                            type="text"
                            value={locationForm.pincode}
                            readOnly
                            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm"
                          />
                        </div>
                        <div className="md:col-span-2">
                          <label className="block text-xs text-slate-500 mb-1">Landmark (optional)</label>
                          <input
                            type="text"
                            value={locationForm.landmark}
                            onChange={(e) => setLocationForm((prev) => ({ ...prev, landmark: e.target.value }))}
                            className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                          />
                        </div>
                      </div>

                      {locationEditError && <p className="text-xs text-red-600">{locationEditError}</p>}
                      <div className="flex justify-end">
                        <button
                          onClick={handleSaveLocation}
                          disabled={savingLocation}
                          className={`inline-flex items-center justify-center px-4 py-2 rounded-lg text-sm font-semibold text-white ${savingLocation ? "bg-indigo-300 cursor-not-allowed" : "bg-indigo-600 hover:bg-indigo-700"}`}
                        >
                          {savingLocation ? "Saving..." : "Save Location"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {!loadingDetails && !isEditingDetails && (sellerDetails || selectedSeller) && (() => {
                const r = sellerDetails || selectedSeller?.originalData || selectedSeller
                const detailsApprovalStatus = normalizeApprovalStatus(r)
                const profileImgUrl = getPrimarySellerImage(r)
                const coverImages = Array.isArray(r?.coverImages) ? r.coverImages.map(normalizeImageUrl).filter(Boolean) : []
                const hasFlatAddress = r?.addressLine1 || r?.area || r?.city || r?.state || r?.pincode
                const flatAddress = [r?.addressLine1, r?.addressLine2, r?.area, r?.city, r?.state, r?.pincode, r?.landmark].filter(Boolean).join(", ")
                const menuImages = Array.isArray(r?.menuImages) ? r.menuImages.map(normalizeImageUrl).filter(Boolean) : []
                // Premises gallery: what the rider is shown at pickup. It was the one
                // image field this modal never surfaced, so an admin could not tell
                // whether a seller had usable pickup photos without opening the edit page.
                const galleryImages = Array.isArray(r?.galleryImages) ? r.galleryImages.map(normalizeImageUrl).filter(Boolean) : []
                const outletTimingsByDay =
                  sellerOutletTimings && typeof sellerOutletTimings === "object" && !Array.isArray(sellerOutletTimings)
                    ? sellerOutletTimings
                    : null
                const outletDayRows = outletTimingsByDay
                  ? DAY_ORDER
                    .map((day) => {
                      const dayData = outletTimingsByDay?.[day]
                      if (!dayData || typeof dayData !== "object") return null
                      const isOpen = dayData.isOpen !== false
                      return {
                        day,
                        isOpen,
                        openingTime: isOpen ? dayData.openingTime || "" : "",
                        closingTime: isOpen ? dayData.closingTime || "" : "",
                      }
                    })
                    .filter(Boolean)
                  : []
                const openDaysVal =
                  (Array.isArray(r?.openDays) && r.openDays.length ? r.openDays : null) ||
                  (Array.isArray(r?.onboarding?.step2?.openDays) && r.onboarding.step2.openDays.length ? r.onboarding.step2.openDays : null) ||
                  null
                const offerVal = r?.offer || r?.onboarding?.step4?.offer || ""
                const estimatedDeliveryTimeVal = r?.estimatedDeliveryTime || r?.onboarding?.step4?.estimatedDeliveryTime || ""
                const featuredDishVal = r?.featuredDish || r?.onboarding?.step4?.featuredDish || ""
                const featuredPriceVal = r?.featuredPrice ?? r?.onboarding?.step4?.featuredPrice
                const panDocumentUrl = typeof r?.panImage === "string" ? r.panImage : (r?.panImage?.url || r?.onboarding?.step3?.pan?.image?.url || "")
                const gstDocumentUrl = typeof r?.gstImage === "string" ? r.gstImage : (r?.gstImage?.url || r?.onboarding?.step3?.gst?.image?.url || "")
                const fssaiDocumentUrl = typeof r?.fssaiImage === "string" ? r.fssaiImage : (r?.fssaiImage?.url || r?.onboarding?.step3?.fssai?.image?.url || "")
                const hasPanSection = Boolean(r?.panNumber || r?.nameOnPan || panDocumentUrl || r?.onboarding?.step3?.pan?.panNumber || r?.onboarding?.step3?.pan?.nameOnPan)
                const hasGstSection = Boolean(
                  r?.gstNumber ||
                  r?.gstLegalName ||
                  r?.gstAddress ||
                  gstDocumentUrl ||
                  r?.onboarding?.step3?.gst?.gstNumber ||
                  r?.onboarding?.step3?.gst?.legalName ||
                  r?.onboarding?.step3?.gst?.address
                )
                const hasFssaiSection = Boolean(
                  r?.fssaiNumber ||
                  r?.fssaiExpiry ||
                  fssaiDocumentUrl ||
                  r?.onboarding?.step3?.fssai?.registrationNumber ||
                  r?.onboarding?.step3?.fssai?.expiryDate
                )
                const hasBankSection = Boolean(
                  r?.accountNumber ||
                  r?.ifscCode ||
                  r?.accountHolderName ||
                  r?.accountType ||
                  r?.onboarding?.step3?.bank?.accountNumber ||
                  r?.onboarding?.step3?.bank?.ifscCode ||
                  r?.onboarding?.step3?.bank?.accountHolderName ||
                  r?.onboarding?.step3?.bank?.accountType
                )
                const hasRegistrationDocuments = hasPanSection || hasGstSection || hasFssaiSection || hasBankSection
                return (
                <div className="space-y-10">
                  {/* Sales channels: approve / reject per channel (account KYC approval is separate) */}
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 mb-3">Sales channels</h3>
                    <SellerChannelsPanel
                      seller={r}
                      onUpdated={(next) => {
                        setSellerDetails(next)
                        setSellers((prev) => prev.map((s) => (s._id && s._id === next._id ? { ...s, originalData: { ...s.originalData, channels: next.channels } } : s)))
                      }}
                    />
                  </div>
                  {/* Seller Basic Info */}
                  <div className="flex flex-col md:flex-row items-center md:items-start gap-8">
                    <div className="w-32 h-32 rounded-3xl overflow-hidden bg-slate-50 shrink-0 shadow-inner group">
                      <img
                        src={profileImgUrl || PLACEHOLDER_128}
                        alt={r?.sellerName || r?.name || "Seller"}
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110"
                        onError={(e) => {
                          e.target.src = PLACEHOLDER_128
                        }}
                      />
                    </div>
                    <div className="flex-1 text-center md:text-left pt-2">
                      <div className="flex flex-col md:flex-row md:items-center gap-3 mb-4">
                        <h3 className="text-3xl font-extrabold text-slate-900 tracking-tight">
                          {r?.sellerName || r?.name || "N/A"}
                        </h3>
                        <div className="flex items-center justify-center md:justify-start gap-2">
                          <span className={`px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider ${r?.isActive !== false ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                            {r?.isActive !== false ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-center md:justify-start gap-6 flex-wrap">
                        {(r?.ratings?.average != null) && (
                          <div className="flex items-center gap-1.5 px-3 py-1.5 bg-yellow-50 rounded-xl">
                            <Star className="w-4 h-4 fill-yellow-400 text-yellow-500" />
                            <span className="text-sm font-bold text-yellow-700">
                              {(r.ratings?.average ?? 0).toFixed(1)}
                            </span>
                            <span className="text-xs text-yellow-600/70 ml-1 font-medium">
                              ({(r.ratings?.count ?? 0)} reviews)
                            </span>
                          </div>
                        )}
                        <div className="flex items-center gap-2 text-slate-500 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-100">
                          <Building2 className="w-4 h-4" />
                          <span className="text-xs font-bold tracking-wider">{formatSellerId(r?.sellerId || r?._id)}</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-10">
                    {/* Owner Information */}
                    <div className="space-y-6">
                      <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                        <User className="w-4 h-4 text-blue-600" />
                        <h4 className="text-sm font-bold text-slate-900 uppercase tracking-widest">Owner Information</h4>
                      </div>
                      <div className="space-y-4">
                        <div className="flex items-start gap-4 p-4 rounded-2xl bg-blue-50/30 border border-blue-100/30">
                          <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center shrink-0">
                            <User className="w-5 h-5 text-blue-600" />
                          </div>
                          <div>
                            <p className="text-[10px] text-blue-600 font-bold uppercase tracking-wider mb-0.5">Full Name</p>
                            <p className="text-base font-bold text-slate-800">
                              {r?.ownerName || "N/A"}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-start gap-4 p-4 rounded-2xl bg-emerald-50/30 border border-emerald-100/30">
                          <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center shrink-0">
                            <Phone className="w-5 h-5 text-emerald-600" />
                          </div>
                          <div>
                            <p className="text-[10px] text-emerald-600 font-bold uppercase tracking-wider mb-0.5">Contact Number</p>
                            <p className="text-base font-bold text-slate-800">
                              {r?.ownerPhone || r?.phone || "N/A"}
                            </p>
                          </div>
                        </div>
                        {(r?.ownerEmail || r?.email) && (
                          <div className="flex items-start gap-4 p-4 rounded-2xl bg-indigo-50/30 border border-indigo-100/30">
                            <div className="w-10 h-10 rounded-xl bg-indigo-100 flex items-center justify-center shrink-0">
                              <Mail className="w-5 h-5 text-indigo-600" />
                            </div>
                            <div>
                              <p className="text-[10px] text-indigo-600 font-bold uppercase tracking-wider mb-0.5">Email Address</p>
                              <p className="text-base font-bold text-slate-800">{r.ownerEmail || r.email}</p>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Location & Contact */}
                    <div>
                      <div className="flex items-center justify-between mb-4">
                        <h4 className="text-lg font-semibold text-slate-900">Location & Contact</h4>
                        {isEditingLocation ? (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 text-xs font-semibold">
                            <Settings className="w-3.5 h-3.5" />
                            Editable Below
                          </span>
                        ) : null}
                      </div>
                      <div className="space-y-3">
                        {!isEditingLocation && (r?.location || hasFlatAddress) && (
                          <div className="flex items-start gap-3">
                            <MapPin className="w-5 h-5 text-slate-400 mt-0.5" />
                            <div>
                              <p className="text-xs text-slate-500">Address</p>
                              <p className="text-sm font-medium text-slate-900">
                                {r?.location ? formatLocationAddress(r.location, selectedSeller?.zone) : flatAddress}
                              </p>
                            </div>
                          </div>
                        )}
                        {isEditingLocation && (
                          <p className="text-xs text-indigo-700 font-medium bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2">
                            Location editor is shown at the bottom of this details modal.
                          </p>
                        )}
                        {(r?.primaryContactNumber || r?.phone) && (
                          <div className="flex items-center gap-3">
                            <Phone className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500">Primary Contact</p>
                              <p className="text-sm font-medium text-slate-900">{r.primaryContactNumber || r.phone}</p>
                            </div>
                          </div>
                        )}
                        {(r?.email && !r?.ownerEmail) && (
                          <div className="flex items-center gap-3">
                            <Mail className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500">Seller Email</p>
                              <p className="text-sm font-medium text-slate-900">{r.email}</p>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Timings */}
                  <div className="grid grid-cols-1 gap-6">

                    <div>
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Timings & Status</h4>
                      <div className="space-y-3">
                        {outletDayRows.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Outlet Timings (Day-wise)</p>
                            <div className="space-y-1.5">
                              {outletDayRows.map((slot) => (
                                <div key={slot.day} className="flex items-center justify-between text-sm">
                                  <span className="text-slate-600 font-medium">{slot.day}</span>
                                  <span className="text-slate-900">
                                    {slot.isOpen
                                      ? `${formatTime12Hour(slot.openingTime)} – ${formatTime12Hour(slot.closingTime)}`
                                      : "Closed"}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        {estimatedDeliveryTimeVal && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Estimated Delivery Time</p>
                            <p className="text-sm font-medium text-slate-900">{estimatedDeliveryTimeVal}</p>
                          </div>
                        )}
                        {openDaysVal && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Open Days</p>
                            <div className="flex flex-wrap gap-2">
                              {openDaysVal.map((day, idx) => (
                                <span key={idx} className="px-2 py-1 bg-slate-100 text-slate-700 rounded text-xs font-medium capitalize">{day}</span>
                              ))}
                            </div>
                          </div>
                        )}
                        <div>
                          <p className="text-xs text-slate-500 mb-1">Status</p>
                          <span className={`inline-flex items-center px-3 py-1 rounded-full text-sm font-medium ${approvalStatusBadgeClass(detailsApprovalStatus)}`}>
                            {approvalStatusLabel(detailsApprovalStatus)}
                          </span>
                          <p className="mt-2 text-xs text-slate-500">
                            Outlet: {(r?.isActive !== false) ? "Active" : "Inactive"}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Media */}
                  {(profileImgUrl || coverImages.length > 0 || galleryImages.length > 0 || menuImages.length > 0) && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Media</h4>
                      <div className="space-y-4">
                        {profileImgUrl && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Profile Image</p>
                            <a
                              href={profileImgUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700"
                            >
                              <ImageIcon className="w-4 h-4" />
                              <span>View Profile Image</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        )}
                        {coverImages.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Seller Photos</p>
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                              {coverImages.map((url, idx) => (
                                <a
                                  key={`${url}-${idx}`}
                                  href={url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="relative aspect-4/5 rounded-lg overflow-hidden border border-slate-200 bg-slate-50 hover:border-slate-300"
                                  title="Open seller photo"
                                >
                                  <img
                                    src={url}
                                    alt={`Seller ${idx + 1}`}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                    onError={(e) => {
                                      e.target.style.display = "none"
                                    }}
                                  />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                        {galleryImages.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">
                              Premises Gallery ({galleryImages.length}) &mdash; shown to the delivery partner at pickup
                            </p>
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                              {galleryImages.map((url, idx) => (
                                <a
                                  key={`${url}-${idx}`}
                                  href={url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="relative aspect-4/5 rounded-lg overflow-hidden border border-slate-200 bg-slate-50 hover:border-slate-300"
                                  title="Open premises photo"
                                >
                                  <img
                                    src={url}
                                    alt={`Premises ${idx + 1}`}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                    onError={(e) => {
                                      e.target.style.display = "none"
                                    }}
                                  />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                        {menuImages.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Menu Images</p>
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                              {menuImages.map((url, idx) => (
                                <a
                                  key={`${url}-${idx}`}
                                  href={url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="relative aspect-4/5 rounded-lg overflow-hidden border border-slate-200 bg-slate-50 hover:border-slate-300"
                                  title="Open menu image"
                                >
                                  <img
                                    src={url}
                                    alt={`Menu ${idx + 1}`}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                    onError={(e) => {
                                      e.target.style.display = "none"
                                    }}
                                  />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Registration Information */}
                  {(r?.createdAt || r?.updatedAt) && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Information</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        {r.createdAt && (
                          <div className="flex items-center gap-3">
                            <Calendar className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500 mb-1">Registration Date & Time</p>
                              <p className="font-medium text-slate-900">
                                {new Date(r.createdAt).toLocaleString('en-IN', {
                                  year: 'numeric',
                                  month: 'long',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </p>
                            </div>
                          </div>
                        )}
                        {r.updatedAt && (
                          <div className="flex items-center gap-3">
                            <Calendar className="w-5 h-5 text-slate-400" />
                            <div>
                              <p className="text-xs text-slate-500 mb-1">Last Updated</p>
                              <p className="font-medium text-slate-900">
                                {new Date(r.updatedAt).toLocaleString('en-IN', {
                                  year: 'numeric',
                                  month: 'long',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </p>
                            </div>
                          </div>
                        )}
                        {r.sellerId && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Seller ID</p>
                            <p className="font-medium text-slate-900">{formatSellerId(r.sellerId)}</p>
                          </div>
                        )}
                        {r.slug && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Slug</p>
                            <p className="font-medium text-slate-900">{r.slug}</p>
                          </div>
                        )}
                        {r.phoneVerified !== undefined && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Phone Verified</p>
                            <p className="font-medium text-slate-900">{r.phoneVerified ? "Yes" : "No"}</p>
                          </div>
                        )}
                        {r.signupMethod && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Signup Method</p>
                            <p className="font-medium text-slate-900 capitalize">{r.signupMethod}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Registration Documents - flat (PAN, GST, FSSAI, Bank) or onboarding.step3 */}
                  {hasRegistrationDocuments && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Documents</h4>
                      <div className="space-y-6">
                        {/* PAN – flat or onboarding.step3 */}
                        {hasPanSection && (
                          <div className="bg-slate-50 rounded-lg p-4">
                            <h5 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
                              <FileText className="w-4 h-4" />
                              PAN Details
                            </h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                              {(r.panNumber || r?.onboarding?.step3?.pan?.panNumber) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">PAN Number</p>
                                  <p className="font-medium text-slate-900">{r.panNumber || r.onboarding?.step3?.pan?.panNumber}</p>
                                </div>
                              )}
                              {(r.nameOnPan || r?.onboarding?.step3?.pan?.nameOnPan) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Name on PAN</p>
                                  <p className="font-medium text-slate-900">{r.nameOnPan || r.onboarding?.step3?.pan?.nameOnPan}</p>
                                </div>
                              )}
                              {panDocumentUrl && (
                                <div className="md:col-span-2">
                                  <p className="text-xs text-slate-500 mb-2">PAN Document</p>
                                  <a href={panDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700">
                                    <ImageIcon className="w-4 h-4" />
                                    <span>View PAN Document</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* GST – flat or onboarding.step3 */}
                        {hasGstSection && (
                          <div className="bg-slate-50 rounded-lg p-4">
                            <h5 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
                              <FileText className="w-4 h-4" />
                              GST Details
                            </h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                              {(r.gstRegistered != null || r?.onboarding?.step3?.gst?.isRegistered != null) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">GST Registered</p>
                                  <p className="font-medium text-slate-900">
                                    {r.gstRegistered != null ? (r.gstRegistered ? "Yes" : "No") : (r?.onboarding?.step3?.gst?.isRegistered ? "Yes" : "No")}
                                  </p>
                                </div>
                              )}
                              {(r.gstNumber || r?.onboarding?.step3?.gst?.gstNumber) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">GST Number</p>
                                  <p className="font-medium text-slate-900">{r.gstNumber || r.onboarding?.step3?.gst?.gstNumber}</p>
                                </div>
                              )}
                              {(r.gstLegalName || r?.onboarding?.step3?.gst?.legalName) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Legal Name</p>
                                  <p className="font-medium text-slate-900">{r.gstLegalName || r.onboarding?.step3?.gst?.legalName}</p>
                                </div>
                              )}
                              {(r.gstAddress || r?.onboarding?.step3?.gst?.address) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">GST Address</p>
                                  <p className="font-medium text-slate-900">{r.gstAddress || r.onboarding?.step3?.gst?.address}</p>
                                </div>
                              )}
                              {gstDocumentUrl && (
                                <div className="md:col-span-2">
                                  <p className="text-xs text-slate-500 mb-2">GST Document</p>
                                  <a href={gstDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700">
                                    <ImageIcon className="w-4 h-4" />
                                    <span>View GST Document</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* FSSAI – flat or onboarding.step3 */}
                        {hasFssaiSection && (
                          <div className="bg-slate-50 rounded-lg p-4">
                            <h5 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
                              <FileText className="w-4 h-4" />
                              FSSAI Details
                            </h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                              {(r.fssaiNumber || r?.onboarding?.step3?.fssai?.registrationNumber) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">FSSAI Registration Number</p>
                                  <p className="font-medium text-slate-900">{r.fssaiNumber || r.onboarding?.step3?.fssai?.registrationNumber}</p>
                                </div>
                              )}
                              {(r.fssaiExpiry || r?.onboarding?.step3?.fssai?.expiryDate) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">FSSAI Expiry Date</p>
                                  <p className="font-medium text-slate-900">
                                    {new Date(r.fssaiExpiry || r.onboarding?.step3?.fssai?.expiryDate).toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' })}
                                  </p>
                                </div>
                              )}
                              {fssaiDocumentUrl && (
                                <div className="md:col-span-2">
                                  <p className="text-xs text-slate-500 mb-2">FSSAI Document</p>
                                  <a href={fssaiDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-blue-600 hover:text-blue-700">
                                    <ImageIcon className="w-4 h-4" />
                                    <span>View FSSAI Document</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Bank – flat or onboarding.step3 */}
                        {hasBankSection && (
                          <div className="bg-slate-50 rounded-lg p-4">
                            <h5 className="font-semibold text-slate-900 mb-3 flex items-center gap-2">
                              <CreditCard className="w-4 h-4" />
                              Bank Details
                            </h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                              {(r.accountNumber || r?.onboarding?.step3?.bank?.accountNumber) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Account Number</p>
                                  <p className="font-medium text-slate-900">{r.accountNumber || r.onboarding?.step3?.bank?.accountNumber}</p>
                                </div>
                              )}
                              {(r.ifscCode || r?.onboarding?.step3?.bank?.ifscCode) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">IFSC Code</p>
                                  <p className="font-medium text-slate-900">{r.ifscCode || r.onboarding?.step3?.bank?.ifscCode}</p>
                                </div>
                              )}
                              {(r.accountHolderName || r?.onboarding?.step3?.bank?.accountHolderName) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Account Holder Name</p>
                                  <p className="font-medium text-slate-900">{r.accountHolderName || r.onboarding?.step3?.bank?.accountHolderName}</p>
                                </div>
                              )}
                              {(r.accountType || r?.onboarding?.step3?.bank?.accountType) && (
                                <div>
                                  <p className="text-xs text-slate-500 mb-1">Account Type</p>
                                  <p className="font-medium text-slate-900 capitalize">{r.accountType || r.onboarding?.step3?.bank?.accountType}</p>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Address at registration (flat) */}
                  {hasFlatAddress && !r?.onboarding?.step1?.location && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Address (at registration)</h4>
                      <p className="text-sm font-medium text-slate-900">{flatAddress}</p>
                    </div>
                  )}

                  {/* Onboarding Step 1 Details */}
                  {r?.onboarding?.step1 && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Step 1 Details</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        {r.onboarding.step1.sellerName && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Seller Name (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.sellerName}</p>
                          </div>
                        )}
                        {r.onboarding.step1.ownerName && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Owner Name (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.ownerName}</p>
                          </div>
                        )}
                        {r.onboarding.step1.ownerEmail && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Owner Email (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.ownerEmail}</p>
                          </div>
                        )}
                        {r.onboarding.step1.ownerPhone && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Owner Phone (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.ownerPhone}</p>
                          </div>
                        )}
                        {r.onboarding.step1.primaryContactNumber && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Primary Contact (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step1.primaryContactNumber}</p>
                          </div>
                        )}
                        {r.onboarding.step1.location && (
                          <div className="md:col-span-2">
                            <p className="text-xs text-slate-500 mb-1">Location (at registration)</p>
                            <p className="font-medium text-slate-900">
                              {r.onboarding.step1.location.addressLine1 || ""}
                              {r.onboarding.step1.location.addressLine2 && `, ${r.onboarding.step1.location.addressLine2}`}
                              {r.onboarding.step1.location.area && `, ${r.onboarding.step1.location.area}`}
                              {r.onboarding.step1.location.city && `, ${r.onboarding.step1.location.city}`}
                              {r.onboarding.step1.location.landmark && `, ${r.onboarding.step1.location.landmark}`}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Onboarding Step 2 Details */}
                  {r?.onboarding?.step2 && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Step 2 Details</h4>
                      <div className="space-y-4">
                        {r.onboarding.step2.deliveryTimings && (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                            <div>
                              <p className="text-xs text-slate-500 mb-1">Opening Time (at registration)</p>
                              <p className="font-medium text-slate-900">{formatTime12Hour(r.onboarding.step2.deliveryTimings.openingTime)}</p>
                            </div>
                            <div>
                              <p className="text-xs text-slate-500 mb-1">Closing Time (at registration)</p>
                              <p className="font-medium text-slate-900">{formatTime12Hour(r.onboarding.step2.deliveryTimings.closingTime)}</p>
                            </div>
                          </div>
                        )}
                        {r.onboarding.step2.openDays && Array.isArray(r.onboarding.step2.openDays) && r.onboarding.step2.openDays.length > 0 && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Open Days (at registration)</p>
                            <div className="flex flex-wrap gap-2">
                              {r.onboarding.step2.openDays.map((day, idx) => (
                                <span key={idx} className="px-3 py-1 bg-indigo-100 text-indigo-700 rounded-full text-sm font-medium capitalize">
                                  {day}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {r.onboarding.step2.profileImageUrl?.url && (
                          <div>
                            <p className="text-xs text-slate-500 mb-2">Profile Image (at registration)</p>
                            <a
                              href={r.onboarding.step2.profileImageUrl.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-block"
                            >
                              <img
                                src={r.onboarding.step2.profileImageUrl.url}
                                alt="Profile"
                                className="w-32 h-32 rounded-lg object-cover border border-slate-200 hover:border-blue-500 transition-colors"
                                onError={(e) => {
                                  e.target.src = PLACEHOLDER_128
                                }}
                              />
                            </a>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Onboarding Step 4 Details */}
                  {r?.onboarding?.step4 && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Registration Step 4 Details</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        {r.onboarding.step4.estimatedDeliveryTime && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Estimated Delivery Time (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step4.estimatedDeliveryTime}</p>
                          </div>
                        )}
                        {r.onboarding.step4.distance && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Distance (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step4.distance}</p>
                          </div>
                        )}
                        {r.onboarding.step4.featuredDish && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Featured Product (at registration)</p>
                            <p className="font-medium text-slate-900">{r.onboarding.step4.featuredDish}</p>
                          </div>
                        )}
                        {r.onboarding.step4.offer && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Offer (at registration)</p>
                            <p className="font-medium text-green-600">{r.onboarding.step4.offer}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Additional Information */}
                  {(r?.slug || r?.sellerId || r?.phoneVerified !== undefined || r?.signupMethod) && (
                    <div className="pt-6 border-t border-slate-200">
                      <h4 className="text-lg font-semibold text-slate-900 mb-4">Additional Information</h4>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        {r?.slug && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Slug</p>
                            <p className="font-medium text-slate-900">{r.slug}</p>
                          </div>
                        )}
                        {r?.sellerId && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Seller ID</p>
                            <p className="font-medium text-slate-900">{formatSellerId(r.sellerId)}</p>
                          </div>
                        )}
                        {r?.phoneVerified !== undefined && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Phone Verified</p>
                            <p className="font-medium text-slate-900">{r.phoneVerified ? "Yes" : "No"}</p>
                          </div>
                        )}
                        {r?.signupMethod && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Signup Method</p>
                            <p className="font-medium text-slate-900 capitalize">{r.signupMethod}</p>
                          </div>
                        )}
                        {r?.onboarding?.completedSteps !== undefined && (
                          <div>
                            <p className="text-xs text-slate-500 mb-1">Onboarding Steps Completed</p>
                            <p className="font-medium text-slate-900">{r.onboarding.completedSteps} / 4</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                </div>
                )
              })()}
              {!loadingDetails && !sellerDetails && !selectedSeller && (
                <div className="flex flex-col items-center justify-center py-20">
                  <p className="text-lg font-semibold text-slate-700 mb-2">No Details Available</p>
                  <p className="text-sm text-slate-500">Unable to load seller details</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Ban/Unban Confirmation Dialog */}
      {banConfirmDialog && (
        <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4" onClick={cancelBanSeller}>
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <div className="p-6">
              <div className="flex items-center gap-4 mb-4">
                <div className={`w-12 h-12 rounded-full flex items-center justify-center ${banConfirmDialog.action === 'ban' ? 'bg-red-100' : 'bg-green-100'
                  }`}>
                  <AlertTriangle className={`w-6 h-6 ${banConfirmDialog.action === 'ban' ? 'text-red-600' : 'text-green-600'
                    }`} />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">
                    {banConfirmDialog.action === 'ban' ? 'Ban Seller' : 'Unban Seller'}
                  </h3>
                  <p className="text-sm text-slate-600">
                    {banConfirmDialog.seller.name}
                  </p>
                </div>
              </div>

              <p className="text-sm text-slate-700 mb-6">
                {banConfirmDialog.action === 'ban'
                  ? 'Are you sure you want to ban this seller? They will not be able to receive orders or access their account.'
                  : 'Are you sure you want to unban this seller? They will be able to receive orders and access their account again.'
                }
              </p>

              <div className="flex items-center gap-3">
                <button
                  onClick={cancelBanSeller}
                  disabled={banning}
                  className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmBanSeller}
                  disabled={banning}
                  className={`flex-1 px-4 py-2.5 text-sm font-medium rounded-lg text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${banConfirmDialog.action === 'ban'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-green-600 hover:bg-green-700'
                    }`}
                >
                  {banning ? (
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {banConfirmDialog.action === 'ban' ? 'Banning...' : 'Unbanning...'}
                    </span>
                  ) : (
                    banConfirmDialog.action === 'ban' ? 'Ban Seller' : 'Unban Seller'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {deleteConfirmDialog && (
        <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4" onClick={cancelDeleteSeller}>
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <div className="p-6">
              <div className="flex items-center gap-4 mb-4">
                <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center">
                  <Trash2 className="w-6 h-6 text-red-600" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Delete Seller</h3>
                  <p className="text-sm text-slate-600">
                    {deleteConfirmDialog.seller.name}
                  </p>
                </div>
              </div>

              <p className="text-sm text-slate-700 mb-6">
                The seller will be signed out and their products taken off sale. The store moves to Sellers → Deleted Sellers, where you can restore it or delete it permanently.
              </p>

              <div className="flex items-center gap-3">
                <button
                  onClick={cancelDeleteSeller}
                  disabled={deleting}
                  className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmDeleteSeller}
                  disabled={deleting}
                  className="flex-1 px-4 py-2.5 text-sm font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {deleting ? (
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Deleting...
                    </span>
                  ) : (
                    "Delete Seller"
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
