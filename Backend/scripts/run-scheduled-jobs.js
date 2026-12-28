import { validateConfig } from '../src/config/validateEnv.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { connectRedis, closeRedis } from '../src/config/redis.js';
import { config } from '../src/config/env.js';
import { expireExpiredOffers } from '../src/modules/commerce/admin/services/admin.service.js';
import { syncExpiredFssaiNotifications } from '../src/modules/commerce/seller/services/fssaiExpiry.service.js';
import { runBillingCatchUp } from '../src/modules/commerce/seller/services/subscriptionBilling.service.js';
import { logger } from '../src/utils/logger.js';

let expireOffersInterval = null;
let fssaiExpiryInterval = null;
let subscriptionBillingInterval = null;
let autoDeliverInterval = null;
let stuckOrderInterval = null;
let pushCampaignInterval = null;
let recommendationsInterval = null;
let trackingSyncInterval = null;
let flashSyncInterval = null;

const shutdown = async (signal) => {
    logger.info(`${signal} received, stopping scheduled jobs`);
    if (expireOffersInterval) clearInterval(expireOffersInterval);
    if (fssaiExpiryInterval) clearInterval(fssaiExpiryInterval);
    if (subscriptionBillingInterval) clearInterval(subscriptionBillingInterval);
    if (autoDeliverInterval) clearInterval(autoDeliverInterval);
    if (stuckOrderInterval) clearInterval(stuckOrderInterval);
    if (pushCampaignInterval) clearInterval(pushCampaignInterval);
    if (recommendationsInterval) clearInterval(recommendationsInterval);
    if (trackingSyncInterval) clearInterval(trackingSyncInterval);
    if (flashSyncInterval) clearInterval(flashSyncInterval);

    try {
        await disconnectDB();
        await closeRedis();
        logger.info('Scheduled jobs stopped cleanly');
        process.exit(0);
    } catch (err) {
        logger.error(`Scheduled jobs shutdown error: ${err.message}`);
        process.exit(1);
    }
};

const start = async () => {
    try {
        validateConfig();
        await connectDB();
        if (config.redisEnabled) {
            await connectRedis();
        }
        // Scheduled jobs track courier shipments: use the admin panel's Shiprocket login too.
        const shipping = await import('../src/modules/commerce/delivery/services/shipping/index.js');
        await shipping.refreshShippingConfig();
        shipping.startShippingConfigRefresh();

        const orderService = await import('../src/modules/commerce/orders/services/order.service.js');

        const runStuckOrderWatchdog = async () => {
            try {
                await orderService.recoverStuckOrders();
            } catch (err) {
                logger.error(`Scheduled jobs watchdog error: ${err.message}`);
            }
        };

        /**
         * Closes trips a rider picked up but never marked delivered.
         *
         * autoDeliverStaleOrders already existed and was never called from
         * anywhere, so orders stuck after pickup sat open indefinitely: the
         * rider could not take another job and the customer kept seeing a live
         * order. It only touches post-pickup states — an order nobody ever
         * collected is the acceptance-window expiry's problem, not this one's,
         * because recording it as delivered would credit a seller and a rider
         * for goods that never moved.
         *
         * Every 15 minutes against a 4-hour cutoff, so the sweep granularity is
         * far finer than the thing it is looking for.
         */
        const runAutoDeliver = async () => {
            try {
                const closed = await orderService.autoDeliverStaleOrders();
                if (closed > 0) logger.info(`Auto-closed ${closed} stale delivered order(s)`);
            } catch (err) {
                logger.error(`Auto-deliver sweep error: ${err.message}`);
            }
        };

        const runExpire = async () => {
            try {
                await expireExpiredOffers();
            } catch (err) {
                logger.error(`Expire offers error: ${err.message}`);
            }
        };

        const runFssaiExpirySync = async () => {
            try {
                await syncExpiredFssaiNotifications();
            } catch (err) {
                logger.error(`FSSAI expiry sync error: ${err.message}`);
            }
        };

        const runSubscriptionBilling = async () => {
            try {
                // Idempotent: bills only closed, not-yet-invoiced calendar months.
                await runBillingCatchUp();
            } catch (err) {
                logger.error(`Monthly subscription billing error: ${err.message}`);
            }
        };

        // Courier tracking refresh (the BullMQ worker runs it every 30 minutes).
        const runTrackingSync = async () => {
            try {
                const { syncActiveShipmentTracking } = await import('../src/modules/commerce/orders/services/shipmentAdmin.service.js');
                const results = await syncActiveShipmentTracking();
                const { finishPendingCourierWork } = await import('../src/modules/commerce/orders/services/courierBooking.service.js');
                Object.assign(results, await finishPendingCourierWork());
                if (results.due) logger.info(`Courier tracking synced: ${JSON.stringify(results)}`);
            } catch (err) {
                logger.error(`Courier tracking sync error: ${err.message}`);
            }
        };

        // Shadowfax riders on Quick orders (the BullMQ worker runs it every 2 minutes).
        const runFlashSync = async () => {
            try {
                const { syncActiveFlashOrders } = await import('../src/modules/commerce/delivery/services/shipping/shadowfaxFlash.service.js');
                await syncActiveFlashOrders();
            } catch (err) {
                logger.error(`Shadowfax Flash sync error: ${err.message}`);
            }
        };

        // Co-purchase pairs for "Frequently bought together" (the BullMQ worker runs it at 02:30).
        const runRecommendations = async () => {
            try {
                const { buildCoPurchaseRecommendations } = await import('../src/modules/commerce/recommendations/services/recommendation.service.js');
                const results = await buildCoPurchaseRecommendations({ days: 90 });
                logger.info(`Product recommendations rebuilt: ${JSON.stringify(results)}`);
            } catch (err) {
                logger.error(`Product recommendations build error: ${err.message}`);
            }
        };

        // Marketing push campaigns, for deployments without the BullMQ maintenance worker.
        const { processDueCampaigns } = await import('../src/modules/commerce/campaigns/services/pushCampaign.service.js');
        const runPushCampaigns = async () => {
            try {
                await processDueCampaigns();
            } catch (err) {
                logger.error(`Push campaign sweep error: ${err.message}`);
            }
        };

        await runStuckOrderWatchdog();
        await runExpire();
        await runFssaiExpirySync();
        await runSubscriptionBilling();
        await runAutoDeliver();

        expireOffersInterval = setInterval(runExpire, 5 * 60 * 1000);
        fssaiExpiryInterval = setInterval(runFssaiExpirySync, 60 * 60 * 1000);
        subscriptionBillingInterval = setInterval(runSubscriptionBilling, 6 * 60 * 60 * 1000);
        autoDeliverInterval = setInterval(runAutoDeliver, 15 * 60 * 1000);
        // Ran once at startup only, so a dispatch that wedged an hour later
        // stayed wedged until someone restarted the process.
        stuckOrderInterval = setInterval(runStuckOrderWatchdog, 2 * 60 * 1000);
        pushCampaignInterval = setInterval(runPushCampaigns, 60 * 1000);
        void runPushCampaigns();
        await runRecommendations();
        recommendationsInterval = setInterval(runRecommendations, 24 * 60 * 60 * 1000);
        flashSyncInterval = setInterval(runFlashSync, 2 * 60 * 1000);
        trackingSyncInterval = setInterval(runTrackingSync, 30 * 60 * 1000);

        logger.info('Scheduled jobs runner started');
    } catch (err) {
        logger.error(`Failed to start scheduled jobs runner: ${err.message}`);
        process.exit(1);
    }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

await start();
