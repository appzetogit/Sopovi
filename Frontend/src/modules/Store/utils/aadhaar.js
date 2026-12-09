// Same check as Backend/src/core/kyc/aadhaar.js: 12 digits, not starting with 0/1, Verhoeff checksum.
const D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** Digits only: "1234 5678 9012" → "123456789012". */
export const normalizeAadhaar = (value) => String(value ?? '').replace(/[\s-]/g, '');

export function isValidAadhaar(value) {
    const n = normalizeAadhaar(value);
    if (!/^[2-9][0-9]{11}$/.test(n)) return false;
    let c = 0;
    const digits = n.split('').reverse().map(Number);
    for (let i = 0; i < digits.length; i += 1) c = D[c][P[i % 8][digits[i]]];
    return c === 0;
}

/** "XXXX XXXX 9012", for anywhere the full number is not needed. */
export const maskAadhaar = (value) => {
    const n = normalizeAadhaar(value);
    return n.length >= 4 ? `XXXX XXXX ${n.slice(-4)}` : '';
};
