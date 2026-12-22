import { CHARGES_NOTE, includesCharges } from "@store/utils/finalPrice"

/** "Incl. GST & platform fee" under a price that includes them; otherwise nothing. */
export default function ChargesNote({ product, variant = null, className = "text-[10px] leading-3 text-gray-500 dark:text-gray-400" }) {
  return includesCharges(product, variant) ? <p className={className}>{CHARGES_NOTE}</p> : null
}
