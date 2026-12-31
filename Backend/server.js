import http from 'http';
import crypto from 'crypto';
import path from 'path';
import { exec } from 'child_process';

import app from './src/app.js';
import { config } from './src/config/env.js';
import { validateConfig } from './src/config/validateEnv.js';
import { connectDB, disconnectDB } from './src/config/db.js';
import { refreshShippingConfig, startShippingConfigRefresh } from './src/modules/commerce/delivery/services/shipping/index.js';
import { connectRedis, closeRedis } from './src/config/redis.js';
import { initSocket } from './src/config/socket.js';
import { initializeQueues, closeBullMQConnection } from './src/queues/index.js';
import { expireExpiredOffers } from './src/modules/commerce/admin/services/admin.service.js';

import { exitAfterCrash } from './src/utils/exitAfterCrash.js';
import { logger } from './src/utils/logger.js';
import { migrateAdminsToRoles } from './src/core/admin/staff.service.js';
import { migrateAccountStatuses } from './src/core/kyc/accountStatus.service.js';
import { initializeFirebaseRealtime } from './src/config/firebase.js';
import { ensureUploadStorageReady } from './src/services/storage.service.js';

const SHUTDOWN_TIMEOUT_MS = 10000;
let server = null;
let autoDeliverInterval = null;
let resellerSettleInterval = null;
let expireOffersInterval = null;
let fssaiExpiryInterval = null;
let manualDispatchInterval = null;
let shopReminderInterval = null;

const gracefulShutdown = async (signal) => {
    logger.info(`${signal} received, starting graceful shutdown`);
    if (!server) {
        process.exit(0);
        return;
    }
    server.close(async () => {
        try {
            await disconnectDB();
            await closeRedis();
            await closeBullMQConnection();
            if (autoDeliverInterval) clearInterval(autoDeliverInterval);
            if (resellerSettleInterval) clearInterval(resellerSettleInterval);
            if (expireOffersInterval) clearInterval(expireOffersInterval);
            if (fssaiExpiryInterval) clearInterval(fssaiExpiryInterval);
            if (manualDispatchInterval) clearInterval(manualDispatchInterval);
            if (shopReminderInterval) clearInterval(shopReminderInterval);
            logger.info('Graceful shutdown complete');
            process.exit(0);
        } catch (err) {
            logger.error(`Shutdown error: ${err.message}`);
            process.exit(1);
        }
    });
    setTimeout(() => {
        logger.error('Shutdown timeout, forcing exit');
        process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
};

const startBackgroundJobs = async () => {
    if (!config.serverBackgroundJobsEnabled) {
        logger.info('Server background jobs are disabled for this process.');
        return;
    }

    try {
        const { recoverStuckOrders } = await import('./src/modules/commerce/orders/services/order.service.js');
        await recoverStuckOrders();
    } catch (err) {
        logger.error(`Watchdog startup error: ${err.message}`);
    }

    const runExpire = async () => {
        try {
            await expireExpiredOffers();
        } catch (err) {
            logger.error(`Expire offers error: ${err.message}`);
        }
    };
    await runExpire();
    expireOffersInterval = setInterval(runExpire, 5 * 60 * 1000);

    // Riders forget to tap "delivered", so trips that were picked up but never
    // completed are closed after a few hours. Hourly is plenty for a 4h threshold.
    const runAutoDeliver = async () => {
        try {
            const { autoDeliverStaleOrders } = await import('./src/modules/commerce/orders/services/order.service.js');
            await autoDeliverStaleOrders();
        } catch (err) {
            logger.error(`Auto-deliver sweep error: ${err.message}`);
        }
    };
    await runAutoDeliver();
    autoDeliverInterval = setInterval(runAutoDeliver, 60 * 60 * 1000);

    // Reseller commission: confirm once the return window has closed, reverse on
    // cancel / return / refund. Hourly; the reseller panel also refreshes its own.
    const runResellerSettle = async () => {
        try {
            const { settleCommissions } = await import('./src/core/reseller/reseller.service.js');
            await settleCommissions({});
        } catch (err) {
            logger.error(`Reseller commission sweep error: ${err.message}`);
        }
    };
    resellerSettleInterval = setInterval(runResellerSettle, 60 * 60 * 1000);

    // FSSAI is a food licence; clothing stores don't need one, so its expiry
    // alerts to sellers and admins are off. syncExpiredFssaiNotifications is
    // kept for a store that ever sells packaged food.

    // Manual dispatch: alert admins about Quick orders waiting too long for a
    // rider, and hand them to automatic dispatch if that fallback is on. Runs
    // here rather than on the job queue so it works without Redis.
    const runManualDispatchSweep = async () => {
        try {
            const { sweepManualDispatchQueue } = await import('./src/modules/commerce/orders/services/order-dispatch.service.js');
            await sweepManualDispatchQueue();
        } catch (err) {
            logger.error(`Manual dispatch sweep error: ${err.message}`);
        }
    };
    manualDispatchInterval = setInterval(runManualDispatchSweep, 30 * 1000);

    // Shop orders have no acceptance deadline: remind the store about ones
    // still waiting (2h, then 24h with support alerted) instead.
    const runShopOrderReminders = async () => {
        try {
            const { remindStoresOfWaitingShopOrders } = await import('./src/modules/commerce/orders/services/shopOrderReminders.service.js');
            await remindStoresOfWaitingShopOrders();
        } catch (err) {
            logger.error(`Shop order reminder sweep error: ${err.message}`);
        }
    };
    shopReminderInterval = setInterval(runShopOrderReminders, 5 * 60 * 1000);
};

const startServer = async () => {
    try {
        validateConfig();
        initializeFirebaseRealtime();

        await ensureUploadStorageReady();
        logger.info(`Upload storage ready at ${path.resolve(config.uploadStorageRoot)}`);

        await connectDB();

        // Admin roles: seed the built-in roles and give role-less admins one
        // (super admins become Owner; legacy sub-admins keep their exact access).
        try {
            const { migrated } = await migrateAdminsToRoles();
            if (migrated) logger.info(`Admin roles: migrated ${migrated} admin(s) to roles`);
        } catch (err) {
            logger.error(`Admin roles: seed/migration failed: ${err?.message}`);
        }

        // Sellers and riders: move to the shared account status set (one time; skips moved records).
        try {
            await migrateAccountStatuses();
        } catch (err) {
            logger.error(`Account status migration failed: ${err?.message}`);
        }

        // Courier credentials saved in the admin panel, then kept fresh every minute.
        await refreshShippingConfig();
        startShippingConfigRefresh();

        const httpServer = http.createServer(app);

        await initSocket(httpServer);

        if (config.redisEnabled) {
            await connectRedis();
        }

        if (config.bullmqEnabled && config.redisEnabled && config.serverQueueBootstrapEnabled) {
            try {
                initializeQueues();
            } catch (err) {
                logger.error(`BullMQ initialization error (server continues): ${err.message}`);
            }
        } else if (config.bullmqEnabled && !config.redisEnabled) {
            logger.warn('BullMQ is enabled but Redis is disabled. Queue initialization skipped.');
        } else if (config.bullmqEnabled && !config.serverQueueBootstrapEnabled) {
            logger.info('BullMQ queue bootstrap disabled for this server process.');
        }

        app.post('/api/deploy', (req, res) => {
            // This route runs a shell script, so it stays off unless a secret is set.
            // The old hardcoded secret is in git history and must never be reused.
            const secret = process.env.DEPLOY_WEBHOOK_SECRET || '';
            if (!secret) {
                return res.status(404).send('Not found');
            }

            const signature = String(req.headers['x-hub-signature-256'] || '');
            const hash = 'sha256=' + crypto
                .createHmac('sha256', secret)
                .update(JSON.stringify(req.body))
                .digest('hex');

            const matches = signature.length === hash.length
                && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(hash));
            if (!matches) {
                return res.status(403).send('Unauthorized');
            }

            exec('cd ~ && ./deploy.sh', (err, stdout) => {
                if (err) {
                    console.error(err);
                    return res.send('Deploy failed');
                }

                console.log(stdout);
                res.send('Deploy success');
            });
        });

        server = httpServer.listen(config.port, config.host, () => {
            logger.info(`Server running in ${config.nodeEnv} mode on ${config.host}:${config.port}`);
            console.log(`Server URL http://localhost:${config.port}`);
        });

        // Fail fast instead of hanging.
        //
        // Node's defaults are requestTimeout 300s and headersTimeout 60s, so a
        // handler stuck on a slow Mongo query or an unanswered outbound HTTP call
        // held the socket open for five minutes. The client saw no response and no
        // error, which is the worst of both: a retry cannot help because nothing
        // ever came back to retry on.
        //
        // 30s is far above every measured endpoint — the slowest observed was
        // 2.7s — so this only ever fires on something genuinely wedged.
        server.requestTimeout = Number(process.env.HTTP_REQUEST_TIMEOUT_MS) || 30_000;

        // Must exceed keepAliveTimeout, or Node races the client and returns
        // spurious 502s through a proxy on reused connections.
        server.keepAliveTimeout = 65_000;
        server.headersTimeout = 70_000;

        await startBackgroundJobs();

        process.on('SIGINT', () => gracefulShutdown('SIGINT'));
        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

        server.on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                logger.error(`Port ${config.port} is already in use. Please kill the process or use a different port.`);
            } else {
                logger.error(`Server Error: ${err.message}`);
            }
            process.exit(1);
        });

        process.on('unhandledRejection', (err) => {
            logger.error(`Unhandled Rejection: ${err?.message || err}`);
            if (config.nodeEnv === 'production') {
                exitAfterCrash(server);
            }
        });

        process.on('uncaughtException', (err) => {
            logger.error(`Uncaught Exception: ${err?.message || err}`);
            if (config.nodeEnv === 'production') {
                process.exit(1);
            }
        });

    } catch (error) {
        logger.error(`Error starting server: ${error.message}`);
        process.exit(1);
    }
};

startServer();
