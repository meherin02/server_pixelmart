import { app } from "./app.js";
import { closeDatabase, connectDatabase } from "./config/database.js";
import { ensureIndexes } from "./config/indexes.js";
import { env } from "./config/env.js";

async function bootstrap() {
  console.log("[PixelMart] Connecting to MongoDB...");
  await connectDatabase();
  await ensureIndexes();
  console.log("[PixelMart] Database connected and indexes verified.");
  console.log(`[PixelMart] Allowed CORS origins: ${env.CLIENT_ORIGINS.join(", ")}`);
  console.log(`[PixelMart] JWKS verification: ${env.BETTER_AUTH_JWKS_URL}`);
  const server = app.listen(env.PORT, "0.0.0.0", () => {
    console.log(`[PixelMart] API ready at http://localhost:${env.PORT}/api/health`);
  });

  async function shutdown(signal: string) {
    console.log(`[PixelMart] ${signal} received; closing API.`);
    server.close(async () => {
      await closeDatabase();
      process.exit(0);
    });
  }
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

bootstrap().catch((error) => {
  console.error("[PixelMart] Failed to start API:", error);
  process.exit(1);
});
