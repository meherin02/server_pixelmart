import { ObjectId, type Document, type Filter } from "mongodb";
import type { ProductRecord } from "../config/collections.js";

/**
 * Better Auth's MongoDB adapter stores `user._id` as ObjectId while exposing
 * a hex string to the app. Dev-seeded accounts use plain string IDs.
 * Accept both representations without trusting client-provided identity.
 */
export function userDocFilter<T extends Document = Document>(id: string): Filter<T> {
  if (ObjectId.isValid(id) && new ObjectId(id).toHexString() === id.toLowerCase()) {
    return { $or: [{ _id: new ObjectId(id) }, { _id: id }] } as Filter<T>;
  }
  return { _id: id } as Filter<T>;
}

export function userLookup(localField: string) {
  return {
    from: "user",
    let: { targetId: `$${localField}` },
    pipeline: [
      { $match: { $expr: { $or: [
        { $eq: [{ $toString: "$_id" }, "$$targetId"] },
        { $eq: ["$_id", "$$targetId"] },
      ] } } },
    ],
  };
}

export function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function publicProduct<T extends Partial<ProductRecord>>(product: T) {
  const { fileKey: _fileKey, ...rest } = product;
  return rest;
}

export function slugify(value: string) {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 90);
}

export function parsePositivePage(value: unknown, fallback = 1, max = 1000) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export function parsePageSize(value: unknown, fallback = 12, max = 48) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export function paginationMeta(total: number, page: number, pageSize: number) {
  return { total, page, totalPages: Math.max(1, Math.ceil(total / pageSize)), pageSize };
}
