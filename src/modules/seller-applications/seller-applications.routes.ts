import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type UserRecord } from "../../config/collections.js";
import { verifyAdmin, verifyToken, verifyAuthenticatedUser } from "../../middleware/auth.js";
import { AppError, asyncHandler, formatZodError } from "../../middleware/errors.js";
import { userDocFilter } from "../../utils/format.js";

export const sellerApplicationsRouter = Router();

const applicationSchema = z.object({
  storeName: z.string().trim().min(2).max(80),
  storeDescription: z.string().trim().min(30).max(1200),
  portfolioUrl: z.string().url().optional().or(z.literal("")),
}).strict();

const decisionSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().trim().max(500).optional(),
}).strict().refine((value) => value.decision !== "rejected" || Boolean(value.reason?.trim()), {
  message: "A reason is required when rejecting an application.",
  path: ["reason"],
});

sellerApplicationsRouter.post("/", verifyToken, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const parsed = applicationSchema.safeParse(req.body);
  if (!parsed.success) throw new AppError(400, "Check the application fields and try again.", "INVALID_APPLICATION", formatZodError(parsed.error));
  if (user.role !== "buyer") throw new AppError(403, "Only buyer accounts can submit a seller application.", "FORBIDDEN");

  const collection = getDatabase().collection(COLLECTIONS.SELLER_APPLICATIONS);
  const existing = await collection.findOne({ userId: user.id });
  if (existing?.status === "pending") throw new AppError(409, "You already have an application awaiting review.", "APPLICATION_PENDING");

  const application = {
    _id: randomUUID(),
    userId: user.id,
    storeName: parsed.data.storeName,
    storeDescription: parsed.data.storeDescription,
    portfolioUrl: parsed.data.portfolioUrl || undefined,
    status: "pending" as const,
    submittedAt: new Date(),
    reviewedAt: null,
    reviewReason: null,
  };
  try {
    // Atomic check-and-replace prevents concurrent duplicate submissions.
    const result = await collection.replaceOne(
      { userId: user.id, status: { $ne: "pending" } },
      application,
      { upsert: true },
    );
    if (!result.upsertedCount && !result.modifiedCount) {
      throw new AppError(409, "You already have an application awaiting review.", "APPLICATION_PENDING");
    }
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      throw new AppError(409, "You already have an application awaiting review.", "APPLICATION_PENDING");
    }
    throw error;
  }
  res.status(201).json({ application });
}));

sellerApplicationsRouter.get("/mine", verifyToken, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const record = await getDatabase().collection(COLLECTIONS.SELLER_APPLICATIONS).findOne({ userId: user.id });
  res.json({ application: record ?? null });
}));

sellerApplicationsRouter.get("/", verifyToken, verifyAdmin, asyncHandler(async (_req, res) => {
  const db = getDatabase();
  const applications = await db.collection(COLLECTIONS.SELLER_APPLICATIONS).find({}).sort({ submittedAt: -1 }).toArray();
  const users = await db.collection<UserRecord>(COLLECTIONS.USERS)
    .find({ $or: applications.map((a) => userDocFilter<UserRecord>(a.userId)) })
    .project({ name: 1, email: 1, image: 1, role: 1, accountStatus: 1 })
    .toArray();
  const byId = new Map(users.map((u) => [u._id, u]));
  res.json({
    applications: applications.map((application) => ({
      ...application,
      user: byId.get(application.userId) ?? null,
    })),
  });
}));

sellerApplicationsRouter.patch("/:userId", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const parsed = decisionSchema.safeParse(req.body);
  if (!parsed.success) throw new AppError(400, "A rejection reason is required and must be under 500 characters.", "INVALID_DECISION", formatZodError(parsed.error));
  const { userId } = req.params;
  if (!userId || userId === verifyAuthenticatedUser(req).id) {
    throw new AppError(400, "The target account is invalid.", "INVALID_TARGET");
  }
  const db = getDatabase();
  const { decision, reason } = parsed.data;
  // Atomically claim the pending application so two admins cannot decide twice.
  const claimed = await db.collection(COLLECTIONS.SELLER_APPLICATIONS).findOneAndUpdate(
    { userId, status: "pending" },
    { $set: {
      status: decision,
      reviewedAt: new Date(),
      reviewReason: decision === "rejected" ? reason?.trim() : null,
      reviewedBy: verifyAuthenticatedUser(req).id,
    } },
    { returnDocument: "after" },
  );
  if (!claimed) throw new AppError(404, "No pending application was found for that buyer.", "APPLICATION_NOT_FOUND");
  if (decision === "approved") {
    await db.collection<UserRecord>(COLLECTIONS.USERS).updateOne(
      { ...userDocFilter<UserRecord>(userId), role: "buyer", accountStatus: { $ne: "blocked" } },
      { $set: { role: "seller", updatedAt: new Date() } },
    );
  }
  res.json({ message: `Seller application ${decision}.`, status: decision });
}));
