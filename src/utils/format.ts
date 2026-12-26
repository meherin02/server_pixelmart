import type { ProductRecord } from "../config/collections.js";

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
