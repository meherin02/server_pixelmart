import { Router } from "express";
import Stripe from "stripe";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { env } from "../../config/env.js";
import { getDatabase } from "../../config/database.js";
import { AuthenticatedRequest, verifyBuyer, verifyToken } from "../../middleware/auth.js";

export const paymentsRouter = Router();
const stripe = env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : null;
const checkoutSchema = z.object({ productIds: z.array(z.string().min(1)).min(1).max(20) }).strict();

paymentsRouter.post("/checkout", verifyToken, verifyBuyer, async (req, res, next) => {
  const parsed = checkoutSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ message: "Choose between 1 and 20 products.", code: "INVALID_CART" }); return; }
  if (!stripe) { res.status(503).json({ message: "Payments are not configured yet.", code: "PAYMENTS_UNAVAILABLE" }); return; }
  try {
    const user = (req as AuthenticatedRequest).user!;
    const uniqueIds = [...new Set(parsed.data.productIds)];
    if (uniqueIds.length !== parsed.data.productIds.length) { res.status(400).json({ message: "The cart contains duplicate products.", code: "DUPLICATE_PRODUCT" }); return; }
    const products = await getDatabase().collection("products").find({ _id: { $in: uniqueIds }, status: "approved" }).toArray();
    if (products.length !== uniqueIds.length) { res.status(400).json({ message: "One or more products are no longer available.", code: "PRODUCT_UNAVAILABLE" }); return; }
    const items = products.map((product) => ({
      productId: product._id,
      productName: product.name,
      sellerId: product.sellerId,
      unitAmount: Math.round(Number(product.discountPrice ?? product.price) * 100),
      quantity: 1,
      fileKey: product.fileKey,
    }));
    if (items.some((item) => !Number.isSafeInteger(item.unitAmount) || item.unitAmount < 0)) {
      res.status(400).json({ message: "A product price is invalid.", code: "INVALID_PRICE" }); return;
    }
    const subtotal = items.reduce((sum, item) => sum + item.unitAmount, 0);
    const orderId = new ObjectId().toHexString();
    const order = {
      _id: orderId,
      buyerId: user.id,
      buyerEmail: user.email,
      items,
      subtotal,
      discountAmount: 0,
      totalAmount: subtotal,
      currency: env.STRIPE_CURRENCY.toLowerCase(),
      paymentStatus: "unpaid",
      orderStatus: "pending",
      gateway: "stripe",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await getDatabase().collection("orders").insertOne(order);
    try {
      const checkout = await stripe.checkout.sessions.create({
        mode: "payment",
        customer_email: user.email,
        line_items: items.map((item) => ({ price_data: { currency: order.currency, product_data: { name: item.productName }, unit_amount: item.unitAmount }, quantity: 1 })),
        metadata: { orderId, buyerId: user.id },
        success_url: `${env.CLIENT_ORIGIN}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${env.CLIENT_ORIGIN}/payment/cancelled?order=${orderId}`,
      }, { idempotencyKey: `pixelmart-order-${orderId}` });
      await getDatabase().collection("orders").updateOne({ _id: orderId }, { $set: { stripeSessionId: checkout.id, updatedAt: new Date() } });
      res.status(201).json({ orderId, checkoutUrl: checkout.url, amount: subtotal, currency: order.currency });
    } catch (error) {
      await getDatabase().collection("orders").updateOne({ _id: orderId, paymentStatus: "unpaid" }, { $set: { orderStatus: "payment_setup_failed", updatedAt: new Date() } });
      throw error;
    }
  } catch (error) { next(error); }
});

paymentsRouter.post("/webhook", async (req, res) => {
  if (!stripe || !env.STRIPE_WEBHOOK_SECRET) { res.status(503).json({ message: "Payment webhook is not configured." }); return; }
  const signature = req.headers["stripe-signature"];
  if (typeof signature !== "string" || !Buffer.isBuffer(req.body)) { res.status(400).json({ message: "Invalid webhook request." }); return; }
  let event: Stripe.Event;
  try { event = stripe.webhooks.constructEvent(req.body, signature, env.STRIPE_WEBHOOK_SECRET); }
  catch { res.status(400).json({ message: "Payment signature verification failed." }); return; }
  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.payment_status !== "paid" || !session.metadata?.orderId || !session.metadata?.buyerId) {
        res.status(200).json({ received: true }); return;
      }
      await getDatabase().collection("orders").updateOne(
        { _id: session.metadata.orderId, buyerId: session.metadata.buyerId, paymentStatus: "unpaid", stripeSessionId: session.id },
        { $set: { paymentStatus: "paid", orderStatus: "paid", transactionId: String(session.payment_intent ?? session.id), validatedAt: new Date(), updatedAt: new Date() } },
      );
    } else if (event.type === "checkout.session.expired" || event.type === "checkout.session.async_payment_failed") {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.metadata?.orderId) await getDatabase().collection("orders").updateOne({ _id: session.metadata.orderId, paymentStatus: "unpaid" }, { $set: { paymentStatus: "failed", orderStatus: "payment_failed", updatedAt: new Date() } });
    }
    res.status(200).json({ received: true });
  } catch (error) {
    console.error("Stripe webhook processing failed", error);
    res.status(500).json({ message: "Webhook processing failed." });
  }
});

paymentsRouter.get("/orders/mine", verifyToken, verifyBuyer, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const orders = await getDatabase().collection("orders").find({ buyerId: user.id }).sort({ createdAt: -1 }).toArray();
    res.json({ orders: orders.map(({ items, ...order }) => ({ ...order, items: items.map(({ fileKey: _fileKey, ...item }: { fileKey?: string; [key: string]: unknown }) => item) })) });
  } catch (error) { next(error); }
});

paymentsRouter.get("/session/:sessionId", verifyToken, verifyBuyer, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const order = await getDatabase().collection("orders").findOne({ stripeSessionId: req.params.sessionId, buyerId: user.id }, { projection: { _id: 1, paymentStatus: 1, orderStatus: 1, totalAmount: 1, currency: 1 } });
    if (!order) { res.status(404).json({ message: "Payment order not found.", code: "ORDER_NOT_FOUND" }); return; }
    res.json({ order });
  } catch (error) { next(error); }
});

