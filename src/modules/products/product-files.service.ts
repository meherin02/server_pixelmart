import { randomUUID } from "node:crypto";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../../config/env.js";

const allowedTypes = new Set(["application/zip", "application/pdf", "application/octet-stream", "image/png", "image/jpeg", "image/webp"]);
const maxBytes = 100 * 1024 * 1024;

function bucketName() {
  if (!env.S3_BUCKET) throw new Error("Private product storage is not configured. Set the S3_BUCKET environment variable.");
  return env.S3_BUCKET;
}

function storageClient() {
  if (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
    throw new Error("Private product storage is not configured. Set the S3 environment variables.");
  }
  return new S3Client({ region: env.S3_REGION, credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } });
}

export async function createProductUpload(sellerId: string, input: { fileName: string; contentType: string; size: number }) {
  if (!allowedTypes.has(input.contentType)) throw new Error("This file type is not allowed.");
  if (!Number.isFinite(input.size) || input.size < 1 || input.size > maxBytes) throw new Error("Product files must be smaller than 100 MB.");
  const bucket = bucketName();
  const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "product-file";
  const key = `products/${sellerId}/${randomUUID()}-${safeName}`;
  const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: input.contentType, ContentLength: input.size });
  return { key, uploadUrl: await getSignedUrl(storageClient(), command, { expiresIn: 300 }), expiresIn: 300 };
}

export async function createPrivateDownloadUrl(key: string) {
  if (!key.startsWith("products/")) throw new Error("Invalid private file key.");
  const command = new GetObjectCommand({ Bucket: bucketName(), Key: key });
  return getSignedUrl(storageClient(), command, { expiresIn: 90 });
}

