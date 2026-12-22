import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { AuthenticatedRequest, verifyAdmin, verifyBuyer, verifyToken } from "../../middleware/auth.js";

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

sellerApplicationsRouter.post("/", verifyToken, verifyBuyer, async (req, res, next) => {
  const parsed = applicationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Check the application fields and try again.", code: "INVALID_APPLICATION", details: parsed.error.flatten().fieldErrors });
    return;
  }
  try {
    const user = (req as AuthenticatedRequest).user!;
    const users = getDatabase().collection("user");
    const current = await users.findOne({ _id: user.id }, { projection: { sellerApplication: 1 } });
    if (current?.sellerApplication?.status === "pending") {
      res.status(409).json({ message: "You already have an application awaiting review.", code: "APPLICATION_PENDING" });
      return;
    }
    const application = { ...parsed.data, status: "pending", submittedAt: new Date(), reviewedAt: null, reviewReason: null };
    await users.updateOne({ _id: user.id, role: "buyer", accountStatus: { $ne: "blocked" } }, { $set: { sellerApplication: application } });
    res.status(201).json({ application });
  } catch (error) { next(error); }
});

sellerApplicationsRouter.get("/mine", verifyToken, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const record = await getDatabase().collection("user").findOne({ _id: user.id }, { projection: { sellerApplication: 1 } });
    res.json({ application: record?.sellerApplication ?? null });
  } catch (error) { next(error); }
});

sellerApplicationsRouter.get("/", verifyToken, verifyAdmin, async (_req, res, next) => {
  try {
    const applications = await getDatabase().collection("user").find(
      { "sellerApplication.status": { $in: ["pending", "approved", "rejected"] } },
      { projection: { name: 1, email: 1, image: 1, role: 1, sellerApplication: 1 } },
    ).sort({ "sellerApplication.submittedAt": -1 }).toArray();
    res.json({ applications });
  } catch (error) { next(error); }
});

sellerApplicationsRouter.patch("/:userId", verifyToken, verifyAdmin, async (req, res, next) => {
  const parsed = decisionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "A rejection reason is required and must be under 500 characters.", code: "INVALID_DECISION", details: parsed.error.flatten().fieldErrors });
    return;
  }
  try {
    const { userId } = req.params;
    if (!userId || userId === (req as AuthenticatedRequest).user?.id) {
      res.status(400).json({ message: "The target account is invalid.", code: "INVALID_TARGET" });
      return;
    }
    const { decision, reason } = parsed.data;
    const update = await getDatabase().collection("user").updateOne(
      { _id: userId, role: "buyer", "sellerApplication.status": "pending", accountStatus: { $ne: "blocked" } },
      { $set: {
        ...(decision === "approved" ? { role: "seller" } : {}),
        "sellerApplication.status": decision,
        "sellerApplication.reviewedAt": new Date(),
        "sellerApplication.reviewReason": decision === "rejected" ? reason?.trim() : null,
      } },
    );
    if (!update.matchedCount) {
      res.status(404).json({ message: "No pending application was found for that buyer.", code: "APPLICATION_NOT_FOUND" });
      return;
    }
    res.json({ message: `Seller application ${decision}.`, status: decision });
  } catch (error) { next(error); }
});

