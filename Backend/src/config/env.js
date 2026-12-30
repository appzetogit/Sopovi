import dotenv from 'dotenv';

dotenv.config();

const sanitizeUploadBaseUrl = (value) => String(value || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(https?):\/(?!\/)/i, '$1://')
    .replace(/\/+$/, '');

export const config = {
    // Basic server config
    port: process.env.PORT || 5000,
    host: process.env.HOST || '0.0.0.0',
    socketPort: process.env.SOCKET_PORT || 5001,
    socketHost: process.env.SOCKET_HOST || process.env.HOST || '0.0.0.0',
    nodeEnv: process.env.NODE_ENV || 'development',

    /**
     * The product's name and public identity, in one place so a rebrand is a
     * configuration change. Every customer-facing mention of the name reads
     * from here: share pages, emails, default business settings.
     */
    brand: {
        name: String(process.env.BRAND_NAME || 'Sopovi').trim(),
        supportEmail: String(process.env.BRAND_SUPPORT_EMAIL || '').trim(),
        // Shown as the picture on push notifications; unset sends none.
        notificationImage: String(process.env.BRAND_NOTIFICATION_IMAGE || '').trim(),
        // Custom URL scheme the mobile apps register, used by share-link pages.
        appScheme: String(process.env.APP_URL_SCHEME || 'warehouses').trim(),
    },

    /**
     * The OTP SMS text. In India it must match a DLT-registered template word for
     * word or the operator drops it, so it is configured, not written in code.
     * {otp} is replaced with the code. Change it only together with the template
     * registered for SMS_DLT_TEMPLATE_ID.
     */
    otpSmsTemplate: String(
        process.env.OTP_SMS_TEMPLATE
        // DLT template 1077104580057767222 (sender BGADPL): "Welcome to ##var##, powered by
        // ##var##. Your OTP for registration ##var##. This OTP is valid for 10 minutes.
        // Please do not share it with anyone.BGADPL"
        || 'Welcome to Sopovi, powered by Appzeto. Your OTP for registration {otp}. This OTP is valid for 10 minutes. Please do not share it with anyone.BGADPL'
    ),

    /**
     * Public web app origin, used to build shareable links (e.g. rider referral invites).
     * REFERRAL_LINK_BASE_URL wins so links can point at a marketing/deep-link host that
     * differs from the app origin. Trailing slashes are stripped.
     */
    publicWebUrl: String(
        process.env.REFERRAL_LINK_BASE_URL || process.env.FRONTEND_URL || ''
    ).trim().replace(/\/+$/, ''),

    // Database
    mongodbUri: process.env.MONGO_URI || process.env.MONGODB_URI,

    // JWT
    jwtAccessSecret: process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET,
    jwtRefreshSecret: process.env.JWT_REFRESH_SECRET,
    jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES || '15m',
    jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES || '7d',

    // OTP
    otpExpiry: process.env.OTP_EXPIRY || '5m',
    otpMaxAttempts: Number(process.env.OTP_MAX_ATTEMPTS || 5),
    otpExpiryMinutes: Number(process.env.OTP_EXPIRY_MINUTES || 10),
    // The SMS tells people 10 minutes.
    otpExpirySeconds: Number(process.env.OTP_EXPIRY_SECONDS || 600),
    otpRateLimit: Number(process.env.OTP_RATE_LIMIT || 3),
    otpRateWindow: Number(process.env.OTP_RATE_WINDOW || 600),
    useDefaultOtp: process.env.USE_DEFAULT_OTP === 'true',
    /**
     * Demo logins: these numbers sign in with the fixed code 1234 and get no
     * SMS, even when real OTPs are on. Each entry is panel:number, with panel
     * user, seller or delivery, and works in that panel only. Anyone who knows
     * the number can sign in to that account, so list demo accounts only.
     */
    reviewLoginPhones: String(process.env.REVIEW_LOGIN_PHONES || '')
        .split(',')
        .map((entry) => entry.trim().toLowerCase().split(':'))
        .map(([role, phone]) => [role, String(phone || '').replace(/\D/g, '').slice(-10)])
        .filter(([role, phone]) => ['user', 'seller', 'delivery'].includes(role) && phone.length === 10)
        .map(([role, phone]) => `${role}:${phone}`),

    // MSG91
    msg91AuthKey: process.env.MSG91_AUTH_KEY,
    msg91OtpTemplateId: process.env.MSG91_OTP_TEMPLATE_ID,
    msg91SenderId: process.env.MSG91_SENDER_ID || 'BJTWKS',

    // Shared SMS service: sends the text from this project's own SMS India Hub account.
    // Used first when both are set (this server cannot reach SMS India Hub itself).
    smsGatewayUrl: String(process.env.SMS_GATEWAY_URL || '').trim().replace(/\/+$/, ''),
    smsGatewayKey: String(process.env.SMS_GATEWAY_KEY || '').trim(),

    // SMS India Hub
    smsIndiaHubUsername: process.env.SMS_INDIA_HUB_USERNAME,
    smsIndiaHubPassword: process.env.SMS_INDIA_HUB_PASSWORD,
    smsApiKey: process.env.SMS_INDIA_HUB_API_KEY,
    smsPeId: process.env.SMS_INDIA_HUB_PE_ID || '1001164203633432409',
    smsSenderId: process.env.SMS_INDIA_HUB_SENDER_ID || 'BGADPL',
    smsDltTemplateId: process.env.SMS_INDIA_HUB_DLT_TEMPLATE_ID || '1077104580057767222',

    // Rate limiting
    rateLimitEnabled: process.env.RATE_LIMIT_ENABLED !== 'false',
    rateLimitWindowMinutes: Number(process.env.RATE_LIMIT_WINDOW || 15),
    rateLimitMaxRequests: Number(process.env.RATE_LIMIT_MAX || 2500),
    rateLimitDevMaxRequests: Number(process.env.RATE_LIMIT_DEV_MAX || 2000),
    authRateLimitWindowMinutes: Number(process.env.AUTH_RATE_LIMIT_WINDOW || 15),
    authRateLimitMax: Number(process.env.AUTH_RATE_LIMIT_MAX || 30),
    authRateLimitDevMax: Number(process.env.AUTH_RATE_LIMIT_DEV_MAX || 100),

    // Security
    bcryptSaltRounds: Number(process.env.BCRYPT_SALT_ROUNDS || 10),
    sellerMaxSessions: Math.max(5, Number(process.env.SELLER_MAX_SESSIONS || 5)),

    // Uploads (local VPS storage — served by nginx, not Node)
    uploadStorageRoot: process.env.UPLOAD_STORAGE_ROOT
        || (process.env.NODE_ENV === 'production' ? '/var/www/uploads' : 'uploads'),
    uploadBaseUrl: sanitizeUploadBaseUrl(process.env.UPLOAD_BASE_URL)
        || (process.env.NODE_ENV === 'production' ? '/uploads' : '/uploads'),
    uploadMaxFileSizeBytes: Number(process.env.UPLOAD_MAX_FILE_SIZE_MB || 5) * 1024 * 1024,
    uploadRateLimitWindowMinutes: Number(process.env.UPLOAD_RATE_LIMIT_WINDOW || 15),
    uploadRateLimitMax: Number(process.env.UPLOAD_RATE_LIMIT_MAX || 60),
    uploadRateLimitDevMax: Number(process.env.UPLOAD_RATE_LIMIT_DEV_MAX || 200),
    /** WebP output quality (1–100). 90 = high quality, small size reduction. */
    uploadWebpQuality: Number(process.env.UPLOAD_WEBP_QUALITY || 90),
    /** Max width in px; larger images are resized (aspect ratio kept). */
    uploadWebpMaxWidth: Number(process.env.UPLOAD_WEBP_MAX_WIDTH || 2560),
    /** @deprecated Use uploadStorageRoot — kept for backward compatibility */
    uploadPath: process.env.UPLOAD_PATH || process.env.UPLOAD_STORAGE_ROOT || '/var/www/uploads',

    // Redis
    // Auto-enable when REDIS_URL is set (SOP sets URL but often omits REDIS_ENABLED=true)
    redisEnabled: process.env.REDIS_ENABLED === 'true'
        || (!!process.env.REDIS_URL && process.env.REDIS_ENABLED !== 'false'),
    redisUrl: process.env.REDIS_URL,

    // BullMQ
    bullmqEnabled: process.env.BULLMQ_ENABLED === 'true',

    // Runtime roles / background jobs
    serverBackgroundJobsEnabled: process.env.SERVER_BACKGROUND_JOBS_ENABLED !== 'false',
    serverQueueBootstrapEnabled: process.env.SERVER_QUEUE_BOOTSTRAP_ENABLED !== 'false',

    // Storage (local VPS — legacy Cloudinary env vars no longer required)

    // Firebase / FCM
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID,
    firebaseDatabaseUrl: process.env.VITE_FIREBASE_DATABASE_URL,
    firebaseServiceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
    firebaseServiceAccount: process.env.FIREBASE_SERVICE_ACCOUNT,
    firebaseWebApiKey: process.env.VITE_FIREBASE_API_KEY || process.env.FIREBASE_API_KEY,
    firebaseWebAuthDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || process.env.FIREBASE_AUTH_DOMAIN,
    firebaseWebStorageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || process.env.FIREBASE_STORAGE_BUCKET,
    firebaseWebMessagingSenderId:
        process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || process.env.FIREBASE_MESSAGING_SENDER_ID,
    firebaseWebAppId: process.env.VITE_FIREBASE_APP_ID || process.env.FIREBASE_APP_ID,
    firebaseWebMeasurementId: process.env.VITE_FIREBASE_MEASUREMENT_ID || process.env.FIREBASE_MEASUREMENT_ID,
    firebaseWebVapidKey: process.env.VITE_FIREBASE_VAPID_KEY || process.env.FIREBASE_VAPID_KEY,

    // Google Maps (Directions / Distance for delivery routing)
    googleMapsApiKey:
        process.env.GOOGLE_MAPS_API_KEY ||
        process.env.VITE_GOOGLE_MAPS_API_KEY ||
        '',

    // Google sign-in: OAuth client IDs (web, Android, iOS) whose ID tokens we accept.
    // Comma separated. Defaults to Sopovi official Google client IDs when unset.
    googleClientIds: String(
        process.env.GOOGLE_CLIENT_IDS ||
        '1066677391346-g28v98sn9bmvf9ld0hhcqi1idk9u91ma.apps.googleusercontent.com,1066677391346-bb47jmp54bv1d9rlve9bj52b0lvblghi.apps.googleusercontent.com,1066677391346-evlfv34fj21jf80utqq87ncn1tp3rblk.apps.googleusercontent.com,1066677391346-17p20bfrgvl9jgmjc4kkumj63cvkltfb.apps.googleusercontent.com'
    )
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),

    // Socket.io
    // One origin, or several separated by commas (the store answers on more than one domain).
    socketCorsOrigin: (() => {
        const raw = String(process.env.SOCKET_CORS_ORIGIN || '*').trim();
        if (!raw.includes(',')) return raw;
        return raw.split(',').map((o) => o.trim()).filter(Boolean);
    })(),

    // Razorpay (payments)
    razorpayKeyId: process.env.RAZORPAY_KEY_ID,
    razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET,
    razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET, // ✅ NEW

    // Email (SMTP) – for admin forgot password OTP etc.
    emailHost: process.env.EMAIL_HOST,
    emailPort: Number(process.env.EMAIL_PORT) || 587,
    emailUser: process.env.EMAIL_USER,
    emailPass: process.env.EMAIL_PASS ? String(process.env.EMAIL_PASS).replace(/\s/g, '') : '',
    emailFrom: process.env.EMAIL_FROM || process.env.EMAIL_USER || 'noreply@example.com'
};
