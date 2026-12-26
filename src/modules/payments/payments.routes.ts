import { randomUUID } from "node:crypto";
import { Router } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { env } from "../../config/env.js";
import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type OrderRecord } from "../../config/collections.js";
import { verifyAdmin, verifyBuyer, verifyToken, verifyAuthenticatedUser } from "../../middleware/auth.js";
import { AppError, asyncHandler, formatZodError } from "../../middleware/errors.js";
import { escapeRegex, paginationMeta, parsePageSize, parsePositivePage } from "../../utils/format.js";
import { buildOrderSummary, confirmPaidOrder, failOrder, getBuyerName, safeOrder } from "./payments.service.js";

export const paymentsRouter = Router();
const stripe = env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : null;
const currency = env.STRIPE_CURRENCY.toLowerCase();

const cartSchema = z.object({ productIds: z.array(z.string().min(1)).min(1).max(20) }).strict();

function parseCart(body: unknown) {
  const parsed = cartSchema.safeParse(body);
  if (!parsed.success) throw new AppError(400, "Choose between 1 and 20 products.", "INVALID_CART", formatZodError(parsed.error));
  if (new Set(parsed.data.productIds).size !== parsed.data.productIds.length) {
    throw new AppError(400, "The cart contains duplicate products.", "DUPLICATE_PRODUCT");
  }
  return parsed.data.productIds;
}

paymentsRouter.post("/summary", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const productIds = parseCart(req.body);
  const summary = await buildOrderSummary(productIds, currency);
  res.json({
    items: summary.items.map(({ fileKey: _fileKey, ...item }) => item),
    subtotal: summary.subtotal,
    discountAmount: summary.discountAmount,
    totalAmount: summary.totalAmount,
    currency,
  });
}));

paymentsRouter.post("/checkout", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const productIds = parseCart(req.body);
  if (!stripe) throw new AppError(503, "Payments are not configured yet. Set STRIPE_SECRET_KEY.", "PAYMENTS_UNAVAILABLE");
  const user = verifyAuthenticatedUser(req);
  const summary = await buildOrderSummary(productIds, currency);
  const orderId = randomUUID();
  const now = new Date();
  const order: OrderRecord = {
    _id: orderId,
    buyerId: user.id,
    buyerName: user.name,
    buyerEmail: user.email,
    items: summary.items,
    subtotal: summary.subtotal,
    discountAmount: summary.discountAmount,
    totalAmount: summary.totalAmount,
    currency,
    paymentStatus: "unpaid",
    orderStatus: "pending",
    gateway: "stripe",
    createdAt: now,
    updatedAt: now,
  };
  await getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).insertOne(order);
  try {
    const checkout = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: user.email,
      line_items: summary.items.map((item) => ({
        price_data: { currency, product_data: { name: item.productName }, unit_amount: item.unitAmount },
        quantity: 1,
      })),
      metadata: { orderId, buyerId: user.id },
      success_url: `${env.CLIENT_ORIGIN}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${env.CLIENT_ORIGIN}/payment/cancelled?order=${orderId}`,
    }, { idempotencyKey: `pixelmart-order-${orderId}` });
    await getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS)
      .updateOne({ _id: orderId }, { $set: { stripeSessionId: checkout.id, updatedAt: new Date() } });
    res.status(201).json({
      orderId,
      checkoutUrl: checkout.url,
      subtotal: summary.subtotal,
      discountAmount: summary.discountAmount,
      totalAmount: summary.totalAmount,
      currency,
    });
  } catch (error) {
    await failOrder(orderId);
    throw error;
  }
}));

paymentsRouter.post("/webhook", asyncHandler(async (req, res) => {
  if (!stripe || !env.STRIPE_WEBHOOK_SECRET) throw new AppError(503, "Payment webhook is not configured.");
  const signature = req.headers["stripe-signature"];
  if (typeof signature !== "string" || !Buffer.isBuffer(req.body)) throw new AppError(400, "Invalid webhook request.");
  let event: Stripe.Event;
  try { event = stripe.webhooks.constructEvent(req.body, signature, env.STRIPE_WEBHOOK_SECRET); }
  catch { throw new AppError(400, "Payment signature verification failed."); }

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.payment_status === "paid" && session.metadata?.orderId && session.metadata?.buyerId) {
      await confirmPaidOrder(
        session.metadata.orderId,
        session.metadata.buyerId,
        session.id,
        String(session.payment_intent ?? session.id),
      );
    }
  } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.metadata?.orderId) await failOrder(session.metadata.orderId);
  }
  res.status(200).json({ received: true });
}));

paymentsRouter.get("/orders/mine", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const page = parsePositivePage(req.query.page);
  const limit = parsePageSize(req.query.limit, 10);
  const filter = { buyerId: user.id };
  const orders = getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS);
  const [total, rows] = await Promise.all([
    orders.countDocuments(filter),
    orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  res.json({ orders: rows.map(safeOrder), pagination: paginationMeta(total, page, limit) });
}));

paymentsRouter.get("/orders/:orderId", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const order = await getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS)
    .findOne({ _id: req.params.orderId, buyerId: user.id });
  if (!order) throw new AppError(404, "Order not found.", "ORDER_NOT_FOUND");
  res.json({ order: safeOrder(order) });
}));

paymentsRouter.get("/session/:sessionId", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const orders = getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS);
  let order = await orders.findOne({ stripeSessionId: req.params.sessionId, buyerId: user.id });
  if (!order) throw new AppError(404, "Payment order not found.", "ORDER_NOT_FOUND");

  // Handle delayed webhooks by verifying directly with Stripe when payment is still pending.
  if (order.paymentStatus === "unpaid" && stripe) {
    try {
      const session = await stripe.checkout.sessions.retrieve(req.params.sessionId);
      if (session.payment_status === "paid" && session.metadata?.orderId === order._id) {
        await confirmPaidOrder(order._id, user.id, session.id, String(session.payment_intent ?? session.id));
        order = await orders.findOne({ _id: order._id });
      } else if (session.status === "expired") {
        await failOrder(order._id);
        order = await orders.findOne({ _id: order._id });
      }
    } catch (error) {
      console.warn("Stripe session lookup failed", error);
    }
  }
  res.json({ order: safeOrder(order!) });
}));

paymentsRouter.get("/admin/transactions", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const status = typeof req.query.status === "string" ? req.query.status : "";
  const page = parsePositivePage(req.query.page);
  const limit = parsePageSize(req.query.limit, 20, 100);
  const filter: Record<string, unknown> = {
    ...(["unpaid", "paid", "failed"].includes(status) ? { paymentStatus: status } : {}),
    ...(q ? { $or: [
      { transactionId: new RegExp(escapeRegex(q), "i") },
      { _id: new RegExp(escapeRegex(q), "i") },
      { buyerEmail: new RegExp(escapeRegex(q), "i") },
    ] } : {}),
  };
  const orders = getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS);
  const [total, rows] = await Promise.all([
    orders.countDocuments(filter),
    orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  // Expose only non-sensitive validation details.
  const transactions = rows.map((order) => ({
    _id: order._id,
    transactionId: order.transactionId ?? null,
    orderId: order._id,
    buyerId: order.buyerId,
    buyerName: order.buyerName,
    buyerEmail: order.buyerEmail,
    gateway: order.gateway,
    amount: order.totalAmount,
    currency: order.currency,
    paymentStatus: order.paymentStatus,
    validatedAt: order.validatedAt ?? null,
    createdAt: order.createdAt,
  }));
  res.json({ transactions, pagination: paginationMeta(total, page, limit) });
}));
