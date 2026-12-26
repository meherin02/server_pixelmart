import { randomUUID } from "node:crypto";
import type { Filter, Sort } from "mongodb";
import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type ProductRecord, type UserRecord } from "../../config/collections.js";
import { escapeRegex, publicProduct, slugify, userDocFilter, userLookup } from "../../utils/format.js";

export interface CatalogQuery {
  q?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  fileType?: string;
  sort?: "newest" | "price-asc" | "price-desc" | "best-selling" | "rating";
  page?: number;
  limit?: number;
}

export function buildCatalogFilter(query: CatalogQuery): Filter<ProductRecord> {
  const filter: Filter<ProductRecord> = { status: "approved" };
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q), "i");
    filter.$or = [
      { name: rx },
      { description: rx },
      { shortDescription: rx },
      { tags: rx },
      { sellerName: rx },
      { category: rx },
      { fileType: rx },
      { assetType: rx },
      { software: rx },
    ];
  }
  if (query.category) filter.category = query.category;
  if (query.fileType) filter.fileType = query.fileType;
  if (query.minRating !== undefined) filter.ratingAverage = { $gte: query.minRating };
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    filter.effectivePrice = {
      ...(query.minPrice !== undefined ? { $gte: query.minPrice } : {}),
      ...(query.maxPrice !== undefined ? { $lte: query.maxPrice } : {}),
    };
  }
  return filter;
}

export function catalogSort(sort: CatalogQuery["sort"]): Sort {
  switch (sort) {
    case "price-asc": return { effectivePrice: 1, _id: 1 };
    case "price-desc": return { effectivePrice: -1, _id: -1 };
    case "best-selling": return { totalSales: -1, ratingAverage: -1, createdAt: -1 };
    case "rating": return { ratingAverage: -1, reviewCount: -1, createdAt: -1 };
    default: return { createdAt: -1, _id: -1 };
  }
}

export async function listApprovedProducts(query: CatalogQuery) {
  const collection = getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS);
  const filter = buildCatalogFilter(query);
  const page = query.page ?? 1;
  const limit = query.limit ?? 12;
  const [total, items] = await Promise.all([
    collection.countDocuments(filter),
    collection.find(filter).sort(catalogSort(query.sort)).skip((page - 1) * limit).limit(limit).toArray(),
  ]);
  return {
    items: items.map(publicProduct),
    pagination: { total, page, totalPages: Math.max(1, Math.ceil(total / limit)), pageSize: limit },
  };
}

export async function getCatalogFacets() {
  const db = getDatabase();
  const [categories, fileTypes, priceStats] = await Promise.all([
    db.collection(COLLECTIONS.CATEGORIES).find({ status: "active" }).sort({ sortOrder: 1 }).toArray(),
    db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).distinct("fileType", { status: "approved" }),
    db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).aggregate([
      { $match: { status: "approved" } },
      { $group: { _id: null, min: { $min: { $ifNull: ["$discountPrice", "$price"] } }, max: { $max: "$price" } } },
    ]).toArray(),
  ]);
  return {
    categories: categories.map(({ _id, name, slug, description, icon }) => ({ _id, name, slug, description, icon })),
    fileTypes: fileTypes.filter((t): t is string => typeof t === "string").sort(),
    priceRange: { min: priceStats[0]?.min ?? 0, max: priceStats[0]?.max ?? 0 },
  };
}

export async function getHomeData() {
  const db = getDatabase();
  const products = db.collection<ProductRecord>(COLLECTIONS.PRODUCTS);
  const [featured, trending, recent, creators, reviews, categories, productCount, creatorCount] = await Promise.all([
    products.find({ status: "approved" }).sort({ totalSales: -1, createdAt: -1 }).limit(6).toArray(),
    products.find({ status: "approved" }).sort({ totalSales: -1, ratingAverage: -1 }).limit(6).toArray(),
    products.find({ status: "approved" }).sort({ createdAt: -1 }).limit(4).toArray(),
    db.collection(COLLECTIONS.PRODUCTS).aggregate([
      { $match: { status: "approved" } },
      { $group: { _id: "$sellerId", sellerName: { $first: "$sellerName" }, productCount: { $sum: 1 }, totalSales: { $sum: "$totalSales" } } },
      { $sort: { productCount: -1, totalSales: -1 } },
      { $limit: 6 },
      { $lookup: { ...userLookup("_id"), as: "profile" } },
      { $project: { sellerName: 1, productCount: 1, totalSales: 1, image: { $first: "$profile.image" }, bio: { $first: "$profile.bio" } } },
    ]).toArray(),
    db.collection(COLLECTIONS.REVIEWS).aggregate([
      { $match: { status: "visible" } },
      { $sort: { createdAt: -1 } },
      { $limit: 6 },
      { $lookup: { from: COLLECTIONS.PRODUCTS, localField: "productId", foreignField: "_id", as: "product" } },
      { $project: { buyerName: 1, rating: 1, comment: 1, createdAt: 1, productName: { $first: "$product.name" }, productId: { $first: "$product._id" } } },
    ]).toArray(),
    db.collection(COLLECTIONS.CATEGORIES).find({ status: "active" }).sort({ sortOrder: 1 }).limit(8).toArray(),
    products.countDocuments({ status: "approved" }),
    db.collection<UserRecord>(COLLECTIONS.USERS).countDocuments({ role: "seller", accountStatus: "active" }),
  ]);
  return {
    featured: featured.map(publicProduct),
    trending: trending.map(publicProduct),
    recentlyAdded: recent.map(publicProduct),
    creators,
    reviews,
    categories,
    stats: { products: productCount, creators: creatorCount },
  };
}

export async function getPublicProductDetail(id: string) {
  const db = getDatabase();
  const product = await db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).findOne({ _id: id, status: "approved" });
  if (!product) return null;
  const [reviews, related, seller] = await Promise.all([
    db.collection(COLLECTIONS.REVIEWS).find({ productId: id, status: "visible" }).sort({ createdAt: -1 }).limit(50).toArray(),
    db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).find({ status: "approved", category: product.category, _id: { $ne: id } }).limit(4).toArray(),
    db.collection<UserRecord>(COLLECTIONS.USERS).findOne(userDocFilter<UserRecord>(product.sellerId), { projection: { name: 1, image: 1, bio: 1, phone: 1 } }),
  ]);
  return {
    product: publicProduct(product),
    reviews,
    related: related.map(publicProduct),
    seller: seller ? { _id: seller._id, name: seller.name, image: seller.image, bio: seller.bio } : null,
  };
}

export function normalizeProductForInsert(input: {
  name: string;
  category: string;
  shortDescription: string;
  description: string;
  thumbnailUrl: string;
  previewImages?: string[];
  fileKey: string;
  price: number;
  discountPrice?: number;
  tags?: string[];
  fileType: string;
  fileSize: number;
  software?: string[];
  assetType?: string;
}, sellerId: string, sellerName: string) {
  const now = new Date();
  return {
    _id: randomUUID(),
    name: input.name,
    slug: slugify(input.name),
    shortDescription: input.shortDescription,
    description: input.description,
    category: input.category,
    assetType: input.assetType ?? input.category,
    software: input.software ?? [],
    thumbnailUrl: input.thumbnailUrl,
    previewImages: input.previewImages ?? [],
    sellerId,
    sellerName,
    price: input.price,
    ...(input.discountPrice !== undefined ? { discountPrice: input.discountPrice } : {}),
    effectivePrice: input.discountPrice ?? input.price,
    ratingAverage: 0,
    reviewCount: 0,
    totalSales: 0,
    fileType: input.fileType,
    fileSize: input.fileSize,
    tags: input.tags ?? [],
    fileKey: input.fileKey,
    status: "pending" as const,
    rejectionReason: null,
    version: 1,
    lastUpdatedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}
