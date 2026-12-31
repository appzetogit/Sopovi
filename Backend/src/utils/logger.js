export const logger = {
    info: (msg) => console.log(`✅ [INFO] ${new Date().toLocaleTimeString()}: ${msg}`),
    error: (msg) => console.error(`❌ [ERROR] ${new Date().toLocaleTimeString()}: ${msg}`),
    warn: (msg) => console.warn(`⚠️ [WARN] ${new Date().toLocaleTimeString()}: ${msg}`),
    // Quiet in production: the rider location handler calls this every few seconds.
    debug: (msg) => {
        if (process.env.NODE_ENV !== 'production') console.log(`🔍 [DEBUG] ${new Date().toLocaleTimeString()}: ${msg}`);
    }
};
