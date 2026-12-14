import { strToU8, zipSync } from "fflate"

/**
 * A small .xlsx writer: bold frozen header with filter arrows, real dates and
 * numbers, readable column widths. Text is always written as text, so a value
 * like "=HYPERLINK(...)" typed by a customer can never run as a formula.
 *
 * sheets: [{ name, columns: [{ label, type }], rows: [[value, ...], ...] }]
 * type: "text" (default) | "number" | "money" | "date"
 */
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const STYLE = { text: 0, header: 1, number: 2, money: 3, date: 4 }
const MAX_CELL_TEXT = 32000

const esc = (v) =>
  String(v)
    // Control characters are not allowed in XML and would make Excel refuse the file.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const columnName = (index) => {
  let n = index + 1
  let name = ""
  while (n > 0) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

/** A date as Excel's day count, in the viewer's own time zone. */
const toSerial = (value) => {
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return null
  return (d.getTime() - d.getTimezoneOffset() * 60000) / 86400000 + 25569
}

const isEmpty = (v) => v === null || v === undefined || v === ""

function cellXml(ref, value, type) {
  if (isEmpty(value)) return ""
  if (type === "date") {
    const serial = toSerial(value)
    if (serial !== null) return `<c r="${ref}" s="${STYLE.date}"><v>${serial}</v></c>`
  }
  if (type === "number" || type === "money") {
    const n = Number(value)
    if (Number.isFinite(n)) return `<c r="${ref}" s="${STYLE[type]}"><v>${n}</v></c>`
  }
  const text = esc(String(value).slice(0, MAX_CELL_TEXT))
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`
}

function sheetXml({ columns, rows }) {
  const widths = columns.map((c, i) => {
    if (c.type === "date") return Math.max(19, c.label.length + 4)
    const longest = rows.slice(0, 300).reduce((m, r) => Math.max(m, isEmpty(r[i]) ? 0 : String(r[i]).length), 0)
    return Math.min(60, Math.max(c.label.length + 4, longest + 2))
  })
  const last = columnName(columns.length - 1)
  const header = columns
    .map((c, i) => `<c r="${columnName(i)}1" s="${STYLE.header}" t="inlineStr"><is><t>${esc(c.label)}</t></is></c>`)
    .join("")
  const body = rows
    .map((r, y) => `<row r="${y + 2}">${columns.map((c, x) => cellXml(`${columnName(x)}${y + 2}`, r[x], c.type)).join("")}</row>`)
    .join("")
  return (
    `${XML}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData><row r="1">${header}</row>${body}</sheetData><autoFilter ref="A1:${last}${rows.length + 1}"/></worksheet>`
  )
}

const STYLES = `${XML}<styleSheet xmlns="${NS}"><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="dd\\-mmm\\-yyyy\\ hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF4F46E5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

/** Excel allows 31 characters, none of []:*?/\ and no two sheets alike. */
function sheetNames(sheets) {
  const used = new Set()
  return sheets.map(({ name }) => {
    const base = String(name || "Sheet").replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 28) || "Sheet"
    let unique = base
    for (let n = 2; used.has(unique.toLowerCase()); n += 1) unique = `${base} ${n}`
    used.add(unique.toLowerCase())
    return unique
  })
}

/** The workbook as bytes. */
export function buildXlsx(sheets) {
  const names = sheetNames(sheets)
  const files = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${names.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": STYLES,
  }
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(s) })
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])))
}

export function downloadXlsx(filename, sheets) {
  const blob = new Blob([buildXlsx(sheets)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
