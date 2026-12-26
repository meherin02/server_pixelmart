import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type OrderRecord, type ProductRecord, type UserRecord } from "../../config/collections.js";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken, verifyAuthenticatedUser } from "../../middleware/auth.js";
import { AppError, asyncHandler, formatZodError } from "../../middleware/errors.js";
import { createPrivateDownloadUrl } from "../products/product-files.service.js";
import { escapeRegex, paginationMeta, parsePageSize, parsePositivePage, publicProduct, userDocFilter } from "../../utils/format.js";
import { safeOrder } from "../payments/payments.service.js";

export const dashboardRouter = Router();

// ------------------------------- BUYER ----------------------------------

dashboardRouter.get("/buyer/overview", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const db = getDatabase();
  const [orderStats, reviewCount, recentPurchases] = await Promise.all([
    db.collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $match: { buyerId: user.id, paymentStatus: "paid" } },
      { $group: { _id: null, purchases: { $sum: 1 }, spent: { $sum: "$totalAmount" }, products: { $sum: { $size: "$items" } } } },
    ]).toArray(),
    db.collection(COLLECTIONS.REVIEWS).countDocuments({ buyerId: user.id }),
    db.collection<OrderRecord>(COLLECTIONS.ORDERS)
      .find({ buyerId: user.id, paymentStatus: "paid" }).sort({ validatedAt: -1, createdAt: -1 }).limit(4).toArray(),
  ]);
  const stats = orderStats[0] ?? { purchases: 0, spent: 0, products: 0 };
  res.json({
    purchases: stats.purchases,
    totalSpentCents: stats.spent,
    downloadableProducts: stats.products,
    reviews: reviewCount,
    recentPurchases: recentPurchases.map(safeOrder),
    recentDownloads: recentPurchases.flatMap((order) => order.items.map((item) => ({
      orderId: order._id,
      productId: item.productId,
      productName: item.productName,
      thumbnailUrl: item.thumbnailUrl,
      purchasedAt: order.validatedAt ?? order.createdAt,
    }))).slice(0, 6),
  });
}));

dashboardRouter.get("/buyer/purchases", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const page = parsePositivePage(req.query.page);
  const pageSize = parsePageSize(req.query.limit, 10);
  const orders = getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS);
  const filter = { buyerId: user.id };
  const [total, rows] = await Promise.all([
    orders.countDocuments(filter),
    orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
  ]);
  res.json({ orders: rows.map(safeOrder), pagination: paginationMeta(total, page, pageSize) });
}));

dashboardRouter.get("/buyer/orders/:orderId", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const order = await getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS)
    .findOne({ _id: req.params.orderId, buyerId: user.id });
  if (!order) throw new AppError(404, "Order not found.", "ORDER_NOT_FOUND");
  res.json({ order: safeOrder(order) });
}));

dashboardRouter.get("/buyer/orders/:orderId/products/:productId/download", verifyToken, verifyBuyer, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const order = await getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).findOne(
    { _id: req.params.orderId, buyerId: user.id, paymentStatus: "paid" },
    { projection: { items: 1 } },
  );
  const item = order?.items?.find((entry) => entry.productId === req.params.productId);
  if (!item?.fileKey) throw new AppError(404, "Paid download entitlement not found.", "DOWNLOAD_NOT_FOUND");
  try {
    res.json({ downloadUrl: await createPrivateDownloadUrl(item.fileKey), expiresIn: 90 });
  } catch (error) {
    if (error instanceof Error && error.message.includes("not configured")) {
      throw new AppError(503, "Private download storage is not configured.", "STORAGE_UNAVAILABLE");
    }
    throw error;
  }
}));

// ------------------------------- SELLER ---------------------------------

dashboardRouter.get("/seller/overview", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const db = getDatabase();
  const [statusCounts, ratingStats, earningRows, monthly, bestSelling] = await Promise.all([
    db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).aggregate([
      { $match: { sellerId: user.id } }, { $group: { _id: "$status", count: { $sum: 1 } } },
    ]).toArray(),
    db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).aggregate([
      { $match: { sellerId: user.id, status: "approved" } },
      { $group: { _id: null, average: { $avg: "$ratingAverage" }, reviewed: { $sum: "$reviewCount" } } },
    ]).toArray(),
    db.collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $match: { paymentStatus: "paid" } }, { $unwind: "$items" }, { $match: { "items.sellerId": user.id } },
      { $group: { _id: null, gross: { $sum: { $multiply: ["$items.unitAmount", "$items.quantity"] } }, sales: { $sum: "$items.quantity" } } },
    ]).toArray(),
    db.collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $match: { paymentStatus: "paid" } }, { $unwind: "$items" }, { $match: { "items.sellerId": user.id } },
      { $group: {
        _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
        grossCents: { $sum: { $multiply: ["$items.unitAmount", "$items.quantity"] } },
        sales: { $sum: "$items.quantity" },
      } },
      { $sort: { _id: 1 } },
    ]).toArray(),
    db.collection<ProductRecord>(COLLECTIONS.PRODUCTS)
      .find({ sellerId: user.id, status: "approved" }).sort({ totalSales: -1, ratingAverage: -1 }).limit(5).project({ fileKey: 0 }).toArray(),
  ]);
  const counts = Object.fromEntries(statusCounts.map((row) => [row._id, row.count]));
  const gross = earningRows[0]?.gross ?? 0;
  res.json({
    products: {
      total: Object.values(counts).reduce((sum: number, n) => sum + Number(n), 0),
      approved: counts.approved ?? 0,
      pending: counts.pending ?? 0,
      rejected: counts.rejected ?? 0,
      archived: counts.archived ?? 0,
    },
    grossCents: gross,
    commissionCents: Math.round(gross * 0.1),
    netCents: Math.round(gross * 0.9),
    sales: earningRows[0]?.sales ?? 0,
    averageRating: Math.round((ratingStats[0]?.average ?? 0) * 10) / 10,
    monthlySales: monthly.map((m) => ({ month: m._id, grossCents: m.grossCents, netCents: Math.round(m.grossCents * 0.9), sales: m.sales })),
    bestSelling: bestSelling.map(publicProduct),
  });
}));

dashboardRouter.get("/seller/sales", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const page = parsePositivePage(req.query.page);
  const pageSize = parsePageSize(req.query.limit, 20, 100);
  const pipeline = [
    { $match: { paymentStatus: "paid" } },
    { $unwind: "$items" },
    { $match: { "items.sellerId": user.id } },
    { $project: {
      orderId: "$_id", purchaseDate: "$createdAt", productId: "$items.productId",
      productName: "$items.productName", quantity: "$items.quantity",
      grossCents: { $multiply: ["$items.unitAmount", "$items.quantity"] },
    } },
    { $sort: { purchaseDate: -1 } },
  ];
  const [countRows, rows] = await Promise.all([
    getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([...pipeline, { $count: "total" }]).toArray(),
    getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      ...pipeline,
      { $addFields: {
        commissionCents: { $round: [{ $multiply: ["$grossCents", 0.1] }, 0] },
        netCents: { $round: [{ $multiply: ["$grossCents", 0.9] }, 0] },
      } },
      { $skip: (page - 1) * pageSize }, { $limit: pageSize },
    ]).toArray(),
  ]);
  const total = countRows[0]?.total ?? 0;
  res.json({ sales: rows, pagination: paginationMeta(total, page, pageSize) });
}));

dashboardRouter.get("/seller/earnings", verifyToken, verifySeller, asyncHandler(async (req, res) => {
  const user = verifyAuthenticatedUser(req);
  const [totals, monthly, byProduct] = await Promise.all([
    getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $match: { paymentStatus: "paid" } }, { $unwind: "$items" }, { $match: { "items.sellerId": user.id } },
      { $group: { _id: null, grossCents: { $sum: { $multiply: ["$items.unitAmount", "$items.quantity"] } },
        sales: { $sum: "$items.quantity" } } },
    ]).toArray(),
    getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $match: { paymentStatus: "paid" } }, { $unwind: "$items" }, { $match: { "items.sellerId": user.id } },
      { $group: {
        _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
        grossCents: { $sum: { $multiply: ["$items.unitAmount", "$items.quantity"] } },
        sales: { $sum: "$items.quantity" },
      } },
      { $sort: { _id: 1 } },
    ]).toArray(),
    getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $match: { paymentStatus: "paid" } }, { $unwind: "$items" }, { $match: { "items.sellerId": user.id } },
      { $group: {
        _id: "$items.productId", productName: { $first: "$items.productName" },
        grossCents: { $sum: { $multiply: ["$items.unitAmount", "$items.quantity"] } },
        sales: { $sum: "$items.quantity" },
      } },
      { $sort: { grossCents: -1 } },
    ]).toArray(),
  ]);
  const grossCents = totals[0]?.grossCents ?? 0;
  res.json({
    grossCents,
    commissionCents: Math.round(grossCents * 0.1),
    netCents: Math.round(grossCents * 0.9),
    sales: totals[0]?.sales ?? 0,
    monthly: monthly.map((m) => ({
      month: m._id, grossCents: m.grossCents,
      commissionCents: Math.round(m.grossCents * 0.1),
      netCents: Math.round(m.grossCents * 0.9),
      sales: m.sales,
    })),
    byProduct: byProduct.map((p) => ({
      ...p, commissionCents: Math.round(p.grossCents * 0.1), netCents: Math.round(p.grossCents * 0.9),
    })),
  });
}));

// -------------------------------- ADMIN ---------------------------------

dashboardRouter.get("/admin/overview", verifyToken, verifyAdmin, asyncHandler(async (_req, res) => {
  const db = getDatabase();
  const [users, activeUsers, products, orders, monthlySales, monthlyRegistrations, categoryDistribution] = await Promise.all([
    db.collection<UserRecord>(COLLECTIONS.USERS).aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]).toArray(),
    db.collection<UserRecord>(COLLECTIONS.USERS).countDocuments({ accountStatus: "active" }),
    db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
    db.collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $group: { _id: null, totalOrders: { $sum: 1 }, paidOrders: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, 1, 0] } },
        grossRevenueCents: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$totalAmount", 0] } } } },
    ]).toArray(),
    db.collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $match: { paymentStatus: "paid" } },
      { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
        revenueCents: { $sum: "$totalAmount" }, sales: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]).toArray(),
    db.collection<UserRecord>(COLLECTIONS.USERS).aggregate([
      { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, registrations: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]).toArray(),
    db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).aggregate([
      { $group: { _id: "$category", count: { $sum: 1 }, approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } } } },
      { $sort: { count: -1 } },
    ]).toArray(),
  ]);
  const userCounts = Object.fromEntries(users.map((r) => [r._id, r.count]));
  const productCounts = Object.fromEntries(products.map((r) => [r._id, r.count]));
  return res.json({
    users: {
      total: Object.values(userCounts).reduce((a: number, b) => a + Number(b), 0),
      buyers: userCounts.buyer ?? 0,
      sellers: userCounts.seller ?? 0,
      admins: userCounts.admin ?? 0,
      active: activeUsers,
    },
    products: {
      total: Object.values(productCounts).reduce((a: number, b) => a + Number(b), 0),
      approved: productCounts.approved ?? 0,
      pending: productCounts.pending ?? 0,
      rejected: productCounts.rejected ?? 0,
      archived: productCounts.archived ?? 0,
    },
    pendingApprovals: (productCounts.pending ?? 0) + await db.collection(COLLECTIONS.SELLER_APPLICATIONS).countDocuments({ status: "pending" }),
    orders: {
      total: orders[0]?.totalOrders ?? 0,
      paid: orders[0]?.paidOrders ?? 0,
      grossRevenueCents: orders[0]?.grossRevenueCents ?? 0,
    },
    monthlySales,
    monthlyRegistrations,
    categoryDistribution: categoryDistribution.map((c) => ({ category: c._id, count: c.count, approved: c.approved })),
  });
}));

dashboardRouter.get("/admin/users", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const role = typeof req.query.role === "string" ? req.query.role : "";
  const status = typeof req.query.status === "string" ? req.query.status : "";
  const page = parsePositivePage(req.query.page);
  const pageSize = parsePageSize(req.query.limit, 20, 100);
  const filter: Record<string, unknown> = {
    ...(["buyer", "seller", "admin"].includes(role) ? { role } : {}),
    ...(["active", "blocked"].includes(status) ? { accountStatus: status } : {}),
    ...(q ? { $or: [
      { name: new RegExp(escapeRegex(q), "i") },
      { email: new RegExp(escapeRegex(q), "i") },
    ] } : {}),
  };
  const users = getDatabase().collection<UserRecord>(COLLECTIONS.USERS);
  const [total, rows] = await Promise.all([
    users.countDocuments(filter),
    users.find(filter, { projection: { name: 1, email: 1, image: 1, role: 1, accountStatus: 1, createdAt: 1 } })
      .sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
  ]);
  res.json({ users: rows, pagination: paginationMeta(total, page, pageSize) });
}));

dashboardRouter.get("/admin/users/:id", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const db = getDatabase();
  const user = await db.collection<UserRecord>(COLLECTIONS.USERS)
    .findOne(userDocFilter<UserRecord>(req.params.id), { projection: { hashedPassword: 0, password: 0 } });
  if (!user) throw new AppError(404, "User not found.", "USER_NOT_FOUND");
  const [application, productCount, orderStats] = await Promise.all([
    db.collection(COLLECTIONS.SELLER_APPLICATIONS).findOne({ userId: user._id }),
    db.collection(COLLECTIONS.PRODUCTS).countDocuments({ sellerId: user._id }),
    db.collection<OrderRecord>(COLLECTIONS.ORDERS).aggregate([
      { $match: { buyerId: user._id, paymentStatus: "paid" } },
      { $group: { _id: null, orders: { $sum: 1 }, spentCents: { $sum: "$totalAmount" } } },
    ]).toArray(),
  ]);
  res.json({ user, application: application ?? null, productCount, purchases: orderStats[0] ?? { orders: 0, spentCents: 0 } });
}));

async function protectOnlyActiveAdmin(targetId: string, nextRole?: string, nextStatus?: string) {
  const users = getDatabase().collection<UserRecord>(COLLECTIONS.USERS);
  const activeAdmins = await users.countDocuments({ role: "admin", accountStatus: "active" });
  if (activeAdmins <= 1) {
    const target = await users.findOne({ ...userDocFilter<UserRecord>(targetId), role: "admin", accountStatus: "active" }, { projection: { _id: 1 } });
    if (target && ((nextRole && nextRole !== "admin") || (nextStatus && nextStatus !== "active"))) {
      throw new AppError(409, "You cannot demote or block the only active administrator.", "LAST_ADMIN_PROTECTED");
    }
  }
}

dashboardRouter.patch("/admin/users/:id/role", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const parsed = z.object({ role: z.enum(["buyer", "seller", "admin"]) }).strict().safeParse(req.body);
  if (!parsed.success) throw new AppError(400, "Role must be buyer, seller, or admin.", "INVALID_ROLE", formatZodError(parsed.error));
  const targetId = req.params.id;
  if (targetId === verifyAuthenticatedUser(req).id) throw new AppError(400, "You cannot change your own role.", "SELF_ROLE_CHANGE");
  await protectOnlyActiveAdmin(targetId, parsed.data.role);
  const result = await getDatabase().collection<UserRecord>(COLLECTIONS.USERS).updateOne(
    userDocFilter<UserRecord>(targetId),
    { $set: { role: parsed.data.role, updatedAt: new Date() } },
  );
  if (!result.matchedCount) throw new AppError(404, "User not found.", "USER_NOT_FOUND");
  res.json({ message: `Role updated to ${parsed.data.role}.` });
}));

dashboardRouter.patch("/admin/users/:id/status", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const parsed = z.object({ accountStatus: z.enum(["active", "blocked"]) }).strict().safeParse(req.body);
  if (!parsed.success) throw new AppError(400, "Status must be active or blocked.", "INVALID_STATUS", formatZodError(parsed.error));
  const targetId = req.params.id;
  if (targetId === verifyAuthenticatedUser(req).id && parsed.data.accountStatus === "blocked") {
    throw new AppError(400, "You cannot block your own account.", "SELF_BLOCK");
  }
  await protectOnlyActiveAdmin(targetId, undefined, parsed.data.accountStatus);
  const result = await getDatabase().collection<UserRecord>(COLLECTIONS.USERS).updateOne(
    userDocFilter<UserRecord>(targetId),
    { $set: { accountStatus: parsed.data.accountStatus, updatedAt: new Date() } },
  );
  if (!result.matchedCount) throw new AppError(404, "User not found.", "USER_NOT_FOUND");
  res.json({ message: `Account ${parsed.data.accountStatus}.` });
}));

dashboardRouter.get("/admin/orders", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const status = typeof req.query.status === "string" ? req.query.status : "";
  const page = parsePositivePage(req.query.page);
  const pageSize = parsePageSize(req.query.limit, 20, 100);
  const filter: Record<string, unknown> = {
    ...(["unpaid", "paid", "failed"].includes(status) ? { paymentStatus: status } : {}),
    ...(q ? { $or: [
      { _id: new RegExp(escapeRegex(q), "i") },
      { buyerEmail: new RegExp(escapeRegex(q), "i") },
    ] } : {}),
  };
  const orders = getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS);
  const [total, rows] = await Promise.all([
    orders.countDocuments(filter),
    orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
  ]);
  res.json({ orders: rows.map(safeOrder), pagination: paginationMeta(total, page, pageSize) });
}));

dashboardRouter.get("/admin/orders/:id", verifyToken, verifyAdmin, asyncHandler(async (req, res) => {
  const order = await getDatabase().collection<OrderRecord>(COLLECTIONS.ORDERS).findOne({ _id: req.params.id });
  if (!order) throw new AppError(404, "Order not found.", "ORDER_NOT_FOUND");
  res.json({ order: safeOrder(order) });
}));
