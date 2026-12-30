/**
 * Opens a PDF from the API in a new tab, ready to print. The tab is opened
 * before the request, because browsers block one that opens later.
 * `load` returns the axios response of a blob request; throws a readable Error.
 */
export async function openPdf(load) {
  const tab = window.open("", "_blank")
  try {
    const res = await load()
    const url = URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }))
    if (tab) tab.location.href = url
    else window.location.assign(url)
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000)
  } catch (err) {
    tab?.close()
    let data = err?.response?.data
    // A blob request gets its error message as a blob too.
    if (data instanceof Blob) data = await data.text().then(JSON.parse).catch(() => null)
    throw new Error(data?.message || "The PDF could not be opened. Please try again.")
  }
}
