import { Router } from "express";
import { z } from "zod";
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

