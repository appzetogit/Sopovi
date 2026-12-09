import mongoose from 'mongoose';
import { DeliveryPartner } from '../models/deliveryPartner.model.js';
import { DeliverySupportTicket } from '../models/supportTicket.model.js';
import { DeliveryBonusTransaction } from '../../admin/models/deliveryBonusTransaction.model.js';
import { EarningAddon } from '../../admin/models/earningAddon.model.js';
import { Order } from '../../orders/models/order.model.js';
import { uploadImageBuffer } from '../../../../services/cloudinary.service.js';
import { ValidationError } from '../../../../core/auth/errors.js';
import { getDeliveryCashLimitSettings } from '../../admin/services/admin.service.js';
import { upsertFirebaseDeviceToken } from '../../../../core/notifications/firebase.service.js';
import { logger } from '../../../../utils/logger.js';
import { collectDynamicRegistration } from './driverRegistrationField.service.js';

const savePartnerFcmToken = async (partnerId, fcmToken, platform) => {
    if (!fcmToken || !partnerId) return;
    try {
        await upsertFirebaseDeviceToken({
            ownerType: 'DELIVERY_PARTNER',
            ownerId: String(partnerId),
            token: fcmToken,
            platform,
        });
    } catch (err) {
        logger.warn({ err, partnerId: String(partnerId) }, 'Failed to save delivery partner FCM token');
    }
};

/**
 * Some app builds send the RC photo as `vehicleRcPhoto`. Treat it as `rcPhoto`
 * (an explicit `rcPhoto` wins when both are sent); there is no separate field.
 */
export const withRcPhotoAlias = (files) => {
    if (!files || typeof files !== 'object') return files;
    const { vehicleRcPhoto, ...rest } = files;
    if (!rest.rcPhoto?.[0] && vehicleRcPhoto?.[0]) rest.rcPhoto = vehicleRcPhoto;
    return rest;
};

/** The partner as the app reads it: the RC photo under both names. */
export const withRcPhotoAliasOut = (partner) =>
    partner ? { ...partner, rcPhoto: partner.rcPhoto || null, vehicleRcPhoto: partner.rcPhoto || null } : partner;

/** Only the optional sign-up extras that were actually filled in. */
const pickSignupExtras = (extras) =>
    Object.fromEntries(
        Object.entries(extras)
            .map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value])
            .filter(([, value]) => typeof value === 'string' && value)
    );

export const registerDeliveryPartner = async (payload, rawFiles, rawBody = {}) => {
    const files = withRcPhotoAlias(rawFiles);
    const { 
        name, phone, email, countryCode, address, city, state, 
        vehicleType, vehicleName, vehicleNumber, drivingLicenseNumber, panNumber, aadharNumber,
        rcNumber, bankAccountHolderName, bankAccountNumber, bankIfscCode, bankName,
        fcmToken, platform 
    } = payload;
    const refRaw = typeof payload?.ref === 'string' ? String(payload.ref).trim() : '';

    const existing = await DeliveryPartner.findOne({ phone });
    if (existing) {
        if (existing.status !== 'rejected') {
            throw new ValidationError('Delivery partner with this phone already exists');
        }
        // If rejected, delete the old record so they can start fresh with same phone
        await DeliveryPartner.deleteMany({ phone });
    }

    if (vehicleNumber && String(vehicleNumber).trim()) {
        const vNum = String(vehicleNumber).trim().toUpperCase();
        
        // 1. Check for active/pending partners with this vehicle
        const activeVehicle = await DeliveryPartner.findOne({ 
            vehicleNumber: vNum, 
            status: { $ne: 'rejected' } 
        });
        if (activeVehicle) {
            throw new ValidationError('Vehicle number already registered with another partner');
        }
        
        // 2. Clean up any rejected records with this vehicle (to satisfy unique index)
        await DeliveryPartner.deleteMany({ 
            vehicleNumber: vNum, 
            status: 'rejected' 
        });
    }

    const uploadTasks = [];

    if (files?.profilePhoto?.[0]) {
        uploadTasks.push(
            uploadImageBuffer(files.profilePhoto[0].buffer, 'delivery/profile').then((url) => [
                'profilePhoto',
                url
            ])
        );
    }
    if (files?.aadharPhoto?.[0]) {
        uploadTasks.push(
            uploadImageBuffer(files.aadharPhoto[0].buffer, 'delivery/aadhar').then((url) => [
                'aadharPhoto',
                url
            ])
        );
    }
    if (files?.panPhoto?.[0]) {
        uploadTasks.push(
            uploadImageBuffer(files.panPhoto[0].buffer, 'delivery/pan').then((url) => [
                'panPhoto',
                url
            ])
        );
    }
    if (files?.drivingLicensePhoto?.[0]) {
        uploadTasks.push(
            uploadImageBuffer(
                files.drivingLicensePhoto[0].buffer,
                'delivery/license'
            ).then((url) => ['drivingLicensePhoto', url])
        );
    }
    if (files?.rcPhoto?.[0]) {
        uploadTasks.push(
            uploadImageBuffer(files.rcPhoto[0].buffer, 'delivery/rc').then((url) => ['rcPhoto', url])
        );
    }
    // Selfie is required by the web sign-up only; older app builds don't send one.
    if (files?.selfiePhoto?.[0]) {
        uploadTasks.push(
            uploadImageBuffer(files.selfiePhoto[0].buffer, 'delivery/selfie').then((url) => ['selfiePhoto', url])
        );
    }

    const images = Object.fromEntries(await Promise.all(uploadTasks));

    // ── Admin-defined dynamic fields + documents ──
    const fileKeys = new Set(Object.keys(files || {}));
    const { customFields, documentKeys } = await collectDynamicRegistration(rawBody || {}, fileKeys);

    // Upload any admin-defined document files (skip keys already handled as known photos).
    const KNOWN_DOC_FIELDS = new Set(['profilePhoto', 'aadharPhoto', 'panPhoto', 'drivingLicensePhoto', 'rcPhoto', 'vehicleRcPhoto', 'selfiePhoto', 'upiQrCode']);
    const customDocuments = {};
    const dynamicDocTasks = [];
    for (const key of documentKeys) {
        if (KNOWN_DOC_FIELDS.has(key)) continue;
        const file = files?.[key]?.[0];
        if (!file) continue;
        dynamicDocTasks.push(
            uploadImageBuffer(file.buffer, `delivery/${key}`).then((url) => [key, url])
        );
    }
    for (const [k, v] of await Promise.all(dynamicDocTasks)) customDocuments[k] = v;

    let normalizedEmail = undefined;
    if (email && String(email).trim()) {
        normalizedEmail = String(email).trim().toLowerCase();
        const emailRegex = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9\-]+(?:\.[a-zA-Z0-9\-]+)*\.[a-zA-Z]{2,10}$/;
        if (!emailRegex.test(normalizedEmail) || normalizedEmail.includes('..')) {
            throw new ValidationError('Invalid email format');
        }
        const domain = normalizedEmail.split('@')[1];
        const segments = domain ? domain.split('.') : [];
        if (segments.length >= 2 && segments[segments.length - 1] === segments[segments.length - 2]) {
            throw new ValidationError('Invalid email domain (repeated segments)');
        }
    }

    const partner = await DeliveryPartner.create({
        name,
        phone,
        email: normalizedEmail,
        countryCode,
        address,
        city,
        state,
        vehicleType,
        vehicleName,
        vehicleNumber,
        drivingLicenseNumber,
        panNumber,
        aadharNumber,
        ...pickSignupExtras({ rcNumber, bankAccountHolderName, bankAccountNumber, bankIfscCode, bankName }),
        status: 'pending',
        ...images,
        ...(Object.keys(customFields).length ? { customFields } : {}),
        ...(Object.keys(customDocuments).length ? { customDocuments } : {})
    });

    // Ensure referralCode exists for sharing.
    if (!partner.referralCode) {
        partner.referralCode = String(partner._id);
    }

    // Store referredBy (no credit here; credit happens on admin approval).
    if (refRaw && mongoose.Types.ObjectId.isValid(refRaw) && String(refRaw) !== String(partner._id)) {
        const referrer = await DeliveryPartner.findById(refRaw).select('_id').lean();
        if (referrer) {
            partner.referredBy = referrer._id;
        }
    }

    await partner.save();

    // Save FCM via shared upsert so this token can't live on another account/bucket.
    if (fcmToken) {
        await savePartnerFcmToken(partner._id, fcmToken, platform);
    }

    try {
        const { notifyAdminsSafely } = await import('../../../../core/notifications/firebase.service.js');
        void notifyAdminsSafely({
            title: 'New Delivery Partner Registration 🚲',
            body: `A new delivery partner "${partner.name}" has signed up and is pending approval.`,
            data: {
                type: 'new_registration',
                subType: 'delivery_partner',
                id: String(partner._id)
            }
        });
    } catch (e) {
        // eslint-disable-next-line no-console
        console.error('Failed to notify admins of new delivery partner registration:', e);
    }

    return withRcPhotoAliasOut(partner.toObject());
};

export const updateDeliveryPartnerProfile = async (userId, payload, rawFiles) => {
    const files = withRcPhotoAlias(rawFiles);
    const partner = await DeliveryPartner.findById(userId);
    if (!partner) {
        throw new ValidationError('Delivery partner not found');
    }

    const {
        name, countryCode, address, city, state,
        vehicleType, vehicleName, vehicleNumber, drivingLicenseNumber, panNumber, aadharNumber,
        rcNumber, bankAccountHolderName, bankAccountNumber, bankIfscCode, bankName,
        fcmToken, platform
    } = payload;

    if (name) partner.name = name;
    if (countryCode !== undefined) partner.countryCode = countryCode;
    if (address !== undefined) partner.address = address;
    if (city !== undefined) partner.city = city;
    if (state !== undefined) partner.state = state;
    if (vehicleType !== undefined) partner.vehicleType = vehicleType;
    if (vehicleName !== undefined) partner.vehicleName = vehicleName;
    if (vehicleNumber !== undefined && String(vehicleNumber).trim().toUpperCase() !== String(partner.vehicleNumber || '').trim().toUpperCase()) {
        const vNum = String(vehicleNumber).trim().toUpperCase();
        if (vNum) {
            const activeVehicle = await DeliveryPartner.findOne({ 
                vehicleNumber: vNum,
                _id: { $ne: userId },
                status: { $ne: 'rejected' }
            });
            if (activeVehicle) {
                throw new ValidationError('Vehicle number already registered with another partner');
            }
            
            // Clean up rejected records with this vehicle if we are taking it
            await DeliveryPartner.deleteMany({ 
                vehicleNumber: vNum, 
                status: 'rejected' 
            });
        }
        partner.vehicleNumber = vNum;
    }
    if (drivingLicenseNumber !== undefined) partner.drivingLicenseNumber = drivingLicenseNumber;
    if (panNumber) partner.panNumber = String(panNumber).trim().toUpperCase();
    if (aadharNumber) partner.aadharNumber = String(aadharNumber).replace(/s+/g, '');

    let updatedDocsRequiringReapproval = false;

    // KYC documents can be uploaded again (for example when asked to re-upload);
    // a new file sends that document back for verification.
    if (files?.aadharPhoto?.[0]) {
        partner.aadharPhoto = await uploadImageBuffer(files.aadharPhoto[0].buffer, 'delivery/aadhar');
    }
    if (files?.panPhoto?.[0]) {
        partner.panPhoto = await uploadImageBuffer(files.panPhoto[0].buffer, 'delivery/pan');
    }
    if (files?.drivingLicensePhoto?.[0]) {
        partner.drivingLicensePhoto = await uploadImageBuffer(files.drivingLicensePhoto[0].buffer, 'delivery/driving-license');
    }

    if (files?.profilePhoto?.[0]) {
        partner.profilePhoto = await uploadImageBuffer(files.profilePhoto[0].buffer, 'delivery/profile');
    }
    if (files?.rcPhoto?.[0]) {
        partner.rcPhoto = await uploadImageBuffer(files.rcPhoto[0].buffer, 'delivery/rc');
    }
    if (files?.selfiePhoto?.[0]) {
        partner.selfiePhoto = await uploadImageBuffer(files.selfiePhoto[0].buffer, 'delivery/selfie');
    }
    Object.assign(partner, pickSignupExtras({ rcNumber, bankAccountHolderName, bankAccountNumber, bankIfscCode, bankName }));

    await partner.save();

    if (fcmToken) {
        await savePartnerFcmToken(partner._id, fcmToken, platform);
    }

    return {
        partner: withRcPhotoAliasOut(partner.toObject()),
        requiresReapproval: false
    };
};

export const updateDeliveryPartnerDetails = async (userId, payload) => {
    const partner = await DeliveryPartner.findById(userId);
    if (!partner) {
        throw new ValidationError('Delivery partner not found');
    }

    const vehicle = payload?.vehicle;
    if (vehicle && typeof vehicle === 'object') {
        if (vehicle.number !== undefined && String(vehicle.number || '').trim().toUpperCase() !== String(partner.vehicleNumber || '').trim().toUpperCase()) {
            const vNum = String(vehicle.number || '').trim().toUpperCase();
            if (vNum) {
                const activeVehicle = await DeliveryPartner.findOne({ 
                    vehicleNumber: vNum,
                    _id: { $ne: userId },
                    status: { $ne: 'rejected' }
                });
                if (activeVehicle) {
                    throw new ValidationError('Vehicle number already registered with another partner');
                }
                
                // Clean up rejected records with this vehicle
                await DeliveryPartner.deleteMany({ 
                    vehicleNumber: vNum, 
                    status: 'rejected' 
                });
            }
            partner.vehicleNumber = vNum;
        }
        if (vehicle.type !== undefined) partner.vehicleType = String(vehicle.type || '').trim();
        if (vehicle.brand !== undefined) partner.vehicleName = String(vehicle.brand || '').trim();
        if (vehicle.model !== undefined) partner.vehicleName = String(vehicle.model || '').trim();
    }

    if (payload?.profilePhoto !== undefined) {
        partner.profilePhoto = payload.profilePhoto ? String(payload.profilePhoto).trim() : '';
    }

    await partner.save();
    return partner.toObject();
};

export const updateDeliveryPartnerProfilePhotoBase64 = async (userId, payload) => {
    const partner = await DeliveryPartner.findById(userId);
    if (!partner) {
        throw new ValidationError('Delivery partner not found');
    }
    const base64 = payload?.base64;
    const mimeType = payload?.mimeType || 'image/jpeg';
    if (!base64 || typeof base64 !== 'string') {
        throw new ValidationError('base64 is required');
    }
    const buffer = Buffer.from(base64, 'base64');
    if (!buffer || !buffer.length) {
        throw new ValidationError('Invalid base64 image');
    }
    if (buffer.length > 8 * 1024 * 1024) {
        throw new ValidationError('Image too large (max 8MB)');
    }
    // uploadImageBuffer expects raw bytes; mimeType is ignored by current implementation, but buffer is valid.
    partner.profilePhoto = await uploadImageBuffer(buffer, 'delivery/profile');
    await partner.save();
    return partner.toObject();
};

export const updateDeliveryPartnerBankDetails = async (userId, payload, files) => {
    const partner = await DeliveryPartner.findById(userId);
    if (!partner) {
        throw new ValidationError('Delivery partner not found');
    }

    // Handle both nested JSON and flat FormData from multer
    let bankDetails = payload?.documents?.bankDetails;
    let panDetails = payload?.documents?.pan;

    // Multer flattens FormData keys like 'documents[bankDetails][accountNumber]'
    if (!bankDetails && payload) {
        const b = {};
        if (payload['documents[bankDetails][accountHolderName]'] !== undefined) b.accountHolderName = payload['documents[bankDetails][accountHolderName]'];
        if (payload['documents[bankDetails][accountNumber]'] !== undefined) b.accountNumber = payload['documents[bankDetails][accountNumber]'];
        if (payload['documents[bankDetails][ifscCode]'] !== undefined) b.ifscCode = payload['documents[bankDetails][ifscCode]'];
        if (payload['documents[bankDetails][bankName]'] !== undefined) b.bankName = payload['documents[bankDetails][bankName]'];
        if (payload['documents[bankDetails][upiId]'] !== undefined) b.upiId = payload['documents[bankDetails][upiId]'];
        if (Object.keys(b).length > 0) bankDetails = b;
    }

    if (!panDetails && payload?.['documents[pan][number]'] !== undefined) {
        panDetails = { number: payload['documents[pan][number]'] };
    }

    if (bankDetails) {
        const b = bankDetails;
        if (b.accountHolderName !== undefined) partner.bankAccountHolderName = b.accountHolderName ? String(b.accountHolderName).trim() : '';
        if (b.accountNumber !== undefined) partner.bankAccountNumber = b.accountNumber ? String(b.accountNumber).trim() : '';
        if (b.ifscCode !== undefined) partner.bankIfscCode = b.ifscCode ? String(b.ifscCode).trim().toUpperCase() : '';
        if (b.bankName !== undefined) partner.bankName = b.bankName ? String(b.bankName).trim() : '';
        if (b.upiId !== undefined) partner.upiId = b.upiId ? String(b.upiId).trim() : '';
    }

    if (panDetails?.number !== undefined) {
        partner.panNumber = panDetails.number ? String(panDetails.number).trim().toUpperCase() : '';
    }

    if (files?.upiQrCode?.[0]) {
        partner.upiQrCode = await uploadImageBuffer(files.upiQrCode[0].buffer, 'delivery/upi');
    }

    await partner.save();
    return partner.toObject();
};

function generateTicketId() {
    const n = Date.now().toString(36).slice(-6).toUpperCase();
    const r = Math.random().toString(36).slice(2, 6).toUpperCase();
    return `TKT-${n}${r}`;
}

export const listSupportTicketsByPartner = async (deliveryPartnerId) => {
    const list = await DeliverySupportTicket.find({ deliveryPartnerId })
        .sort({ createdAt: -1 })
        .lean();
    return list;
};

export const createSupportTicket = async (deliveryPartnerId, payload) => {
    const { subject, description, category = 'other', priority = 'medium' } = payload;
    if (!subject || !description || subject.trim().length < 3) {
        throw new ValidationError('Subject is required (min 3 characters)');
    }
    if (description.trim().length < 10) {
        throw new ValidationError('Description must be at least 10 characters');
    }
    let ticketId = generateTicketId();
    let exists = await DeliverySupportTicket.findOne({ ticketId }).lean();
    while (exists) {
        ticketId = generateTicketId();
        exists = await DeliverySupportTicket.findOne({ ticketId }).lean();
    }
    const ticket = await DeliverySupportTicket.create({
        deliveryPartnerId,
        ticketId,
        subject: subject.trim(),
        description: description.trim(),
        category: ['payment', 'account', 'technical', 'order', 'other'].includes(category) ? category : 'other',
        priority: ['low', 'medium', 'high', 'urgent'].includes(priority) ? priority : 'medium',
        status: 'open'
    });
    return ticket.toObject();
};

export const getSupportTicketByIdAndPartner = async (ticketId, deliveryPartnerId) => {
    const ticket = await DeliverySupportTicket.findOne({
        _id: ticketId,
        deliveryPartnerId
    }).lean();
    return ticket;
};

export const updateDeliveryAvailability = async (userId, payload) => {
    const partner = await DeliveryPartner.findById(userId);
    if (!partner) {
        throw new ValidationError('Delivery partner not found');
    }
    // Accept both field spellings clients send: status/availabilityStatus, lat/lng
    // or latitude/longitude, and numeric strings. Coordinates are coordinates.
    const rawStatus = payload?.status ?? payload?.availabilityStatus;
    const lat = Number(payload?.latitude ?? payload?.lat);
    const lng = Number(payload?.longitude ?? payload?.lng);

    let validStatus = 'offline';
    if (rawStatus === 'online' || rawStatus === true || rawStatus === 'true') validStatus = 'online';
    else if (rawStatus === 'offline' || rawStatus === false || rawStatus === 'false') validStatus = 'offline';

    partner.availabilityStatus = validStatus;
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        partner.lastLocation = {
            type: 'Point',
            coordinates: [lng, lat]
        };
        partner.lastLat = lat;
        partner.lastLng = lng;
        partner.lastLocationAt = new Date();
    }
    await partner.save();
    return { availabilityStatus: partner.availabilityStatus };
};

// ----- Delivery partner wallet (Pocket / requests page) -----
export const getDeliveryPartnerWallet = async (deliveryPartnerId) => {
    if (!deliveryPartnerId || !mongoose.Types.ObjectId.isValid(deliveryPartnerId)) {
        throw new ValidationError('Delivery partner not found');
    }
    const partner = await DeliveryPartner.findById(deliveryPartnerId).lean();
    if (!partner) {
        throw new ValidationError('Delivery partner not found');
    }

    const cashLimitSettings = await getDeliveryCashLimitSettings();
    const totalCashLimit = Number(cashLimitSettings.deliveryCashLimit) || 0;
    const deliveryWithdrawalLimit = Number(cashLimitSettings.deliveryWithdrawalLimit) || 100;

    const partnerId = new mongoose.Types.ObjectId(deliveryPartnerId);

    // Earnings paid to rider through completed deliveries
    const [earningsAgg, cashAgg] = await Promise.all([
        Order.aggregate([
            {
                $match: {
                    'dispatch.deliveryPartnerId': partnerId,
                    orderStatus: 'delivered',
                }
            },
            {
                $group: {
                    _id: null,
                    totalEarned: { $sum: { $ifNull: ['$riderEarning', 0] } }
                }
            }
        ]),
        Order.aggregate([
            {
                $match: {
                    'dispatch.deliveryPartnerId': partnerId,
                    orderStatus: 'delivered',
                    'payment.method': 'cash',
                    'payment.status': 'paid'
                }
            },
            {
                $group: {
                    _id: null,
                    cashInHand: { $sum: { $ifNull: ['$riderEarning', 0] } }
                }
            }
        ])
    ]);

    const totalEarned = Number(earningsAgg?.[0]?.totalEarned) || 0;
    const cashInHand = Number(cashAgg?.[0]?.cashInHand) || 0;

    // Admin-set delivery bonuses / earning addons
    const bonusAgg = await DeliveryBonusTransaction.aggregate([
        { $match: { deliveryPartnerId: partnerId } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
    ]);
    const totalBonus = bonusAgg?.[0] ? Number(bonusAgg[0].total) : 0;

    // Keep transactions list reasonably small (UI only needs recent data for charts)
    const [paymentTxList, bonusTxList] = await Promise.all([
        Order.find({
            'dispatch.deliveryPartnerId': partnerId,
            orderStatus: 'delivered',
        })
            .sort({ 'deliveryState.deliveredAt': -1, createdAt: -1 })
            .select('orderId riderEarning payment orderStatus deliveryState createdAt deliveryState.deliveredAt')
            .limit(2000)
            .lean(),
        DeliveryBonusTransaction.find({ deliveryPartnerId: partnerId })
            .sort({ createdAt: -1 })
            .limit(1000)
            .lean(),
    ]);

    const paymentTransactions = (paymentTxList || []).map((o) => {
        const deliveredAt = o?.deliveryState?.deliveredAt || o?.deliveredAt || null;
        const date = deliveredAt || o?.createdAt || new Date();
        return {
            _id: o._id,
            type: 'payment',
            amount: Number(o.riderEarning) || 0,
            status: 'Completed',
            date,
            createdAt: date,
            orderId: o.orderId || String(o._id),
            paymentMethod: o?.payment?.method || '',
            metadata: { orderId: o.orderId || String(o._id) },
            description: o?.payment?.method === 'cash' ? 'COD delivery earning' : 'Online delivery earning'
        };
    });

    // Frontend weekly earnings expects bonus transactions as `earning_addon`.
    const bonusTransactions = (bonusTxList || []).map((t) => ({
        _id: t._id,
        type: 'earning_addon',
        amount: Number(t.amount) || 0,
        status: 'Completed',
        date: t.createdAt,
        createdAt: t.createdAt,
        metadata: { reference: t.reference || '' },
        description: t.reference ? `Bonus - ${t.reference}` : 'Bonus'
    }));

    const totalWithdrawn = 0;
    const totalBalance = totalEarned + totalBonus;
    const availableCashLimit = Math.max(0, totalCashLimit - cashInHand);

    return {
        totalBalance,
        pocketBalance: totalBalance,
        cashInHand,
        totalWithdrawn,
        totalEarned,
        totalCashLimit,
        availableCashLimit,
        deliveryWithdrawalLimit,
        transactions: [...paymentTransactions, ...bonusTransactions].sort((a, b) => {
            const ad = a?.date ? new Date(a.date).getTime() : 0;
            const bd = b?.date ? new Date(b.date).getTime() : 0;
            return bd - ad;
        }),
        joiningBonusClaimed: false,
        joiningBonusAmount: 0
    };
};

// ----- Delivery partner earnings summary (Pocket / requests page) -----
export const getDeliveryPartnerEarnings = async (deliveryPartnerId, query = {}) => {
    if (!deliveryPartnerId || !mongoose.Types.ObjectId.isValid(deliveryPartnerId)) {
        throw new ValidationError('Delivery partner not found');
    }
    const period = String(query.period || 'week').toLowerCase();
    const date = query.date ? new Date(query.date) : new Date();
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);

    const partnerId = new mongoose.Types.ObjectId(deliveryPartnerId);

    let range = null;
    if (period === 'today') {
        range = { start: toStartOfDay(date), end: toEndOfDay(date) };
    } else if (period === 'week') {
        range = getWeekRange(date);
    } else if (period === 'month') {
        range = getMonthRange(date);
    } else if (period === 'all') {
        range = null;
    } else {
        // fallback to week
        range = getWeekRange(date);
    }

    const match = {
        'dispatch.deliveryPartnerId': partnerId,
        orderStatus: 'delivered',
    };
    if (range) {
        match['deliveryState.deliveredAt'] = { $gte: range.start, $lte: range.end };
    }

    const [totalOrders, agg] = await Promise.all([
        Order.countDocuments(match),
        Order.aggregate([
            { $match: match },
            {
                $group: {
                    _id: null,
                    totalEarnings: { $sum: { $ifNull: ['$riderEarning', 0] } }
                }
            }
        ])
    ]);

    const totalEarnings = Number(agg?.[0]?.totalEarnings) || 0;

    // Frontend only strongly relies on totalEarnings + totalOrders.
    const summary = {
        totalEarnings,
        totalOrders,
        totalHours: 0,
        totalMinutes: 0,
        orderEarning: totalEarnings,
        incentive: 0,
        otherEarnings: 0
    };

    return {
        summary,
        period,
        date: date.toISOString(),
        pagination: { page, limit, total: totalOrders }
    };
};

const normalizeStatusFilter = (status) => {
    if (!status) return null;
    const s = String(status || '').trim();
    if (!s || s.toUpperCase() === 'ALL TRIPS') return null;
    // UI uses Completed/Cancelled/Pending
    return s;
};

const toStartOfDay = (d) => {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x;
};

const toEndOfDay = (d) => {
    const x = new Date(d);
    x.setHours(23, 59, 59, 999);
    return x;
};

const getWeekRange = (anchorDate) => {
    const d = new Date(anchorDate);
    const start = toStartOfDay(d);
    start.setDate(start.getDate() - start.getDay()); // Sunday
    const end = toEndOfDay(start);
    end.setDate(start.getDate() + 6);
    return { start, end };
};

const getMonthRange = (anchorDate) => {
    const d = new Date(anchorDate);
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    start.setHours(0, 0, 0, 0);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    end.setHours(23, 59, 59, 999);
    return { start, end };
};

const computeRange = (period, date) => {
    const p = String(period || 'daily').toLowerCase();
    const anchor = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    if (p === 'weekly' || p === 'week') return getWeekRange(anchor);
    if (p === 'monthly' || p === 'month') return getMonthRange(anchor);
    // daily
    return { start: toStartOfDay(anchor), end: toEndOfDay(anchor) };
};

const toTripDto = (order) => {
    const createdAt = order?.createdAt || null;
    const deliveredAt = order?.deliveryState?.deliveredAt || order?.deliveredAt || order?.completedAt || null;
    const dateForUi = deliveredAt || createdAt || order?.updatedAt || null;

    // Pre-formatted for older app builds that render this string directly.
    //
    // 'en-IN' selects the FORMAT (12-hour, en-IN digits) and says nothing about the
    // timezone: with no timeZone option Node uses the system zone, and this server
    // runs UTC. Riders therefore saw every trip 5h30m early. The zone is now
    // explicit.
    //
    // Deprecated: clients should format `date` (a real ISO-8601 timestamp, right
    // below) in the device's own timezone. Formatting a time on the server can only
    // ever be correct for one zone, and bakes that assumption into the API.
    const time = dateForUi
        ? new Date(dateForUi).toLocaleTimeString('en-IN', {
              hour: '2-digit',
              minute: '2-digit',
              timeZone: process.env.DISPLAY_TIME_ZONE || 'Asia/Kolkata'
          })
        : '';

    const orderStatus = String(order?.orderStatus || order?.status || '').toLowerCase();
    const isDelivered = orderStatus === 'delivered' || String(order?.deliveryState?.currentPhase || '').toLowerCase() === 'delivered';
    const isCancelled = orderStatus.startsWith('cancelled') || String(order?.deliveryState?.status || '').toLowerCase().includes('cancel');

    const status = isDelivered ? 'Completed' : isCancelled ? 'Cancelled' : 'Pending';

    const sellerName =
        order?.sellerId?.sellerName ||
        order?.sellerName ||
        order?.seller?.sellerName ||
        '';

    const paymentMethod = order?.payment?.method || order?.paymentMethod || '';
    const pricingTotal = Number(order?.pricing?.total) || Number(order?.totalAmount) || 0;

    const earningAmount = Number(order?.riderEarning ?? order?.deliveryEarning ?? 0) || 0;
    const codAmount = paymentMethod === 'cash' ? Number(order?.payment?.amountDue) || 0 : 0;
    const codCollectedAmount = paymentMethod === 'cash' && order?.payment?.status === 'paid' ? codAmount : 0;
    return {
        id: order?._id,
        _id: order?._id,
        orderId: order?.orderId || order?._id,
        status,
        sellerName,
        seller: sellerName,
        items: order?.items || order?.orderItems || [],
        orderItems: order?.orderItems || order?.items || [],
        paymentMethod,
        totalAmount: pricingTotal,
        orderTotal: pricingTotal,
        codAmount: codAmount,
        codCollectedAmount,
        deliveryEarning: earningAmount,
        earningAmount: earningAmount,
        amount: earningAmount, // legacy fallback
        createdAt: order?.createdAt,
        deliveredAt: deliveredAt,
        completedAt: deliveredAt,
        date: dateForUi,
        time
    };
};

export const getDeliveryPartnerTripHistory = async (deliveryPartnerId, query = {}) => {
    if (!deliveryPartnerId || !mongoose.Types.ObjectId.isValid(deliveryPartnerId)) {
        throw new ValidationError('Delivery partner not found');
    }
    const period = query.period || 'daily';
    const date = query.date ? new Date(query.date) : new Date();
    const statusFilter = normalizeStatusFilter(query.status);
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);

    const { start, end } = computeRange(period, date);

    const partnerId = new mongoose.Types.ObjectId(deliveryPartnerId);
    const match = { 'dispatch.deliveryPartnerId': partnerId };
    const rangeOrDates = [
        { 'deliveryState.deliveredAt': { $gte: start, $lte: end } },
        { deliveredAt: { $gte: start, $lte: end } },
        { completedAt: { $gte: start, $lte: end } },
        { updatedAt: { $gte: start, $lte: end } },
        { createdAt: { $gte: start, $lte: end } }
    ];

    const sf = String(statusFilter || '').toLowerCase();
    if (sf === 'completed') {
        match.orderStatus = 'delivered';
        match.$or = rangeOrDates;
    } else if (sf === 'cancelled') {
        match.orderStatus = { $regex: '^cancelled', $options: 'i' };
        match.$or = rangeOrDates;
    } else if (sf === 'pending') {
        match.$or = rangeOrDates;
        // Pending = not delivered and not cancelled
        match.$and = [
            { orderStatus: { $ne: 'delivered' } },
            { orderStatus: { $not: { $regex: '^cancelled', $options: 'i' } } },
        ];
    } else {
        // ALL TRIPS: include trips by delivery/completion timeline, not only createdAt.
        match.$or = rangeOrDates;
    }

    const orders = await Order.find(match)
        .populate({ path: 'sellerId', select: 'sellerName' })
        .sort({ 'deliveryState.deliveredAt': -1, deliveredAt: -1, completedAt: -1, updatedAt: -1, createdAt: -1 })
        .limit(limit)
        .lean();

    return {
        period,
        date: (date || new Date()).toISOString(),
        range: { start: start.toISOString(), end: end.toISOString() },
        trips: (orders || []).map(toTripDto)
    };
};

export const getDeliveryPocketDetails = async (deliveryPartnerId, query = {}) => {
    if (!deliveryPartnerId || !mongoose.Types.ObjectId.isValid(deliveryPartnerId)) {
        throw new ValidationError('Delivery partner not found');
    }
    const date = query.date ? new Date(query.date) : new Date();
    const { start, end } = getWeekRange(date);
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 1000, 1), 2000);

    const partnerId = new mongoose.Types.ObjectId(deliveryPartnerId);

    const orders = await Order.find({
        'dispatch.deliveryPartnerId': partnerId,
        orderStatus: 'delivered',
        $or: [
            { 'deliveryState.deliveredAt': { $gte: start, $lte: end } },
            { deliveredAt: { $gte: start, $lte: end } },
            { completedAt: { $gte: start, $lte: end } },
            { updatedAt: { $gte: start, $lte: end } },
            { createdAt: { $gte: start, $lte: end } }
        ]
    })
        .populate({ path: 'sellerId', select: 'sellerName' })
        .sort({ 'deliveryState.deliveredAt': -1, deliveredAt: -1, completedAt: -1, updatedAt: -1, createdAt: -1 })
        .limit(limit)
        .lean();

    const bonusTxList = await DeliveryBonusTransaction.find({
        deliveryPartnerId: partnerId,
        createdAt: { $gte: start, $lte: end }
    })
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean();

    const trips = (orders || []).map(toTripDto);

    const paymentTransactions = (orders || []).map((o) => ({
        _id: o._id,
        type: 'payment',
        amount: Number(o.riderEarning) || 0,
        status: 'Completed',
        date: o?.deliveryState?.deliveredAt || o?.deliveredAt || o?.createdAt,
        createdAt: o?.deliveryState?.deliveredAt || o?.deliveredAt || o?.createdAt,
        orderId: o.orderId || String(o._id),
        metadata: { orderId: o.orderId || String(o._id) },
        description: o?.sellerId?.sellerName ? `Order earning - ${o.sellerId.sellerName}` : 'Order earning'
    }));

    const bonusTransactions = (bonusTxList || []).map((t) => ({
        _id: t._id,
        type: 'bonus',
        amount: Number(t.amount) || 0,
        status: 'Completed',
        date: t.createdAt,
        createdAt: t.createdAt,
        metadata: { reference: t.reference || '' },
        description: t.reference ? `Bonus - ${t.reference}` : 'Bonus'
    }));

    const totalEarning = paymentTransactions.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
    const totalBonus = bonusTransactions.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

    return {
        week: { start: start.toISOString(), end: end.toISOString() },
        summary: { totalEarning, totalBonus, grandTotal: totalEarning + totalBonus },
        trips,
        transactions: {
            payment: paymentTransactions,
            bonus: bonusTransactions
        }
    };
};

export const getActiveEarningAddonsForPartner = async (deliveryPartnerId) => {
    if (!deliveryPartnerId || !mongoose.Types.ObjectId.isValid(deliveryPartnerId)) {
        throw new ValidationError('Delivery partner not found');
    }

    const partnerId = new mongoose.Types.ObjectId(deliveryPartnerId);
    const now = new Date();

    const addons = await EarningAddon.find({
        status: 'active',
        startDate: { $lte: now },
        endDate: { $gte: now }
    })
        .sort({ endDate: 1, createdAt: 1 })
        .lean();

    const liveAddons = (addons || []).filter((addon) => {
        if (!addon) return false;
        const maxRedemptions = Number(addon.maxRedemptions);
        if (!Number.isFinite(maxRedemptions) || maxRedemptions <= 0) return true;
        return Number(addon.currentRedemptions || 0) < maxRedemptions;
    });

    const offers = await Promise.all(
        liveAddons.map(async (addon) => {
            const startDate = addon.startDate ? new Date(addon.startDate) : null;
            const endDate = addon.endDate ? new Date(addon.endDate) : null;

            const baseMatch = {
                'dispatch.deliveryPartnerId': partnerId,
                orderStatus: 'delivered'
            };

            if (startDate && endDate) {
                baseMatch['deliveryState.deliveredAt'] = { $gte: startDate, $lte: endDate };
            }

            const [currentOrders, earningsAgg] = await Promise.all([
                Order.countDocuments(baseMatch),
                Order.aggregate([
                    { $match: baseMatch },
                    {
                        $group: {
                            _id: null,
                            total: { $sum: { $ifNull: ['$riderEarning', 0] } }
                        }
                    }
                ])
            ]);

            const currentEarnings = Number(earningsAgg?.[0]?.total) || 0;

            return {
                id: addon._id,
                title: addon.title || 'Earnings Guarantee',
                description: addon.description || '',
                targetAmount: Number(addon.earningAmount) || 0,
                targetOrders: Number(addon.requiredOrders) || 0,
                currentOrders: Number(currentOrders) || 0,
                currentEarnings,
                startDate,
                endDate,
                validTill: endDate ? endDate.toISOString() : null,
                isLive: true
            };
        })
    );

    return {
        activeOffer: offers[0] || null,
        offers
    };
};


/**
 * Delete a delivery partner and all associated data (wallet, tickets) permanently.
 */
export const deleteDeliveryPartnerAccount = async (partnerId) => {
    // Dynamic imports
    const { DeliverySupportTicket } = await import('../models/supportTicket.model.js');
    const { DeliveryWallet } = await import('../models/deliveryWallet.model.js');

    const partner = await DeliveryPartner.findById(partnerId);
    if (!partner) throw new ValidationError('Delivery partner not found');

    // Remove associated documents
    await DeliveryWallet.findOneAndDelete({ deliveryPartnerId: partnerId });
    await DeliverySupportTicket.deleteMany({ deliveryPartnerId: partnerId });

    // Remove Partner
    await DeliveryPartner.findByIdAndDelete(partnerId);

    return { success: true };
};
