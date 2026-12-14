import { connectDB } from '../config/db.js';
import { refreshShippingConfig, startShippingConfigRefresh } from '../modules/commerce/delivery/services/shipping/index.js';

/**
 * What a worker process needs before it takes jobs. The API does this in
 * server.js; a worker is its own process, and without a connection every query
 * times out. The courier login saved in the admin panel is loaded too, or
 * tracking and dispatch here would use the mock courier.
 */
export async function prepareWorker() {
    await connectDB();
    await refreshShippingConfig();
    startShippingConfigRefresh();
}
