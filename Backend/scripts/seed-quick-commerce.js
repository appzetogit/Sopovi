/**
 * Seeds an e-commerce catalog: a zone, two sellers, retail categories with
 * subcategories, and products with real stock counts per channel.
 *
 * Channels: the first seller sells in Quick and Shop, the second in Quick
 * only. The first seller's products rotate between Quick-only, Shop-only and
 * both (with a different count in each channel); the second seller's are
 * Quick-only.
 *
 * Idempotent — re-running updates the same documents rather than duplicating
 * them, so it is safe to run against a database that already has this data.
 *
 *   node scripts/seed-quick-commerce.js
 *   node scripts/seed-quick-commerce.js --city=indore
 *   node scripts/seed-quick-commerce.js --wipe   (removes only what this seeds)
 *
 * --city picks the zone and its stores (see CITIES). Seeding a second city adds
 * its zone and stores next to the first; the shared catalogue is reused.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { Zone } from '../src/modules/commerce/admin/models/zone.model.js';
import { Category } from '../src/modules/commerce/admin/models/category.model.js';
import { Product } from '../src/modules/commerce/admin/models/product.model.js';
import { Seller } from '../src/modules/commerce/seller/models/seller.model.js';
import { availableInPipeline } from '../src/modules/commerce/shared/channels.js';

const SEED_TAG = 'seed:quick-commerce';

/**
 * A city preset: the zone ring (plain lat/lng, not GeoJSON), its Quick delivery
 * promise, and the stores inside it. Pick one with --city=<key>; boxes are wide
 * enough that any address in the city falls inside.
 */
const CITIES = {
    bengaluru: {
        zoneName: 'Bengaluru Central',
        etaMinutes: 12,
        ring: [
            { latitude: 12.80, longitude: 77.40 },
            { latitude: 13.20, longitude: 77.40 },
            { latitude: 13.20, longitude: 77.80 },
            { latitude: 12.80, longitude: 77.80 },
        ],
        sellers: [
            { sellerName: 'Sopovi Express', ownerName: 'Ravi Kumar', ownerEmail: 'sopoviexpress@example.com', ownerPhone: '9000000101', latitude: 12.9716, longitude: 77.5946, estimatedDeliveryTime: '10-15 mins', city: 'Bengaluru', state: 'Karnataka', pincode: '560001' },
            { sellerName: 'Sopovi Select', ownerName: 'Anita Sharma', ownerEmail: 'sopoviselect@example.com', ownerPhone: '9000000102', latitude: 12.9352, longitude: 77.6245, estimatedDeliveryTime: '15-20 mins', city: 'Bengaluru', state: 'Karnataka', pincode: '560034' },
        ],
    },
    indore: {
        zoneName: 'Indore City',
        etaMinutes: 10,
        ring: [
            { latitude: 22.62, longitude: 75.75 },
            { latitude: 22.82, longitude: 75.75 },
            { latitude: 22.82, longitude: 76.00 },
            { latitude: 22.62, longitude: 76.00 },
        ],
        sellers: [
            { sellerName: 'Vijay Nagar Daily', ownerName: 'Rahul Verma', ownerEmail: 'vijaynagar@example.com', ownerPhone: '9000000201', latitude: 22.7533, longitude: 75.8937, estimatedDeliveryTime: '10-15 mins', city: 'Indore', state: 'Madhya Pradesh', pincode: '452010' },
            { sellerName: 'Palasia Fresh Mart', ownerName: 'Neha Jain', ownerEmail: 'palasia@example.com', ownerPhone: '9000000202', latitude: 22.7244, longitude: 75.8839, estimatedDeliveryTime: '15-20 mins', city: 'Indore', state: 'Madhya Pradesh', pincode: '452001' },
        ],
    },
};

const cityArg = (process.argv.find((a) => a.startsWith('--city=')) || '').split('=')[1] || 'bengaluru';
const CITY = CITIES[cityArg.toLowerCase()];
if (!CITY) {
    console.error(`Unknown --city=${cityArg}. Use one of: ${Object.keys(CITIES).join(', ')}`);
    process.exit(1);
}
const ZONE_RING = CITY.ring;
const SELLERS = CITY.sellers;

// parent -> children. Two levels, which is the ceiling the model enforces.
const CATEGORIES = {
    Fashion: ['Men T-Shirts', 'Women Kurtas', 'Casual Shirts'],
    Electronics: ['Audio & Earbuds', 'Chargers & Cables', 'Smartwatches'],
    'Footwear & Bags': ['Sneakers', 'Backpacks & Totes'],
    'Home & Living': ['Drinkware & Bottles', 'Desk & Organizers'],
    'Beauty & Grooming': ['Skincare', 'Fragrances'],
};

/**
 * GST varies by e-commerce category: apparel under 1000 is 5%, footwear/higher
 * apparel 12%, and electronics, accessories & fragrances 18%.
 */
const PRODUCTS = [
    // sub, name, brand, pack/spec, price, mrp, gst, stock, foodType
    ['Men T-Shirts', 'Oversized Cotton Crew Tee', 'Sopovi Studio', '100% Cotton · M', 599, 899, 5, 85, null],
    ['Men T-Shirts', 'Pique Polo T-Shirt', 'Urban Loom', 'Combed Cotton · L', 799, 1199, 5, 60, null],
    ['Women Kurtas', 'Block Print Straight Kurta', 'Aavya', 'Rayon · M', 899, 1499, 5, 48, null],
    ['Women Kurtas', 'Chikankari Festive Kurta', 'Aavya', 'Cotton Blend · L', 1299, 1899, 12, 32, null],
    ['Casual Shirts', 'Oxford Button-Down Shirt', 'Urban Loom', 'Slim Fit · L', 1199, 1699, 12, 40, null],
    ['Casual Shirts', 'Linen Breeze Resort Shirt', 'Sopovi Studio', 'Linen Blend · M', 1399, 1999, 12, 24, null],

    ['Audio & Earbuds', 'ANC Wireless Earbuds Pro', 'VoltSound', '40h Battery · BT 5.3', 1799, 2999, 18, 55, null],
    ['Audio & Earbuds', 'Portable Bluetooth Speaker', 'VoltSound', '12W · IPX5', 1499, 2299, 18, 30, null],
    ['Chargers & Cables', '65W GaN Fast Charger', 'ChargeCore', 'Dual USB-C PD', 1599, 2499, 18, 65, null],
    ['Chargers & Cables', 'Braided USB-C Cable 1.5m', 'ChargeCore', '100W · Nylon', 349, 599, 18, 120, null],
    ['Smartwatches', 'AMOLED Fitness Smartwatch', 'PulseTrack', '1.43" · SpO2 & GPS', 2499, 3999, 18, 22, null],

    ['Sneakers', 'CloudWalk Everyday Sneakers', 'StrideLab', 'Mesh Upper · UK 9', 1899, 2799, 12, 36, null],
    ['Sneakers', 'Classic Canvas Low-Tops', 'StrideLab', 'Rubber Sole · UK 8', 1199, 1699, 12, 44, null],
    ['Backpacks & Totes', '15.6" Laptop Commuter Backpack', 'CarryCraft', '24L · Water Resistant', 1499, 2199, 18, 38, null],
    ['Backpacks & Totes', 'Canvas Everyday Tote Bag', 'CarryCraft', 'Heavyweight 14oz', 699, 999, 12, 52, null],

    ['Drinkware & Bottles', 'Insulated Steel Flask 750ml', 'NordicHome', '24h Cold · Matte Black', 649, 999, 18, 70, null],
    ['Drinkware & Bottles', 'Ceramic Coffee Mug Set', 'NordicHome', 'Set of 2 · 320ml', 499, 799, 12, 35, null],
    ['Desk & Organizers', 'Aluminum Foldable Laptop Stand', 'DeskCraft', '6-Angle · Silver', 899, 1499, 18, 45, null],
    ['Desk & Organizers', 'Vegan Leather Desk Mat', 'DeskCraft', '80x40 cm · Slate', 599, 899, 18, 33, null],

    ['Skincare', 'Niacinamide 10% Glow Serum', 'Botanica', '30 ml · Daily Care', 449, 599, 18, 42, null],
    ['Skincare', 'SPF 50 Matte Gel Sunscreen', 'Botanica', '50 g · No White Cast', 399, 549, 18, 50, null],
    ['Fragrances', 'Ocean Mist Eau De Parfum', 'ScentHouse', '50 ml · Fresh Citrus', 999, 1499, 18, 28, null],
    // Deliberately zero, so the out-of-stock rendering has something to show.
    ['Fragrances', 'Midnight Oud Eau De Parfum', 'ScentHouse', '100 ml · Woody', 1499, 2199, 18, 0, null],
];

async function main() {
    const wipe = process.argv.includes('--wipe');

    await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI, { serverSelectionTimeoutMS: 30000 });
    console.log(`connected -> ${mongoose.connection.name}`);

    if (wipe) {
        const sellerIds = (await Seller.find({ website: SEED_TAG }).select('_id').lean())
            .map((s) => s._id);
        const removed = await Promise.all([
            Product.deleteMany({ sellerId: { $in: sellerIds } }),
            Seller.deleteMany({ website: SEED_TAG }),
            Category.deleteMany({ type: SEED_TAG }),
            Zone.deleteMany({ serviceLocation: SEED_TAG }),
        ]);
        console.log('wiped:', removed.map((r) => r.deletedCount).join(', '));
        await mongoose.disconnect();
        return;
    }

    // --- zone ---
    const zone = await Zone.findOneAndUpdate(
        { name: CITY.zoneName },
        {
            $set: {
                name: CITY.zoneName,
                zoneName: CITY.zoneName,
                etaMinutes: CITY.etaMinutes,
                country: 'India',
                serviceLocation: SEED_TAG,
                unit: 'kilometer',
                isActive: true,
                coordinates: ZONE_RING,
            },
        },
        { upsert: true, new: true },
    );
    console.log(`zone: ${zone.name}`);

    // --- sellers ---
    const sellers = [];
    const approvedChannel = { status: 'approved', rejectionReason: null, appliedAt: new Date(), decidedAt: new Date() };
    const noChannel = { status: 'none', rejectionReason: null, appliedAt: null, decidedAt: null };
    for (const [sellerIndex, s] of SELLERS.entries()) {
        const doc = await Seller.findOneAndUpdate(
            { ownerPhone: s.ownerPhone },
            {
                $set: {
                    ...s,
                    zoneId: zone._id,
                    status: 'approved',
                    accountStatus: 'active',
                    approvedAt: new Date(),
                    // First seller: both channels; second: Quick only.
                    channels: {
                        quick: approvedChannel,
                        shop: sellerIndex === 0 ? approvedChannel : noChannel,
                    },
                    isAcceptingOrders: true,
                    // Open around the clock so a test order is never refused for
                    // being outside trading hours.
                    openingTime: '12:00 AM',
                    closingTime: '11:59 PM',
                    openDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
                    addressLine1: s.addressLine1 || 'Main Road',
                    area: s.area || 'Central',
                    // The Shop channel needs a real 6-digit pickup pincode.
                    city: s.city,
                    state: s.state,
                    pincode: s.pincode,
                    location: { type: 'Point', coordinates: [s.longitude, s.latitude] },
                    rating: 4.4,
                    totalRatings: 120,
                    // Marker for --wipe; sellers have no dedicated tag field.
                    website: SEED_TAG,
                },
            },
            { upsert: true, new: true, setDefaultsOnInsert: true },
        );
        sellers.push(doc);
        console.log(`seller: ${doc.sellerName}`);
    }

    // Remove previous seed:quick-commerce categories/products (e.g. legacy grocery items)
    // while keeping the existing Seller and Zone documents intact.
    const seededSellerIds = sellers.map((s) => s._id);
    await Product.deleteMany({ sellerId: { $in: seededSellerIds } });
    await Category.deleteMany({ type: SEED_TAG });

    // --- categories (parent then children) ---
    const subByName = new Map();
    let order = 0;
    for (const [parentName, children] of Object.entries(CATEGORIES)) {
        const parent = await Category.findOneAndUpdate(
            { name: parentName, sellerId: { $exists: false } },
            {
                $set: {
                    name: parentName,
                    type: SEED_TAG,
                    approvalStatus: 'approved',
                    isApproved: true,
                    isActive: true,
                    sortOrder: order++,
                },
                $unset: { parentId: 1 },
            },
            { upsert: true, new: true },
        );

        for (const childName of children) {
            const child = await Category.findOneAndUpdate(
                { name: childName, sellerId: { $exists: false } },
                {
                    $set: {
                        name: childName,
                        type: SEED_TAG,
                        parentId: parent._id,
                        approvalStatus: 'approved',
                        isApproved: true,
                        isActive: true,
                        sortOrder: order++,
                    },
                },
                { upsert: true, new: true },
            );
            subByName.set(childName, child);
        }
    }
    console.log(`categories: ${Object.keys(CATEGORIES).length} parents, ${subByName.size} subcategories`);

    // --- products, spread across both sellers ---
    let created = 0;
    for (const [productIndex, [subName, name, brand, packSize, price, mrp, gstRate, stockQty, foodType]] of PRODUCTS.entries()) {
        const category = subByName.get(subName);
        if (!category) continue;

        for (const [index, seller] of sellers.entries()) {
            // The second seller stocks a subset and prices slightly higher, so
            // the same product genuinely appears from two sellers at two prices.
            if (index === 1 && created % 3 === 0) continue;
            const sellerPrice = index === 1 ? Math.min(Math.round(price * 1.05), mrp || Infinity) : price;

            // Which channels this listing is in, and its count in each.
            const count = index === 1 ? Math.ceil(stockQty / 2) : stockQty;
            const kind = index === 1 ? 'quick' : ['quick', 'shop', 'both'][productIndex % 3];
            const channels = { quick: kind !== 'shop', shop: kind !== 'quick' };
            const stock = {
                quick: channels.quick ? count : null,
                // Shop keeps its own, larger warehouse count.
                shop: channels.shop ? (kind === 'both' ? count * 3 : count) : null,
            };

            const doc = await Product.findOneAndUpdate(
                { sellerId: seller._id, name },
                {
                    $set: {
                        sellerId: seller._id,
                        categoryId: category._id,
                        categoryName: category.name,
                        name,
                        brand,
                        packSize,
                        description: `${brand ? brand + ' ' : ''}${name}${packSize ? ' - ' + packSize : ''}`,
                        price: sellerPrice,
                        mrp: mrp || null,
                        otherPrice: 0,
                        gstRate,
                        channels,
                        stock,
                        lowStockThreshold: { quick: channels.quick ? 10 : null, shop: channels.shop ? 10 : null },
                        maxQtyPerOrder: 10,
                        foodType,
                        approvalStatus: 'approved',
                        approvedAt: new Date(),
                    },
                },
                { upsert: true, new: true, setDefaultsOnInsert: true },
            );
            // availableIn / isAvailable follow the counts, as every listing expects.
            await Product.collection.updateOne({ _id: doc._id }, availableInPipeline());
            created++;
        }
    }
    console.log(`products: ${created} listings across ${sellers.length} sellers`);

    const outOfStock = await Product.countDocuments({
        sellerId: { $in: sellers.map((s) => s._id) },
        $or: [{ 'stock.quick': 0 }, { 'stock.shop': 0 }],
    });
    console.log(`   (${outOfStock} deliberately out of stock)`);

    await mongoose.disconnect();
    console.log('done');
}

main().catch((err) => {
    console.error('seed failed:', err.message);
    process.exit(1);
});
