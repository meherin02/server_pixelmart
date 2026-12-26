import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type ProductRecord, type UserRecord } from "../../config/collections.js";
import { AuthenticatedRequest, verifyAdmin, verifySeller, verifyToken, verifyAuthenticatedUser } from "../../middleware/auth.js";
import { AppError, asyncHandler, formatZodError } from "../../middleware/errors.js";
import { createProductUpload } from "./product-files.service.js";
import { getCatalogFacets, getPublicProductDetail, listApprovedProducts, normalizeProductForInsert } from "../catalog/catalog.service.js";
import { parseCatalogQuery } from "../catalog/catalog.routes.js";
import { publicProduct } from "../../utils/format.js";

export const productsRouter = Router();

const productFields = {
  name: z.string().trim().min(3).max(120),
  category: z.string().trim().min(2).max(80),
  shortDescription: z.string().trim().min(10).max(180),
  description: z.string().trim().min(30).max(6000),
  thumbnailUrl: z.string().url(),
  previewImages: z.array(z.string().url()).max(8).default([]),
  fileKey: z.string().startsWith("products/"),
  price: z.number().min(0).max(10000),
  discountPrice: z.number().min(0).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
  fileType: z.string().trim().min(1).max(30),
  fileSize: z.number().int().positive().max(100 * 1024 * 1024),
  software: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  assetType: z.string().trim().min(1).max(60).optional(),
};

const productInput = z.object(productFields).strict().refine((data) => data.discountPrice === undefined || data.discountPrice <= data.price, {
  message: "Discount price must not exceed regular price.", path: ["discountPrice"],
});

const productUpdateInput = z.object({
  ...productFields,
  previewImages: productFields.previewImages.optional(),
  tags: productFields.tags.optional(),
  software: productFields.software.optional(),
}).partial().strict().refine((data) => data.discountPrice === undefined || data.price === undefined || data.discountPrice <= data.price, {
  message: "Discount price must not exceed regular price.", path: ["discountPrice"],
});

const uploadSchema = z.object({
  fileName: z.string().min(1).max(200),
  contentType: z.string().min(1),
  size: z.number().int().positive(),
}).strict();

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown, message: string): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new AppError(400, message, "VALIDATION_ERROR", formatZodError(parsed.error));
  return parsed.data;
}

// Public catalog endpoints
productsRouter.get("/", asyncHandler(async (req, res) => {
  res.json(await listApprovedProducts(parseCatalogQuery(req.query)));
}));

productsRouter.get("/facets", asyncHandler(async (_req, res) => {
  res.json(await getCatalogFacets());
}));

productsRouter.get("/featured", asyncHandler(async (req, res) => {
  const limit = Math.min(12, Math.max(1, Number(req.query.limit) || 6));
  const items = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .find({ status: "approved" }).sort({ totalSales: -1, createdAt: -1 }).limit(limit).toArray();
  res.json({ products: items.map(publicProduct) });
}));

// Seller-owned routes (must come before /:id)
productsRouter.post("/uploads", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const data = parseOrThrow(uploadSchema, req.body, "Invalid file details.");
  try {
    res.status(201).json(await createProductUpload(user.id, data));
  } catch (error) {
    if (error instanceof Error && (error.message.includes("not allowed") || error.message.includes("smaller") || error.message.includes("not configured"))) {
      throw new AppError(400, error.message, "FILE_NOT_ALLOWED");
    }
    throw error;
  }
}));

productsRouter.get("/seller/mine", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const products = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .find({ sellerId: user.id }).sort({ createdAt: -1 }).toArray();
  res.json({ products: products.map(publicProduct) });
}));

productsRouter.get("/seller/:id", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const product = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .findOne({ _id: req.params.id, sellerId: user.id });
  if (!product) throw new AppError(404, "Product not found in your catalog.", "PRODUCT_NOT_FOUND");
  res.json({ product: publicProduct(product) });
}));

productsRouter.post("/", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const data = parseOrThrow(productInput, req.body, "Check the product fields and try again.");
  if (!data.fileKey.startsWith(`products/${user.id}/`)) {
    throw new AppError(403, "The product file must be uploaded to your own private storage area.", "FILE_OWNERSHIP_REQUIRED");
  }
  const products = getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS);
  const product = normalizeProductForInsert(data, user.id, user.name);
  await products.insertOne(product);
  res.status(201).json({ product: publicProduct(product), message: "Product sent for admin review." });
}));

productsRouter.patch("/:id", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const data = parseOrThrow(productUpdateInput, req.body, "Check the product fields and try again.");
  const products = getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS);
  const existing = await products.findOne({ _id: req.params.id, sellerId: user.id });
  if (!existing) throw new AppError(404, "Product not found in your catalog.", "PRODUCT_NOT_FOUND");
  if (data.fileKey && !data.fileKey.startsWith(`products/${user.id}/`)) {
    throw new AppError(403, "The product file must belong to your private storage area.", "FILE_OWNERSHIP_REQUIRED");
  }
  const merged = { ...existing, ...data };
  // Meaningful content changes require fresh admin approval.
  const important = ["name", "shortDescription", "description", "thumbnailUrl", "previewImages", "category", "price", "discountPrice", "fileKey", "fileType", "tags"].some(
    (key) => JSON.stringify((data as Record<string, unknown>)[key]) !== undefined && JSON.stringify((data as Record<string, unknown>)[key]) !== JSON.stringify((existing as unknown as Record<string, unknown>)[key]),
  );
  const now = new Date();
  const update: Record<string, unknown> = {
    ...data,
    effectivePrice: merged.discountPrice ?? merged.price,
    updatedAt: now,
    lastUpdatedAt: important ? now : existing.lastUpdatedAt,
    version: existing.version + 1,
  };
  if (important) {
    update.status = "pending";
    update.rejectionReason = null;
  }
  await products.updateOne({ _id: existing._id }, { $set: update });
  const updated = await products.findOne({ _id: existing._id });
  res.json({ product: publicProduct(updated!), message: important ? "Product updated and sent for re-approval." : "Product updated." });
}));

productsRouter.patch("/:id/archive", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const result = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS).updateOne(
    { _id: req.params.id, sellerId: user.id, status: { $ne: "archived" } },
    { $set: { status: "archived", archivedAt: new Date(), updatedAt: new Date() } },
  );
  if (!result.matchedCount) throw new AppError(404, "Product not found or already archived.", "PRODUCT_NOT_FOUND");
  res.json({ message: "Product archived." });
}));

productsRouter.delete("/:id", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const products = getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS);
  const product = await products.findOne({ _id: req.params.id, sellerId: user.id });
  if (!product) throw new AppError(404, "Product not found in your catalog.", "PRODUCT_NOT_FOUND");
  const paidSales = await getDatabase().collection(COLLECTIONS.ORDERS).countDocuments({
    paymentStatus: "paid", "items.productId": product._id,
  }, { limit: 1 });
  if (paidSales > 0) throw new AppError(409, "Products with paid orders must be archived instead of deleted to preserve purchase records.", "ARCHIVE_REQUIRED");
  await products.deleteOne({ _id: product._id });
  res.status(204).end();
}));

// Admin moderation routes
productsRouter.get("/admin/all", verifyToken, verifyAdmin, asyncHandler(async (_req, res) => {
  const products = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS).find({}).sort({ createdAt: -1 }).toArray();
  res.json({ products: products.map(publicProduct) });
}));

productsRouter.patch("/admin/:id/review", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const decision = parseOrThrow(z.object({
    status: z.enum(["approved", "rejected"]),
    reason: z.string().trim().max(500).optional(),
  }).strict().refine((value) => value.status !== "rejected" || Boolean(value.reason?.trim()), {
    message: "A reason is required to reject a product.", path: ["reason"],
  }), req.body, "A reason is required to reject a product.");
  const result = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS).updateOne(
    { _id: req.params.id, status: "pending" },
    { $set: {
      status: decision.status,
      rejectionReason: decision.status === "rejected" ? decision.reason : null,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    } },
  );
  if (!result.matchedCount) throw new AppError(404, "Pending product not found.", "PRODUCT_NOT_FOUND");
  res.json({ status: decision.status });
}));

productsRouter.patch("/admin/:id/status", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const data = parseOrThrow(z.object({ status: z.enum(["approved", "rejected", "archived", "pending"]), reason: z.string().trim().max(500).optional() }).strict(), req.body, "Invalid status update.");
  if ((data.status === "rejected" || data.status === "archived") && !data.reason?.trim()) {
    throw new AppError(400, "Provide a reason for rejecting or archiving a product.", "REASON_REQUIRED");
  }
  const result = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS).updateOne(
    { _id: req.params.id },
    { $set: {
      status: data.status,
      ...(data.status === "rejected" ? { rejectionReason: data.reason } : {}),
      ...(data.status === "archived" ? { archivedAt: new Date(), archiveReason: data.reason } : {}),
      reviewedAt: new Date(),
      updatedAt: new Date(),
    } },
  );
  if (!result.matchedCount) throw new AppError(404, "Product not found.", "PRODUCT_NOT_FOUND");
  res.json({ status: data.status });
}));

productsRouter.delete("/admin/:id", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const products = getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS);
  const product = await products.findOne({ _id: req.params.id });
  if (!product) throw new AppError(404, "Product not found.", "PRODUCT_NOT_FOUND");
  const paidSales = await getDatabase().collection(COLLECTIONS.ORDERS).countDocuments({
    paymentStatus: "paid", "items.productId": product._id,
  }, { limit: 1 });
  if (paidSales > 0) throw new AppError(409, "This product has paid orders. Archive it instead of deleting it.", "ARCHIVE_REQUIRED");
  await products.deleteOne({ _id: product._id });
  res.status(204).end();
}));

// Public detail (last so static and role-scoped paths resolve first)
productsRouter.get("/:id", asyncHandler(async (req, res) => {
  const detail = await getPublicProductDetail(req.params.id);
  if (!detail) throw new AppError(404, "Approved product not found.", "PRODUCT_NOT_FOUND");
  res.json(detail);
}));
