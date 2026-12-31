import { sendResponse } from '../../../../utils/response.js';
import { BusinessSettings } from '../models/businessSettings.model.js';
import { ValidationError } from '../../../../core/auth/errors.js';
import * as pincodes from '../services/pincode.service.js';

const handle = (message, run) => async (req, res, next) => {
    try {
        return sendResponse(res, 200, message, await run(req));
    } catch (error) {
        next(error);
    }
};
const adminOf = (req) => req.user?.userId || null;

export const listPincodesController = handle('Pincodes', (req) => pincodes.listPincodes(req.query));
export const savePincodesController = handle('Pincodes saved', (req) => pincodes.savePincodes(req.body, adminOf(req)));
export const updatePincodeController = handle('Pincode saved', (req) => pincodes.updatePincode(req.params.pincode, req.body, adminOf(req)));
export const deletePincodeController = handle('Pincode removed', (req) => pincodes.deletePincode(req.params.pincode));
export const savePincodeSettingsController = handle('Setting saved', (req) => pincodes.savePincodeSettings(req.body));
export const setCustomerCodController = handle('Cash on Delivery updated', (req) => pincodes.setCustomerCod(req.params.id, req.body, adminOf(req)));

export const getPickupOtpSettingController = handle('Pickup code setting', async () => {
    const doc = await BusinessSettings.findOne().select('requirePickupOtp').lean();
    return { requirePickupOtp: doc?.requirePickupOtp === true };
});
export const savePickupOtpSettingController = handle('Pickup code setting saved', async (req) => {
    const { requirePickupOtp } = req.body || {};
    if (typeof requirePickupOtp !== 'boolean') throw new ValidationError('requirePickupOtp must be true or false');
    await BusinessSettings.findOneAndUpdate({}, { $set: { requirePickupOtp } }, { upsert: true, setDefaultsOnInsert: true });
    return { requirePickupOtp };
});
