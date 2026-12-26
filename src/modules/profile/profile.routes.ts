import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type ProductRecord, type UserRecord } from "../../config/collections.js";
import { verifyToken, verifyAuthenticatedUser } from "../../middleware/auth.js";
import { AppError, asyncHandler, formatZodError } from "../../middleware/errors.js";
import { publicProduct, userDocFilter } from "../../utils/format.js";

export const profileRouter = Router();

const profilePatch = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  image: z.union([z.string().url(), z.literal(""), z.null()]).optional(),
  phone: z.string().trim().max(30).optional(),
  bio: z.string().trim().max(600).optional(),
}).strict();

profileRouter.get("/me", verifyToken, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const record = await getDatabase().collection<UserRecord>(COLLECTIONS.USERS).findOne(
    userDocFilter<UserRecord>(user.id),
    { projection: { name: 1, email: 1, image: 1, role: 1, accountStatus: 1, phone: 1, bio: 1, wishlist: 1, createdAt: 1 } },
  );
  if (!record) throw new AppError(404, "Account not found.", "ACCOUNT_NOT_FOUND");
  res.json({
    user: {
      id: record._id,
      name: record.name,
      email: record.email,
      image: record.image,
      role: record.role,
      accountStatus: record.accountStatus,
      phone: record.phone ?? "",
      bio: record.bio ?? "",
      wishlist: record.wishlist ?? [],
      createdAt: record.createdAt,
    },
  });
}));

profileRouter.patch("/me", verifyToken, asyncHandler(async (req, res) => {
  const parsed = profilePatch.safeParse(req.body);
  if (!parsed.success) throw new AppError(400, "Check your profile details.", "INVALID_PROFILE", formatZodError(parsed.error));
  const user = verifyAuthenticatedUser(req);
  await getDatabase().collection<UserRecord>(COLLECTIONS.USERS).updateOne(
    userDocFilter<UserRecord>(user.id),
    { $set: { ...parsed.data, updatedAt: new Date() } },
  );
  res.json({ message: "Profile updated." });
}));

// Optional 1: Wishlist embedded in user document (no extra collection).
profileRouter.get("/wishlist", verifyToken, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const record = await getDatabase().collection<UserRecord>(COLLECTIONS.USERS)
    .findOne(userDocFilter<UserRecord>(user.id), { projection: { wishlist: 1 } });
  const ids = record?.wishlist ?? [];
  const products = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .find({ _id: { $in: ids }, status: "approved" }).toArray();
  res.json({ products: products.map(publicProduct) });
}));

profileRouter.post("/wishlist/:productId", verifyToken, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const product = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .findOne({ _id: req.params.productId, status: "approved" }, { projection: { _id: 1 } });
  if (!product) throw new AppError(404, "Approved product not found.", "PRODUCT_NOT_FOUND");
  await getDatabase().collection<UserRecord>(COLLECTIONS.USERS).updateOne(
    userDocFilter<UserRecord>(user.id),
    { $addToSet: { wishlist: product._id }, $set: { updatedAt: new Date() } },
  );
  res.json({ message: "Saved to your wishlist." });
}));

profileRouter.delete("/wishlist/:productId", verifyToken, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  await getDatabase().collection<UserRecord>(COLLECTIONS.USERS).updateOne(
    userDocFilter<UserRecord>(user.id),
    { $pull: { wishlist: req.params.productId }, $set: { updatedAt: new Date() } },
  );
  res.status(204).end();
}));

// Seller public profile + listings
profileRouter.get("/seller/:sellerId", asyncHandler(async (req, res) => {
  const db = getDatabase();
  const seller = await db.collection<UserRecord>(COLLECTIONS.USERS).findOne(
    { ...userDocFilter<UserRecord>(req.params.sellerId), role: "seller", accountStatus: "active" },
    { projection: { _id: 1, name: 1, image: 1, bio: 1, createdAt: 1 } },
  );
  if (!seller) throw new AppError(404, "Seller profile not found.", "SELLER_NOT_FOUND");
  const application = await db.collection(COLLECTIONS.SELLER_APPLICATIONS)
    .findOne({ userId: seller._id }, { projection: { storeName: 1, storeDescription: 1, verification: 1 } });
  const products = await db.collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .find({ sellerId: seller._id, status: "approved" }).sort({ totalSales: -1 }).toArray();
  res.json({ seller, store: application, products: products.map(publicProduct) });
}));
