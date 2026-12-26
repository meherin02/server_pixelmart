import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { getDatabase } from "./config/database.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";
import { catalogRouter } from "./modules/catalog/catalog.routes.js";
import { productsRouter } from "./modules/products/products.routes.js";
import { sellerApplicationsRouter } from "./modules/seller-applications/seller-applications.routes.js";
import { reviewsRouter } from "./modules/reviews/reviews.routes.js";
import { paymentsRouter } from "./modules/payments/payments.routes.js";
import { dashboardRouter } from "./modules/dashboard/dashboard.routes.js";
import { profileRouter } from "./modules/profile/profile.routes.js";
import { aiRouter } from "./modules/ai/ai.routes.js";

export const app = express();

app.disable("x-powered-by");
const allowedOrigins = new Set(env.CLIENT_ORIGINS);
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin) || allowedOrigins.has("*")) {
      callback(null, true);
      return;
    }
    callback(new Error(`Origin ${origin} is not allowed by CORS`));
  },
  credentials: true,
}));
app.use("/api/payments/webhook", express.raw({ type: "application/json" }));
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", async (_req, res) => {
  try {
    await getDatabase().command({ ping: 1 });
    res.status(200).json({ status: "ok", service: "pixelmart-server", database: "connected" });
  } catch {
    res.status(503).json({ status: "degraded", service: "pixelmart-server", database: "disconnected" });
  }
});

app.get("/", (_req, res) => {
  res.status(200).json({ service: "PixelMart API", docs: "/api/health" });
});

app.use("/api", catalogRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/products", productsRouter);
app.use("/api/seller-applications", sellerApplicationsRouter);
app.use("/api/reviews", reviewsRouter);
app.use("/api/profile", profileRouter);
app.use("/api/ai", aiRouter);
app.use("/api", notFoundHandler);
app.use(errorHandler);
