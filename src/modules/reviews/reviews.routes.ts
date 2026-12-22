import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { AuthenticatedRequest, verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../../middleware/auth.js";

export const reviewsRouter = Router();

export async function ensureReviewIndexes() {
  await getDatabase().collection("reviews").createIndexes([
    { key: { buyerId: 1, productId: 1 }, unique: true, name: "one_review_per_buyer_product" },
    { key: { productId: 1, status: 1, createdAt: -1 }, name: "visible_product_reviews" },
    { key: { sellerId: 1, createdAt: -1 }, name: "seller_product_reviews" },
  ]);
}

const reviewInput = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().min(10).max(1200) }).strict();

async function hasPaidPurchase(buyerId: string, productId: string) {
  return Boolean(await getDatabase().collection("orders").findOne({
    buyerId,
    paymentStatus: "paid",
    items: { $elemMatch: { productId } },
  }, { projection: { _id: 1 } }));
}

reviewsRouter.get("/product/:productId", async (req, res, next) => {
  try {
    const reviews = await getDatabase().collection("reviews").find({ productId: req.params.productId, status: "visible" }).sort({ createdAt: -1 }).limit(50).toArray();
    res.json({ reviews });
  } catch (error) { next(error); }
});

reviewsRouter.get("/mine", verifyToken, verifyBuyer, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const reviews = await getDatabase().collection("reviews").find({ buyerId: user.id }).sort({ updatedAt: -1 }).toArray();
    res.json({ reviews });
  } catch (error) { next(error); }
});

reviewsRouter.get("/seller/mine", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const reviews = await getDatabase().collection("reviews").find({ sellerId: user.id, status: "visible" }).sort({ createdAt: -1 }).toArray();
    res.json({ reviews });
  } catch (error) { next(error); }
});

reviewsRouter.post("/product/:productId", verifyToken, verifyBuyer, async (req, res, next) => {
  const parsed = reviewInput.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ message: "A rating from 1–5 and a comment of at least 10 characters are required.", code: "INVALID_REVIEW", details: parsed.error.flatten().fieldErrors }); return; }
  try {
    const user = (req as AuthenticatedRequest).user!;
    const productId = req.params.productId!;
    const product = await getDatabase().collection("products").findOne({ _id: productId, status: "approved" }, { projection: { name: 1, sellerId: 1 } });
    if (!product) { res.status(404).json({ message: "Approved product not found.", code: "PRODUCT_NOT_FOUND" }); return; }
    if (product.sellerId === user.id) { res.status(403).json({ message: "Sellers cannot review their own products.", code: "OWN_PRODUCT_REVIEW" }); return; }
    if (!await hasPaidPurchase(user.id, productId)) { res.status(403).json({ message: "A verified paid purchase is required to review this product.", code: "PURCHASE_REQUIRED" }); return; }
    const review = {
      productId, productName: product.name, sellerId: product.sellerId,
      buyerId: user.id, buyerName: (await getDatabase().collection("user").findOne({ _id: user.id }, { projection: { name: 1 } }))?.name ?? "Buyer",
      ...parsed.data, status: "visible", createdAt: new Date(), updatedAt: new Date(),
    };
    try { await getDatabase().collection("reviews").insertOne(review); }
    catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === 11000) {
        res.status(409).json({ message: "You already reviewed this purchase. Update your existing review instead.", code: "REVIEW_EXISTS" }); return;
      }
      throw error;
    }
    res.status(201).json({ review });
  } catch (error) { next(error); }
});

reviewsRouter.patch("/:id", verifyToken, verifyBuyer, async (req, res, next) => {
  const parsed = reviewInput.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ message: "Check the rating and review text.", code: "INVALID_REVIEW" }); return; }
  try {
    const user = (req as AuthenticatedRequest).user!;
    const result = await getDatabase().collection("reviews").updateOne({ _id: req.params.id, buyerId: user.id }, { $set: { ...parsed.data, updatedAt: new Date() } });
    if (!result.matchedCount) { res.status(404).json({ message: "Your review was not found.", code: "REVIEW_NOT_FOUND" }); return; }
    res.json({ message: "Review updated." });
  } catch (error) { next(error); }
});

reviewsRouter.delete("/:id", verifyToken, verifyBuyer, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const result = await getDatabase().collection("reviews").deleteOne({ _id: req.params.id, buyerId: user.id });
    if (!result.deletedCount) { res.status(404).json({ message: "Your review was not found.", code: "REVIEW_NOT_FOUND" }); return; }
    res.status(204).end();
  } catch (error) { next(error); }
});

reviewsRouter.get("/admin/all", verifyToken, verifyAdmin, async (_req, res, next) => {
  try {
    const reviews = await getDatabase().collection("reviews").find({}).sort({ createdAt: -1 }).toArray();
    res.json({ reviews });
  } catch (error) { next(error); }
});

reviewsRouter.delete("/admin/:id", verifyToken, verifyAdmin, async (req, res, next) => {
  const reason = z.object({ reason: z.string().trim().min(8).max(500) }).strict().safeParse(req.body);
  if (!reason.success) { res.status(400).json({ message: "A moderation reason of at least 8 characters is required.", code: "REASON_REQUIRED" }); return; }
  try {
    const result = await getDatabase().collection("reviews").updateOne({ _id: req.params.id }, { $set: { status: "removed", moderationReason: reason.data.reason, moderatedAt: new Date(), moderatedBy: (req as AuthenticatedRequest).user!.id } });
    if (!result.matchedCount) { res.status(404).json({ message: "Review not found.", code: "REVIEW_NOT_FOUND" }); return; }
    res.json({ message: "Review removed from public display." });
  } catch (error) { next(error); }
});

