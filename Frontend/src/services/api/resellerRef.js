// A reseller share link (?ref=CODE) is recorded once, then the click is kept
// with this visitor until it expires and sent with their orders.
import apiClient from "./axios.js";

const KEY = "sopovi_reseller_ref";

export function getResellerRef() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (!raw?.clickId) return null;
    if (raw.expiresAt && new Date(raw.expiresAt).getTime() < Date.now()) {
      localStorage.removeItem(KEY);
      return null;
    }
    return raw.clickId;
  } catch {
    return null;
  }
}

/** Adds `resellerRef` to an order payload when this visitor came through a link. */
export const withResellerRef = (payload) => {
  const ref = getResellerRef();
  return ref ? { ...(payload || {}), resellerRef: ref } : payload ?? {};
};

let lastCode = "";
export async function captureResellerRef(search = "") {
  const code = new URLSearchParams(search).get("ref");
  if (!code || code === lastCode) return;
  lastCode = code;
  try {
    const res = await apiClient.post("/reseller-links/click", { code, target: window.location.pathname }, { contextModule: "user" });
    const data = res?.data?.data;
    if (data?.clickId) localStorage.setItem(KEY, JSON.stringify({ clickId: data.clickId, code: data.code, expiresAt: data.expiresAt }));
  } catch {
    /* a bad link must never break browsing */
  }
}
