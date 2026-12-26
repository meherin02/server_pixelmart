import { Router } from "express";
import { z } from "zod";
import { asyncHandler, formatZodError } from "../../middleware/errors.js";
import { getCatalogFacets, getHomeData, getPublicProductDetail, listApprovedProducts } from "./catalog.service.js";

export const catalogRouter = Router();

export const catalogQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  fileType: z.string().trim().max(30).optional(),
  sort: z.enum(["newest", "price-asc", "price-desc", "best-selling", "rating"]).default("newest"),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(48).default(12),
}).refine((value) => value.minPrice === undefined || value.maxPrice === undefined || value.minPrice <= value.maxPrice, {
  message: "Minimum price must not exceed maximum price.",
  path: ["minPrice"],
});

export function parseCatalogQuery(raw: unknown) {
  const parsed = catalogQuerySchema.safeParse(raw);
  if (!parsed.success) {
    const error = new Error("Invalid catalog query.") as Error & { status?: number; details?: unknown };
    error.status = 400;
    error.details = formatZodError(parsed.error);
    throw error;
  }
  return parsed.data;
}

catalogRouter.get("/catalog/facets", asyncHandler(async (_req, res) => {
  res.json(await getCatalogFacets());
}));

catalogRouter.get("/catalog/home", asyncHandler(async (_req, res) => {
  res.json(await getHomeData());
}));

catalogRouter.get("/catalog/products", asyncHandler(async (req, res) => {
  res.json(await listApprovedProducts(parseCatalogQuery(req.query)));
}));

catalogRouter.get("/catalog/products/:id", asyncHandler(async (req, res) => {
  const detail = await getPublicProductDetail(String(req.params.id));
  if (!detail) { res.status(404).json({ message: "Approved product not found.", code: "PRODUCT_NOT_FOUND" }); return; }
  res.json(detail);
}));
