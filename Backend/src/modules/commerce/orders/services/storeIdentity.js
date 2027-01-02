/** Who sold an order, as printed on labels and invoices: store, seller and full address. */

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const key = (s) => clean(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The built-in PDF font has Latin letters only. */
export const isLatin = (s) => !/[^\x20-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]/.test(s);

/**
 * { name, owner, street, city, state, pincode }. Stores often type the city,
 * state and pincode into the first address line too: each is printed once.
 */
export function storeIdentity(seller) {
    const loc = seller?.location || {};
    const pick = (field) => clean(loc[field] || seller?.[field]);
    const [city, state, pincode] = [pick('city'), pick('state'), pick('pincode')];
    const name = clean(seller?.sellerName);
    const owner = clean(seller?.ownerName);

    const seen = new Set([city, state, pincode, `${state}${pincode}`, `${city}${pincode}`, 'India'].map(key));
    const main = pick('addressLine1') || clean(loc.formattedAddress || loc.address);
    // A detail the font can't print is left out; it must not stop the whole label.
    const details = ['addressLine2', 'area', 'landmark'].map(pick).filter(isLatin);
    const street = [main, ...details]
        .flatMap((line) => line.split(','))
        .map(clean)
        .filter((part) => key(part) && !seen.has(key(part)) && seen.add(key(part)))
        .join(', ');

    return { name, owner: owner && isLatin(owner) && key(owner) !== key(name) ? owner : '', street, city, state, pincode };
}
