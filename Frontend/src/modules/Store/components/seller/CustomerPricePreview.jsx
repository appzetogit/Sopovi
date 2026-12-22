import { useEffect, useState } from "react"
import { sellerAPI } from "@store/api"

const money = (n) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`

/**
 * What the customer will pay for the prices being typed in: the seller's price
 * plus commission. For display; the server prices products and orders itself.
 * `lines` is [{ label, price }].
 */
export default function CustomerPricePreview({ categoryId, lines }) {
  const [loaded, setLoaded] = useState(null)
  const key = categoryId || ""

  useEffect(() => {
    let live = true
    sellerAPI
      .getCommissionPreview(key ? { categoryId: key } : {})
      .then((res) => live && setLoaded({ key, rule: res?.data?.data || null }))
      .catch(() => live && setLoaded({ key, rule: null }))
    return () => {
      live = false
    }
  }, [key])

  const rule = loaded?.key === key ? loaded.rule : null
  const priced = lines.map((l) => ({ ...l, price: Number(l.price) })).filter((l) => l.price > 0)
  if (!rule || !priced.length) return null

  const rate = rule.type === "amount" ? money(rule.value) : `${rule.value}%`
  return (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-gray-900" data-testid="customer-price-preview">
      <table className="w-full tabular-nums">
        <thead>
          <tr className="text-left text-xs text-gray-600">
            <th className="pb-1 font-medium">{priced.length > 1 || priced[0].label ? "Option" : ""}</th>
            <th className="pb-1 text-right font-medium">You receive</th>
            <th className="pb-1 text-right font-medium">Commission ({rate})</th>
            <th className="pb-1 text-right font-medium">Customer price</th>
          </tr>
        </thead>
        <tbody>
          {priced.map((l, i) => {
            const customer = rule.type === "amount" ? l.price + rule.value : Math.round(l.price * (100 + rule.value)) / 100
            return (
              <tr key={`${l.label}-${i}`}>
                <td className="py-0.5 pr-2">{l.label}</td>
                <td className="py-0.5 text-right font-semibold text-emerald-700">{money(l.price)}</td>
                <td className="py-0.5 text-right">{money(customer - l.price)}</td>
                <td className="py-0.5 text-right font-semibold">{money(customer)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-gray-600">
        Commission is added on top of your price, so you get your full price. GST and fees are added in the customer's cart.
      </p>
    </div>
  )
}
