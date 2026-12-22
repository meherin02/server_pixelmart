import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { AuthenticatedRequest, verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../../middleware/auth.js";
import { createPrivateDownloadUrl } from "../products/product-files.service.js";

export const dashboardRouter = Router();

dashboardRouter.get("/buyer/overview", verifyToken, verifyBuyer, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const [orderStats, reviewCount] = await Promise.all([
      getDatabase().collection("orders").aggregate([
        { $match: { buyerId: user.id, paymentStatus: "paid" } },
        { $group: { _id: null, purchases: { $sum: 1 }, spent: { $sum: "$totalAmount" }, products: { $sum: { $size: "$items" } } } },
      ]).toArray(),
      getDatabase().collection("reviews").countDocuments({ buyerId: user.id }),
    ]);
    res.json({ purchases: orderStats[0]?.purchases ?? 0, totalSpentCents: orderStats[0]?.spent ?? 0, downloadableProducts: orderStats[0]?.products ?? 0, reviews: reviewCount });
  } catch (error) { next(error); }
});

dashboardRouter.get("/buyer/purchases", verifyToken, verifyBuyer, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const orders = getDatabase().collection("orders");
    const filter = { buyerId: user.id };
    const [total, rows] = await Promise.all([
      orders.countDocuments(filter),
      orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
    ]);
    const safeRows = rows.map(({ items, ...order }) => ({ ...order, items: items.map(({ fileKey: _fileKey, ...item }: { fileKey?: string; [key: string]: unknown }) => item) }));
    res.json({ orders: safeRows, pagination: { total, page, totalPages: Math.ceil(total / pageSize), pageSize } });
  } catch (error) { next(error); }
});

dashboardRouter.get("/buyer/orders/:orderId/products/:productId/download", verifyToken, verifyBuyer, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const order = await getDatabase().collection("orders").findOne({ _id: req.params.orderId, buyerId: user.id, paymentStatus: "paid" }, { projection: { items: 1 } });
    const item = order?.items?.find((entry: { productId: string }) => entry.productId === req.params.productId);
    if (!item?.fileKey) { res.status(404).json({ message: "Paid download entitlement not found.", code: "DOWNLOAD_NOT_FOUND" }); return; }
    res.json({ downloadUrl: await createPrivateDownloadUrl(item.fileKey), expiresIn: 90 });
  } catch (error) { next(error); }
});

dashboardRouter.get("/seller/overview", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const [statusCounts, earningRows, bestSelling] = await Promise.all([
      getDatabase().collection("products").aggregate([
        { $match: { sellerId: user.id } }, { $group: { _id: "$status", count: { $sum: 1 } } },
      ]).toArray(),
      getDatabase().collection("orders").aggregate([
        { $match: { paymentStatus: "paid" } }, { $unwind: "$items" }, { $match: { "items.sellerId": user.id } },
        { $group: { _id: null, gross: { $sum: "$items.unitAmount" }, sales: { $sum: "$items.quantity" }, monthly: { $push: { month: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, amount: "$items.unitAmount" } } } },
      ]).toArray(),
      getDatabase().collection("products").find({ sellerId: user.id, status: "approved" }).sort({ totalSales: -1 }).limit(5).project({ fileKey: 0 }).toArray(),
    ]);
    const counts = Object.fromEntries(statusCounts.map((row) => [row._id, row.count]));
    const earnings = earningRows[0] ?? { gross: 0, sales: 0, monthly: [] };
    res.json({ products: { total: Object.values(counts).reduce((sum: number, n) => sum + Number(n), 0), approved: counts.approved ?? 0, pending: counts.pending ?? 0, rejected: counts.rejected ?? 0 }, grossCents: earnings.gross, commissionCents: Math.round(earnings.gross * 0.1), netCents: Math.round(earnings.gross * 0.9), sales: earnings.sales, monthlySales: earnings.monthly, bestSelling });
  } catch (error) { next(error); }
});

dashboardRouter.get("/seller/sales", verifyToken, verifySeller, async (req, res, next) => {
  try {
    const user = (req as AuthenticatedRequest).user!;
    const rows = await getDatabase().collection("orders").aggregate([
      { $match: { paymentStatus: "paid" } }, { $unwind: "$items" }, { $match: { "items.sellerId": user.id } },
      { $project: { orderId: "$_id", purchaseDate: "$createdAt", productId: "$items.productId", productName: "$items.productName", quantity: "$items.quantity", grossCents: "$items.unitAmount", commissionCents: { $round: [{ $multiply: ["$items.unitAmount", 0.1] }, 0] }, netCents: { $round: [{ $multiply: ["$items.unitAmount", 0.9] }, 0] } } },
      { $sort: { purchaseDate: -1 } }, { $limit: 200 },
    ]).toArray();
    res.json({ sales: rows });
  } catch (error) { next(error); }
});

dashboardRouter.get("/admin/overview", verifyToken, verifyAdmin, async (_req, res, next) => {
  try {
    const db = getDatabase();
    const [users, products, orders] = await Promise.all([
      db.collection("user").aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]).toArray(),
      db.collection("products").aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
      db.collection("orders").aggregate([{ $match: { paymentStatus: "paid" } }, { $group: { _id: null, count: { $sum: 1 }, revenue: { $sum: "$totalAmount" } } }]).toArray(),
    ]);
    res.json({ users: Object.fromEntries(users.map((row) => [row._id, row.count])), products: Object.fromEntries(products.map((row) => [row._id, row.count])), paidOrders: orders[0]?.count ?? 0, grossRevenueCents: orders[0]?.revenue ?? 0 });
  } catch (error) { next(error); }
});

const adminOrderQuery = z.object({ q: z.string().trim().max(120).optional(), status: z.enum(["unpaid", "paid", "failed"]).optional(), page: z.coerce.number().int().min(1).default(1) });
dashboardRouter.get("/admin/orders", verifyToken, verifyAdmin, async (req, res, next) => {
  const parsed = adminOrderQuery.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ message: "Invalid order filters.", code: "INVALID_QUERY" }); return; }
  try {
    const { q, status, page } = parsed.data;
    const filter = { ...(status ? { paymentStatus: status } : {}), ...(q ? { $or: [{ _id: q }, { buyerEmail: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }] } : {}) };
    const orders = getDatabase().collection("orders");
    const [total, rows] = await Promise.all([orders.countDocuments(filter), orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * 20).limit(20).toArray()]);
    res.json({ orders: rows.map(({ items, ...order }) => ({ ...order, items: items.map(({ fileKey: _fileKey, ...item }: { fileKey?: string; [key: string]: unknown }) => item) })), pagination: { total, page, totalPages: Math.ceil(total / 20), pageSize: 20 } });
  } catch (error) { next(error); }
});

