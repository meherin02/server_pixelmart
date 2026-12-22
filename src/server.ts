import { app } from "./app.js";
import { closeDatabase, connectDatabase } from "./config/database.js";
import { env } from "./config/env.js";
import { ensureReviewIndexes } from "./modules/reviews/reviews.routes.js";

await connectDatabase();
await ensureReviewIndexes();
const server = app.listen(env.PORT, () => {
  console.log(`PixelMart API listening on port ${env.PORT}`);
});

async function shutdown(signal: string) {
  console.log(`${signal} received; closing PixelMart API.`);
  server.close(async () => {
    await closeDatabase();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

