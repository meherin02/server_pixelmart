/**
 * Optional local development seed. Inserts real MongoDB documents (categories,
 * demo sellers, approved products, paid orders and verified reviews) so the
 * marketplace can be explored before creators publish their own work.
 * Safe to run repeatedly: skips when products already exist.
 */
import "dotenv/config";
import { ObjectId } from "mongodb";
import { connectDatabase, closeDatabase } from "../src/config/database.js";
import { ensureIndexes } from "../src/config/indexes.js";
import { COLLECTIONS, type OrderRecord, type ProductRecord, type ReviewRecord, type UserRecord } from "../src/config/collections.js";

const CATEGORIES = [
  { name: "Website Templates", slug: "website-templates", description: "Launch-ready layouts for portfolios, studios, and stores.", icon: "layout" },
  { name: "UI Kits", slug: "ui-kits", description: "Component systems and design tokens for consistent interfaces.", icon: "components" },
  { name: "Source Code", slug: "source-code", description: "Starter apps, dashboards, and reusable modules.", icon: "code" },
  { name: "Graphics", slug: "graphics", description: "Icons, textures, badges, and brand-ready visual assets.", icon: "shapes" },
  { name: "Illustrations", slug: "illustrations", description: "Editorial scenes and vector sets for product storytelling.", icon: "sparkles" },
  { name: "E-books", slug: "e-books", description: "Practical guides and handbooks from working creators.", icon: "book" },
  { name: "Presentation Templates", slug: "presentation-templates", description: "Slide decks that make complex ideas easy to present.", icon: "slides" },
];

const SELLERS = [
  { id: "demo-seller-atelier", name: "Atelier North", bio: "Interface systems and editorial templates built for calm, fast products.", image: "/assets/avatars/atelier.svg" },
  { id: "demo-seller-foundry", name: "Foundry Studio", bio: "Code starters and visual tools for independent software makers.", image: "/assets/avatars/foundry.svg" },
  { id: "demo-seller-paper", name: "Paper & Pixel", bio: "Illustrations, handbooks, and slide systems for creative teams.", image: "/assets/avatars/paper.svg" },
];

const BUYER = { id: "demo-buyer-collector", name: "Maya Rahman", email: "maya@example.com", image: "/assets/avatars/maya.svg" };

const PRODUCTS = [
  ["Northlight Portfolio", "Website Templates", "A serene portfolio template with editorial typography and case-study layouts.", 49, 39, "ZIP", "Figma, HTML, CSS", ["portfolio", "editorial", "responsive", "figma"], 128, 4.9, "/assets/covers/northlight.svg", "atelier"],
  ["Gridline Design System", "UI Kits", "340 accessible components, variables, and dark-mode tokens for web apps.", 79, 59, "FIG", "Figma", ["ui kit", "components", "design system", "dark mode"], 96, 4.8, "/assets/covers/gridline.svg", "atelier"],
  ["Orbit Dashboard Starter", "Source Code", "Next.js and TypeScript dashboard with authentication and chart primitives.", 89, 69, "ZIP", "Next.js, TypeScript, Tailwind", ["dashboard", "nextjs", "typescript", "saas"], 84, 4.9, "/assets/covers/orbit.svg", "foundry"],
  ["Signal Icon Library", "Graphics", "600 crisp line and solid icons in SVG, React, and Figma formats.", 29, undefined, "SVG", "Figma, React, SVG", ["icons", "svg", "react", "line icons"], 152, 4.7, "/assets/covers/signal.svg", "foundry"],
  ["Quiet Hours Illustrations", "Illustrations", "24 warm vector scenes for onboarding, empty states, and marketing pages.", 39, 29, "SVG", "Figma, Illustrator", ["illustrations", "vector", "onboarding", "editorial"], 63, 4.8, "/assets/covers/quiet-hours.svg", "paper"],
  ["The Shipping Handbook", "E-books", "A practical field guide to shipping digital products without burning out.", 19, undefined, "PDF", "PDF", ["ebook", "indie", "shipping", "guide"], 74, 4.6, "/assets/covers/shipping.svg", "paper"],
  ["Framewise Pitch Deck", "Presentation Templates", "42 clean slides for fundraising, client proposals, and product reviews.", 35, 25, "PPTX", "Keynote, PowerPoint, Figma", ["slides", "pitch", "presentation", "proposal"], 58, 4.7, "/assets/covers/framewise.svg", "paper"],
  ["Monarch Commerce Theme", "Website Templates", "Conversion-focused storefront layout with product storytelling sections.", 69, 49, "ZIP", "Next.js, Tailwind", ["ecommerce", "storefront", "nextjs", "theme"], 47, 4.8, "/assets/covers/monarch.svg", "atelier"],
  ["Prism Mobile Kit", "UI Kits", "Production-ready iOS and Android patterns with responsive breakpoints.", 59, undefined, "FIG", "Figma", ["mobile", "ios", "android", "ui kit"], 41, 4.5, "/assets/covers/prism.svg", "atelier"],
  ["Relay API Boilerplate", "Source Code", "Express and MongoDB service template with JWT auth and rate limiting.", 45, 35, "ZIP", "Node.js, Express, MongoDB", ["api", "express", "mongodb", "boilerplate"], 39, 4.7, "/assets/covers/relay.svg", "foundry"],
  ["Terrain Texture Pack", "Graphics", "40 subtle paper, grain, and mesh backgrounds for digital canvases.", 24, undefined, "PNG", "Photoshop, Figma", ["textures", "backgrounds", "paper", "grain"], 52, 4.6, "/assets/covers/terrain.svg", "foundry"],
  ["Field Notes Workbook", "E-books", "A printable and digital workbook for planning a creative product launch.", 15, undefined, "PDF", "PDF, Notion", ["workbook", "planning", "launch", "notion"], 33, 4.5, "/assets/covers/field-notes.svg", "paper"],
] as const;

const REVIEWS = [
  ["Orbit Dashboard Starter", "Saved me a full week of boilerplate. The TypeScript types and charts are genuinely clean.", 5],
  ["Northlight Portfolio", "Beautiful typography and thoughtful spacing. I shipped my new portfolio in an afternoon.", 5],
  ["Gridline Design System", "Everything is documented and the dark tokens work out of the box. Excellent value.", 5],
  ["Signal Icon Library", "Consistent stroke weights across the entire set — exactly what our team needed.", 5],
  ["The Shipping Handbook", "Practical, honest, and full of checklists I actually used for my first release.", 4],
  ["Framewise Pitch Deck", "Clean layouts that made our proposal look polished without fighting the template.", 5],
] as const;

async function seed() {
  const db = await connectDatabase();
  await ensureIndexes();
  const now = new Date();

  await db.collection(COLLECTIONS.CATEGORIES).bulkWrite(
    CATEGORIES.map((cat, index) => ({
      updateOne: {
        filter: { slug: cat.slug },
        update: { $setOnInsert: { _id: new ObjectId().toHexString(), ...cat, status: "active", sortOrder: index + 1, createdAt: now } },
        upsert: true,
      },
    })),
  );

  if (await db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).countDocuments({}, { limit: 1 }) > 0) {
    console.log("[PixelMart seed] Products already exist; skipping demo catalog insertion.");
    return;
  }

  const sellerByShort = new Map(SELLERS.map((s) => [s.id.slice("demo-seller-".length), s]));
  await db.collection<UserRecord>(COLLECTIONS.USERS).bulkWrite([
    ...SELLERS.map((seller) => ({
      updateOne: {
        filter: { _id: seller.id },
        update: { $setOnInsert: {
          _id: seller.id, name: seller.name, email: `${seller.id}@pixelmart.local`,
          image: seller.image, bio: seller.bio, role: "seller", accountStatus: "active",
          wishlist: [], createdAt: now, updatedAt: now,
        } },
        upsert: true,
      },
    })),
    {
      updateOne: {
        filter: { _id: BUYER.id },
        update: { $setOnInsert: {
          _id: BUYER.id, name: BUYER.name, email: BUYER.email, image: BUYER.image,
          role: "buyer", accountStatus: "active", wishlist: [], createdAt: now, updatedAt: now,
        } },
        upsert: true,
      },
    },
  ]);

  const createdProducts: ProductRecord[] = [];
  for (const [name, category, shortDescription, price, discountPrice, fileType, software, tags, totalSales, _ratingAverage, thumbnailUrl, sellerShort] of PRODUCTS) {
    const seller = sellerByShort.get(sellerShort)!;
    const product: ProductRecord = {
      _id: new ObjectId().toHexString(),
      name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      shortDescription,
      description: `${shortDescription}\n\nBuilt with care by ${seller.name}, this digital asset is organized for immediate use in real projects. Every file is checked before approval and delivered as a private download after purchase.\n\nWhat's included:\n• Clean, well-documented source files\n• Usage notes and setup guidance\n• Free updates to the current major version\n\nCompatible with: ${software}.`,
      category,
      assetType: category,
      software: software.split(", ").map((s) => s.trim()),
      thumbnailUrl,
      previewImages: [thumbnailUrl],
      sellerId: seller.id,
      sellerName: seller.name,
      price,
      ...(discountPrice !== undefined ? { discountPrice } : {}),
      effectivePrice: discountPrice ?? price,
      // Ratings are derived only from actual review documents below.
      ratingAverage: 0,
      reviewCount: 0,
      totalSales,
      fileType,
      fileSize: 4 * 1024 * 1024,
      tags: [...tags],
      fileKey: `products/${seller.id}/demo-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.zip`,
      status: "approved",
      rejectionReason: null,
      version: 1,
      lastUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    createdProducts.push(product);
  }
  await db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).insertMany(createdProducts);

  const byName = new Map(createdProducts.map((p) => [p.name, p]));
  const orders: OrderRecord[] = REVIEWS.map(([productName, _comment, rating], index) => {
    const product = byName.get(productName)!;
    return {
      _id: new ObjectId().toHexString(),
      buyerId: BUYER.id,
      buyerName: BUYER.name,
      buyerEmail: BUYER.email,
      items: [{
        productId: product._id,
        productName: product.name,
        sellerId: product.sellerId,
        sellerName: product.sellerName,
        unitAmount: Math.round(product.effectivePrice * 100),
        quantity: 1,
        fileKey: product.fileKey,
        thumbnailUrl: product.thumbnailUrl,
      }],
      subtotal: Math.round(product.price * 100),
      discountAmount: Math.round((product.price - product.effectivePrice) * 100),
      totalAmount: Math.round(product.effectivePrice * 100),
      currency: "usd",
      paymentStatus: "paid",
      orderStatus: "paid",
      gateway: "stripe",
      transactionId: `demo_pi_${index + 1}`,
      validatedAt: now,
      createdAt: now,
      updatedAt: now,
    };
  });
  await db.collection<OrderRecord>(COLLECTIONS.ORDERS).insertMany(orders);

  const reviews: ReviewRecord[] = REVIEWS.map(([productName, comment, rating], index) => {
    const product = byName.get(productName)!;
    return {
      _id: new ObjectId().toHexString(),
      productId: product._id,
      productName: product.name,
      sellerId: product.sellerId,
      buyerId: BUYER.id,
      buyerName: BUYER.name,
      rating,
      comment,
      status: "visible",
      createdAt: now,
      updatedAt: now,
    };
  });
  await db.collection<ReviewRecord>(COLLECTIONS.REVIEWS).insertMany(reviews);
  for (const product of createdProducts) {
    const matches = reviews.filter((r) => r.productId === product._id);
    if (matches.length) {
      await db.collection<ProductRecord>(COLLECTIONS.PRODUCTS).updateOne(
        { _id: product._id },
        { $set: { reviewCount: matches.length, ratingAverage: Math.round((matches.reduce((s, r) => s + r.rating, 0) / matches.length) * 10) / 10 } },
      );
    }
  }
  console.log(`[PixelMart seed] Inserted ${CATEGORIES.length} categories, ${createdProducts.length} products, ${orders.length} verified orders and ${reviews.length} reviews.`);
}

seed().then(closeDatabase).catch(async (error) => {
  console.error("[PixelMart seed] Failed:", error);
  await closeDatabase();
  process.exit(1);
});
