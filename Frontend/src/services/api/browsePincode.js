/**
 * The pincode the customer is browsing for, set by DeliveryLocationProvider.
 * Listing requests send it, so only stores that deliver there come back.
 */
let current = "";

export const setBrowsePincode = (pincode) => {
  current = /^[1-9]\d{5}$/.test(String(pincode || "")) ? String(pincode) : "";
};

/** `{ pincode }`, or `{}` while the place is unknown. */
export const browsePincodeParam = () => (current ? { pincode: current } : {});
