import type { Filter, Sort } from "mongodb";
import { getDatabase } from "../../config/database.js";
import type { ProductQuery, ProductRecord } from "./products.types.js";

const COLLECTION = "products";

export async function ensureProductIndexes() {
  const products = getDatabase().collection<ProductRecord>(COLLECTION);
  await products.createIndexes([
    { key: { status: 1, createdAt: -1 }, name: "public_status_newest" },
    { key: { status: 1, category: 1, price: 1 }, name: "public_category_price" },
    { key: { status: 1, totalSales: -1 }, name: "public_best_selling" },
    { key: { sellerId: 1, createdAt: -1 }, name: "seller_products" },
    { key: { name: "text", description: "text", tags: "text" }, name: "product_text_search" },
  ]);
}

export async function listApprovedProducts(query: ProductQuery) {
  const products = getDatabase().collection<ProductRecord>(COLLECTION);
  const filter: Filter<ProductRecord> = { status: "approved" };

  if (query.q) {
    filter.$text = { $search: query.q };
  }
  if (query.category) filter.category = query.category;
  if (query.fileType) filter.fileType = query.fileType;
  if (query.minRating !== undefined) filter.ratingAverage = { $gte: query.minRating };
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    filter.price = {
      ...(query.minPrice !== undefined ? { $gte: query.minPrice } : {}),
      ...(query.maxPrice !== undefined ? { $lte: query.maxPrice } : {}),
    };
  }

  const sort: Sort = query.sort === "price-asc"
    ? { price: 1, _id: 1 }
    : query.sort === "price-desc"
      ? { price: -1, _id: -1 }
      : query.sort === "best-selling"
        ? { totalSales: -1, createdAt: -1 }
        : { createdAt: -1, _id: -1 };

  const total = await products.countDocuments(filter);
  const items = await products.find(filter)
    .sort(sort)
    .skip((query.page - 1) * query.limit)
    .limit(query.limit)
    .toArray();

  return {
    items,
    pagination: {
      total,
      page: query.page,
      totalPages: Math.ceil(total / query.limit),
      pageSize: query.limit,
    },
  };
}

export async function getFeaturedProducts(limit = 6) {
  return getDatabase().collection<ProductRecord>(COLLECTION)
    .find({ status: "approved" })
    .sort({ totalSales: -1, createdAt: -1 })
    .limit(limit)
    .toArray();
}

