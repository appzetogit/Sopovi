import apiClient from "@store/api/axios"
import { WHOLE_RESPONSE } from "./exportSections"
import { applyScreenFilter, pageParams, screenRows } from "./pageRequests"
import { downloadXlsx } from "./xlsx"

const PAGE_SIZE = 200
export const MAX_ROWS = 20000

const at = (obj, path) => String(path).split(".").reduce((v, k) => (v === null || v === undefined ? v : v[k]), obj)
const keyOf = (row) => row?._id || row?.id || row?.offerId || row?.transactionId || JSON.stringify(row)

const totalOf = (data) => Number(data?.meta?.total ?? data?.pagination?.total ?? data?.total)

/**
 * Every row of a list, page after page. Endpoints differ: some cap the page
 * size, some ignore paging and return everything each time, so it stops on the
 * reported total, an empty page, or a page that brings nothing new.
 */
async function fetchAllRows(source, params) {
  const rows = []
  const seen = new Set()
  for (let page = 1; rows.length < MAX_ROWS; page += 1) {
    const res = await apiClient.get(source.endpoint, {
      params: { ...params, page, limit: PAGE_SIZE },
      contextModule: "admin",
      isExport: true,
      timeout: 60000,
    })
    const data = res.data?.data
    const found = source.rows === WHOLE_RESPONSE ? [data] : source.rows ? at(data, source.rows) : data
    const list = Array.isArray(found) ? found : []
    const fresh = list.filter((r) => !seen.has(keyOf(r)))
    for (const r of fresh) seen.add(keyOf(r))
    rows.push(...fresh)
    const total = totalOf(data)
    if (!fresh.length || source.single || (Number.isFinite(total) && rows.length >= total)) {
      // Rows added or removed while reading can leave a page short; say so rather than pass it off as complete.
      const missed = !source.single && list.length === 0 && Number.isFinite(total) ? Math.max(0, total - rows.length) : 0
      return { rows, truncated: false, missed }
    }
  }
  return { rows: rows.slice(0, MAX_ROWS), truncated: true }
}

const toSheet = (source, rows) => ({
  name: source.title,
  columns: source.columns.map(([label, , type]) => ({ label, type: type || "text" })),
  rows: rows.map((row) => source.columns.map(([, value]) => {
    const v = typeof value === "function" ? value(row) : at(row, value)
    if (Array.isArray(v)) return v.join(", ")
    if (typeof v === "boolean") return v ? "Yes" : "No"
    return v && typeof v === "object" && !(v instanceof Date) ? "" : v
  })),
})

/**
 * Downloads what `section` (see exportSections.js) shows on the current page.
 * Returns { rows, truncated, missed }; rows 0 means there was nothing to download.
 */
export async function runExport(section, context) {
  const sheets = []
  let count = 0
  let truncated = false
  let missed = 0
  const own = screenRows()
  for (const source of section.sources) {
    const asked = pageParams(source.endpoint)
    // A tabbed page downloads the tabs that were opened.
    if (source.onlyIfOpened && !asked) continue
    const result = own && source === section.sources[0]
      ? { rows: own, truncated: false }
      : await fetchAllRows(source, asked || source.params?.(context) || {})
    const rows = source === section.sources[0] && !own ? applyScreenFilter(result.rows) : result.rows
    const expanded = source.expand ? rows.flatMap(source.expand) : rows
    truncated ||= result.truncated
    missed += result.missed || 0
    if (!expanded.length) continue
    count += expanded.length
    sheets.push(toSheet(source, expanded))
  }
  if (count) {
    const now = new Date()
    const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
    const slug = section.file || section.sources[0].title
    downloadXlsx(`${slug.replace(/[^A-Za-z0-9]+/g, "-")}_${stamp}.xlsx`, sheets)
  }
  return { rows: count, truncated, missed }
}
