import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type ProductRecord, type ReviewRecord } from "../../config/collections.js";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken, verifyAuthenticatedUser } from "../../middleware/auth.js";
import { AppError, asyncHandler, formatZodError } from "../../middleware/errors.js";

export const reviewsRouter = Router();

const reviewInput = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(10).max(1200),
}).strict();

export async function hasPaidPurchase(buyerId: string, productId: string) {
  return Boolean(await getDatabase().collection(COLLECTIONS.ORDERS).findOne({
    buyerId,
    paymentStatus: "paid",
    items: { $elemMatch: { productId } },
  }, { projection: { _id: 1 } }));
}

/** Keeps product rating metadata in sync with visible database review documents. */
export async function refreshProductRating(productId: string) {
  const stats = await getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS).aggregate([
    { $match: { productId, status: "visible" } },
    { $group: { _id: null, average: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]).toArray();
  await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS).updateOne(
    { _id: productId },
    { $set: {
      ratingAverage: stats[0] ? Math.round(stats[0].average * 10) / 10 : 0,
      reviewCount: stats[0]?.count ?? 0,
    } },
  );
}

reviewsRouter.get("/product/:productId", asyncHandler(async (req, res) => {
  const reviews = await getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS)
    .find({ productId: req.params.productId, status: "visible" })
    .sort({ createdAt: -1 }).limit(50).toArray();
  res.json({ reviews });
}));

reviewsRouter.get("/featured", asyncHandler(async (req, res) => {
  const limit = Math.min(12, Math.max(4, Number(req.query.limit) || 6));
  const reviews = await getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS).aggregate([
    { $match: { status: "visible" } },
    { $sort: { createdAt: -1 } },
    { $limit: limit },
    { $lookup: { from: COLLECTIONS.PRODUCTS, localField: "productId", foreignField: "_id", as: "product" } },
    { $project: { buyerName: 1, rating: 1, comment: 1, createdAt: 1, productName: { $first: "$product.name" }, productId: { $first: "$product._id" } } },
  ]).toArray();
  res.json({ reviews });
}));

reviewsRouter.get("/mine", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const reviews = await getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS)
    .find({ buyerId: user.id }).sort({ updatedAt: -1 }).toArray();
  res.json({ reviews });
}));

reviewsRouter.get("/seller/mine", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const reviews = await getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS)
    .find({ sellerId: user.id, status: "visible" })
    .sort({ createdAt: -1 }).toArray();
  res.json({ reviews });
}));

reviewsRouter.post("/product/:productId", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const parsed = reviewInput.safeParse(req.body);
  if (!parsed.success) throw new AppError(400, "A rating from 1–5 and a comment of at least 10 characters are required.", "INVALID_REVIEW", formatZodError(parsed.error));
  const user = verifyAuthenticatedUser(req);
  const productId = req.params.productId!;
  const product = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .findOne({ _id: productId, status: "approved" }, { projection: { name: 1, sellerId: 1 } });
  if (!product) throw new AppError(404, "Approved product not found.", "PRODUCT_NOT_FOUND");
  if (product.sellerId === user.id) throw new AppError(403, "Sellers cannot review their own products.", "OWN_PRODUCT_REVIEW");
  if (!await hasPaidPurchase(user.id, productId)) throw new AppError(403, "A verified paid purchase is required to review this product.", "PURCHASE_REQUIRED");

  const now = new Date();
  const review: ReviewRecord = {
    _id: randomUUID(),
    productId,
    productName: product.name,
    sellerId: product.sellerId,
    buyerId: user.id,
    buyerName: user.name,
    ...parsed.data,
    status: "visible",
    createdAt: now,
    updatedAt: now,
  };
  try {
    await getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS).insertOne(review);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      throw new AppError(409, "You already reviewed this purchase. Update your existing review instead.", "REVIEW_EXISTS");
    }
    throw error;
  }
  await refreshProductRating(productId);
  res.status(201).json({ review });
}));

reviewsRouter.patch("/:id", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const parsed = reviewInput.safeParse(req.body);
  if (!parsed.success) throw new AppError(400, "Check the rating and review text.", "INVALID_REVIEW", formatZodError(parsed.error));
  const user = verifyAuthenticatedUser(req);
  const reviews = getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: req.params.id, buyerId: user.id });
  if (!existing) throw new AppError(404, "Your review was not found.", "REVIEW_NOT_FOUND");
  await reviews.updateOne({ _id: existing._id }, { $set: { ...parsed.data, status: "visible", updatedAt: new Date() } });
  await refreshProductRating(existing.productId);
  res.json({ message: "Review updated." });
}));

reviewsRouter.delete("/:id", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const reviews = getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: req.params.id, buyerId: user.id });
  if (!existing) throw new AppError(404, "Your review was not found.", "REVIEW_NOT_FOUND");
  await reviews.deleteOne({ _id: existing._id });
  await refreshProductRating(existing.productId);
  res.status(204).end();
}));

reviewsRouter.get("/admin/all", verifyToken, verifyAdmin, asyncHandler(async (_req, res) => {
  const reviews = await getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS).find({}).sort({ createdAt: -1 }).toArray();
  res.json({ reviews });
}));

reviewsRouter.delete("/admin/:id", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const reason = z.object({ reason: z.string().trim().min(8).max(500) }).strict().safeParse(req.body);
  if (!reason.success) throw new AppError(400, "A moderation reason of at least 8 characters is required.", "REASON_REQUIRED");
  const reviews = getDatabase().collection<ReviewRecord>(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: req.params.id });
  if (!existing) throw new AppError(404, "Review not found.", "REVIEW_NOT_FOUND");
  await reviews.updateOne({ _id: existing._id }, {
    $set: {
      status: "removed",
      moderationReason: reason.data.reason,
      moderatedAt: new Date(),
      moderatedBy: verifyAuthenticatedUser(req).id,
    },
  });
  await refreshProductRating(existing.productId);
  res.json({ message: "Review removed from public display." });
}));
