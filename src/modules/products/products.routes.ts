import { Router } from "express";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { AuthenticatedRequest, verifyAdmin, verifySeller, verifyToken } from "../../middleware/auth.js";
import { getDatabase } from "../../config/database.js";
import { createProductUpload } from "./product-files.service.js";
import { listApprovedProducts } from "./products.service.js";

export const productsRouter = Router();

const querySchema = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  fileType: z.string().trim().max(30).optional(),
  sort: z.enum(["newest", "price-asc", "price-desc", "best-selling"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(48).default(12),
}).refine((value) => value.minPrice === undefined || value.maxPrice === undefined || value.minPrice <= value.maxPrice, {
  message: "Minimum price must not exceed maximum price.",
  path: ["minPrice"],
});

productsRouter.get("/", async (req, res, next) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ message: "Invalid catalog query.", code: "INVALID_QUERY", details: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const result = await listApprovedProducts(parsed.data);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

const productSchema = z.object({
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
}).strict().refine((data) => data.discountPrice === undefined || data.discountPrice <= data.price, {
  message: "Discount price must not exceed regular price.", path: ["discountPrice"],
});

const uploadSchema = z.object({ fileName: z.string().min(1).max(200), contentType: z.string().min(1), size: z.number().int().positive() }).strict();

productsRouter.post("/uploads", verifyToken, verifySeller, async (req, res, next) => {
  const parsed = uploadSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ message: "Invalid file details.", code: "INVALID_FILE", details: parsed.error.flatten().fieldErrors }); return; }
  try {
    const user = (req as AuthenticatedRequest).user!;
    const result = await createProductUpload(user.id, parsed.data);
    res.status(201).json(result);
  } catch (error) {
    if (error instanceof Error && (error.message.includes("not allowed") || error.message.includes("smaller"))) {
      res.status(400).json({ message: error.message, code: "FILE_NOT_ALLOWED" }); return;
    }
    next(error);
  }
});

productsRouter.post("/", verifyToken, verifySeller, async (req, res, next) => {
  const parsed = productSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ message: "Check the product fields and try again.", code: "INVALID_PRODUCT", details: parsed.error.flatten().fieldErrors }); return; }
  try {
    const user = (req as AuthenticatedRequest).user!;
    const data = parsed.data;
    if (!data.fileKey.startsWith(`products/${user.id}/`)) {
      res.status(403).json({ message: "The product file must be uploaded to your own private storage area.", code: "FILE_OWNERSHIP_REQUIRED" });
      return;
    }
    const product = {
      _id: new ObjectId().toHexString(), ...data,
      sellerId: user.id, sellerName: (await getDatabase().collection("user").findOne({ _id: user.id }, { projection: { name: 1 } }))?.name ?? "Creator",
      totalSales: 0, ratingAverage: 0, status: "pending", rejectionReason: null,
      createdAt: new Date(), updatedAt: new Date(),
    };
    await getDatabase().collection("products").insertOne(product);
    res.status(201).json({ product: { ...product, fileKey: undefined }, message: "Product sent for admin review." });
  } catch (error) { next(error); }
});

productsRouter.get("/seller/mine", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const products = await getDatabase().collection("products").find({ sellerId: user.id }).sort({ createdAt: -1 }).toArray();
    res.json({ products: products.map(({ fileKey: _fileKey, ...product }) => product) });
  } catch (error) { next(error); }
});

productsRouter.get("/:id", async (req, res, next) => {
  try {
    const product = await getDatabase().collection("products").findOne({ _id: req.params.id, status: "approved" });
    if (!product) { res.status(404).json({ message: "Approved product not found.", code: "PRODUCT_NOT_FOUND" }); return; }
    const { fileKey: _fileKey, ...publicProduct } = product;
    res.json({ product: publicProduct });
  } catch (error) { next(error); }
});

productsRouter.get("/admin/all", verifyToken, verifyAdmin, async (_req, res, next) => {
  try {
    const products = await getDatabase().collection("products").find({}).sort({ createdAt: -1 }).toArray();
    res.json({ products: products.map(({ fileKey: _fileKey, ...product }) => product) });
  } catch (error) { next(error); }
});

productsRouter.patch("/admin/:id/review", verifyToken, verifyAdmin, async (req, res, next) => {
  const decision = z.object({ status: z.enum(["approved", "rejected"]), reason: z.string().trim().max(500).optional() }).strict().refine((value) => value.status !== "rejected" || Boolean(value.reason), { path: ["reason"], message: "Rejection reason required." }).safeParse(req.body);
  if (!decision.success) { res.status(400).json({ message: "A reason is required to reject a product.", code: "INVALID_DECISION" }); return; }
  try {
    const result = await getDatabase().collection("products").updateOne(
      { _id: req.params.id, status: "pending" },
      { $set: { status: decision.data.status, rejectionReason: decision.data.status === "rejected" ? decision.data.reason : null, reviewedAt: new Date() } },
    );
    if (!result.matchedCount) { res.status(404).json({ message: "Pending product not found.", code: "PRODUCT_NOT_FOUND" }); return; }
    res.json({ status: decision.data.status });
  } catch (error) { next(error); }
});

