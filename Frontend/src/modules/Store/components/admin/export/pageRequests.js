import { useEffect } from "react"
import apiClient from "@store/api/axios"
import { getAdminSubPath } from "../useAdminPanel"

/**
 * What each admin page last asked the server for, so a download repeats the
 * same request: the filters and search on screen apply to the file without
 * every page having to pass them on.
 */
const lastRequests = new Map() // "/admin/orders" -> { page: "/orders/all", params }
const PAGING = ["page", "limit", "skip", "offset", "pageSize", "_ts"]

const currentPage = () => getAdminSubPath(window.location.pathname)

apiClient.interceptors.response.use((response) => {
  const { method, url, params } = response.config || {}
  if (String(method).toLowerCase() === "get" && String(url).startsWith("/admin/") && !response.config.isExport) {
    const [path, query] = String(url).split("?")
    const all = { ...Object.fromEntries(new URLSearchParams(query || "")), ...(params || {}) }
    for (const key of PAGING) delete all[key]
    lastRequests.set(path, { page: currentPage(), params: all })
  }
  return response
})

/** The filters this page last used on an endpoint, or null when it has not asked for it. */
export function pageParams(endpoint) {
  const last = lastRequests.get(endpoint)
  return last && last.page === currentPage() ? last.params : null
}

const ID_FIELDS = ["_id", "id", "originalId", "offerId", "transactionId", "orderId"]
/** Real ids only: a row number such as "3" would match the wrong rows. */
const idsOf = (row) => ID_FIELDS.map((f) => String(row?.[f] ?? "")).filter((v) => v.length >= 8)

let screen = null // { page, ids } | { page, rows }

/** For a page that narrows its list in the browser: only the rows left on screen are downloaded. */
export function useExportFilter(all, visible) {
  useEffect(() => {
    const narrowed = Array.isArray(all) && Array.isArray(visible) && visible.length < all.length
    screen = narrowed ? { page: currentPage(), ids: new Set(visible.flatMap(idsOf)) } : null
    return () => { screen = null }
  }, [all, visible])
}

/** For a page that builds its list from several requests: these rows are downloaded as they are. */
export function useExportRows(rows) {
  useEffect(() => {
    screen = { page: currentPage(), rows: rows || [] }
    return () => { screen = null }
  }, [rows])
}

const onThisPage = () => (screen && screen.page === currentPage() ? screen : null)
export const screenRows = () => onThisPage()?.rows || null
export const applyScreenFilter = (rows) => {
  const ids = onThisPage()?.ids
  return ids ? rows.filter((r) => idsOf(r).some((id) => ids.has(id))) : rows
}
