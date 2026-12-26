import { getDatabase } from "./database.js";
import { COLLECTIONS } from "./collections.js";

/** Frequently queried fields and aggregation inputs are indexed for fast lookups. */
export async function ensureIndexes() {
  const db = getDatabase();
  await Promise.all([
    db.collection(COLLECTIONS.USERS).createIndexes([
      { key: { email: 1 }, unique: true, name: "user_email_unique" },
      { key: { role: 1, accountStatus: 1, createdAt: -1 }, name: "user_role_status_created" },
    ]),
    db.collection(COLLECTIONS.SELLER_APPLICATIONS).createIndexes([
      { key: { userId: 1 }, unique: true, name: "one_application_per_user" },
      { key: { status: 1, submittedAt: -1 }, name: "applications_status_submitted" },
    ]),
    db.collection(COLLECTIONS.CATEGORIES).createIndexes([
      { key: { slug: 1 }, unique: true, name: "category_slug_unique" },
      { key: { status: 1, sortOrder: 1 }, name: "category_active_order" },
    ]),
    db.collection(COLLECTIONS.PRODUCTS).createIndexes([
      { key: { status: 1, createdAt: -1 }, name: "public_status_newest" },
      { key: { status: 1, category: 1, effectivePrice: 1 }, name: "public_category_price" },
      { key: { status: 1, effectivePrice: 1 }, name: "public_effective_price" },
      { key: { status: 1, totalSales: -1, createdAt: -1 }, name: "public_best_selling" },
      { key: { status: 1, ratingAverage: -1 }, name: "public_rating" },
      { key: { status: 1, fileType: 1 }, name: "public_file_type" },
      { key: { sellerId: 1, createdAt: -1 }, name: "seller_products" },
      { key: { name: "text", description: "text", tags: "text", sellerName: "text" }, name: "product_text_search" },
    ]),
    db.collection(COLLECTIONS.ORDERS).createIndexes([
      { key: { buyerId: 1, createdAt: -1 }, name: "buyer_orders" },
      { key: { paymentStatus: 1, createdAt: -1 }, name: "orders_payment_status" },
      { key: { stripeSessionId: 1 }, name: "orders_stripe_session" },
      { key: { "items.productId": 1 }, name: "orders_by_product" },
      { key: { "items.sellerId": 1, paymentStatus: 1 }, name: "orders_by_seller" },
    ]),
    db.collection(COLLECTIONS.REVIEWS).createIndexes([
      { key: { buyerId: 1, productId: 1 }, unique: true, name: "one_review_per_buyer_product" },
      { key: { productId: 1, status: 1, createdAt: -1 }, name: "visible_product_reviews" },
      { key: { sellerId: 1, createdAt: -1 }, name: "seller_product_reviews" },
    ]),
  ]);
}
