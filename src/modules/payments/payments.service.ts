import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type OrderRecord, type OrderItem, type ProductRecord, type UserRecord } from "../../config/collections.js";
import { AppError } from "../../middleware/errors.js";
import { userDocFilter } from "../../utils/format.js";

export interface OrderSummary {
  items: Array<{
    productId: string;
    productName: string;
    sellerId: string;
    sellerName: string;
    thumbnailUrl: string;
    regularAmount: number;
    unitAmount: number;
    discountAmount: number;
    quantity: number;
    fileKey: string;
  }>;
  subtotal: number;
  discountAmount: number;
  totalAmount: number;
  currency: string;
}

export async function buildOrderSummary(productIds: string[], currency: string): Promise<OrderSummary> {
  const db = getDatabase();
  const uniqueIds = [...new Set(productIds)];
  const products = await db.collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .find({ _id: { $in: uniqueIds }, status: "approved" }).toArray();
  if (products.length !== uniqueIds.length) {
    throw new AppError(400, "One or more products are no longer available.", "PRODUCT_UNAVAILABLE");
  }
  const items = products.map((product) => {
    const regularAmount = Math.round(product.price * 100);
    const unitAmount = Math.round(product.effectivePrice * 100);
    if (!Number.isSafeInteger(unitAmount) || unitAmount < 0 || !Number.isSafeInteger(regularAmount)) {
      throw new AppError(400, "A product price is invalid.", "INVALID_PRICE");
    }
    return {
      productId: product._id,
      productName: product.name,
      sellerId: product.sellerId,
      sellerName: product.sellerName,
      thumbnailUrl: product.thumbnailUrl,
      regularAmount,
      unitAmount,
      discountAmount: regularAmount - unitAmount,
      quantity: 1,
      fileKey: product.fileKey,
    };
  });
  const subtotal = items.reduce((sum, item) => sum + item.regularAmount, 0);
  const discountAmount = items.reduce((sum, item) => sum + item.discountAmount, 0);
  return { items, subtotal, discountAmount, totalAmount: subtotal - discountAmount, currency };
}

export function safeOrder(order: OrderRecord) {
  const { items, ...rest } = order;
  return {
    ...rest,
    items: items.map(({ fileKey: _fileKey, ...item }: OrderItem) => item),
  };
}

/** Idempotent webhook-driven payment confirmation. Never trusts frontend status. */
export async function confirmPaidOrder(orderId: string, buyerId: string, sessionId: string, transactionId: string) {
  const db = getDatabase();
  const result = await db.collection<OrderRecord>(COLLECTIONS.ORDERS).updateOne(
    { _id: orderId, buyerId, stripeSessionId: sessionId, paymentStatus: "unpaid" },
    { $set: {
      paymentStatus: "paid",
      orderStatus: "paid",
      transactionId,
      validatedAt: new Date(),
      updatedAt: new Date(),
    } },
  );
  if (!result.modifiedCount) return false;
  const order = await db.collection<OrderRecord>(COLLECTIONS.ORDERS).findOne({ _id: orderId });
  if (order) {
    for (const item of order.items) {
      await db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).updateOne(
        { _id: item.productId },
        { $inc: { totalSales: item.quantity } },
      );
    }
  }
  return true;
}

export async function failOrder(orderId: string) {
  await getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).updateOne(
    { _id: orderId, paymentStatus: "unpaid" },
    { $set: { paymentStatus: "failed", orderStatus: "payment_failed", updatedAt: new Date() } },
  );
}

export async function getBuyerName(buyerId: string, fallbackEmail: string) {
  const user = await getDatabase().collection<UserRecord>(COLLECTIONS.USERS)
    .findOne(userDocFilter<UserRecord>(buyerId), { projection: { name: 1 } });
  return user?.name ?? fallbackEmail.split("@")[0] ?? "Buyer";
}
