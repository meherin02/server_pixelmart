import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { getDatabase } from "../../config/database.js";
import { COLLECTIONS, type ProductRecord } from "../../config/collections.js";
import { AppError, asyncHandler } from "../../middleware/errors.js";
import { publicProduct } from "../../utils/format.js";

export const aiRouter = Router();

const querySchema = z.object({
  q: z.string().trim().min(3).max(200),
  limit: z.coerce.number().int().min(1).max(8).default(4),
});

interface AiContextItem {
  _id: string;
  id: string;
  name: string;
  category: string;
  shortDescription: string;
  price: number;
  tags: string[];
  fileType: string;
  ratingAverage: number;
  totalSales: number;
}

async function askProvider(query: string, catalog: AiContextItem[]): Promise<{ ids: string[]; note?: string }> {
  const catalogJson = JSON.stringify(catalog);
  const system = [
    "You are the PixelMart discovery assistant for a digital-product marketplace.",
    "Recommend ONLY product IDs that appear verbatim in the provided catalog JSON.",
    "Return strict JSON: {\"ids\":[\"...\"],\"note\":\"one short sentence explaining the picks\"}.",
    "Never invent products or IDs. Pick at most 4 items most relevant to the user's request.",
  ].join(" ");
  const userPrompt = `Shopper request: ${query}\n\nApproved catalog context:\n${catalogJson}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    let content = "";
    if (env.AI_PROVIDER === "gemini") {
      const model = env.AI_MODEL ?? "gemini-2.0-flash";
      const base = env.AI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta";
      const response = await fetch(`${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.AI_API_KEY!)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
        }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`AI provider returned ${response.status}`);
      const body = await response.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      content = body.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    } else {
      const model = env.AI_MODEL ?? "gpt-4o-mini";
      const base = env.AI_BASE_URL ?? "https://api.openai.com/v1";
      const response = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.AI_API_KEY}` },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [{ role: "system", content: system }, { role: "user", content: userPrompt }],
        }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`AI provider returned ${response.status}`);
      const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
      content = body.choices?.[0]?.message?.content ?? "";
    }

    const parsed = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { ids?: unknown; note?: unknown };
    return {
      ids: Array.isArray(parsed.ids) ? parsed.ids.filter((v): v is string => typeof v === "string").slice(0, 8) : [],
      note: typeof parsed.note === "string" ? parsed.note.trim().slice(0, 240) : undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}

aiRouter.get("/recommendations", asyncHandler(async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) throw new AppError(400, "Describe what you are looking for in 3–200 characters.", "INVALID_AI_QUERY");
  if (!env.AI_API_KEY) {
    throw new AppError(503, "AI recommendations are not configured on this deployment. Use catalog search in the meantime.", "AI_UNAVAILABLE");
  }

  const products = await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS)
    .find({ status: "approved" })
    .sort({ totalSales: -1, createdAt: -1 })
    .limit(24)
    .project<AiContextItem>({
      _id: 1, name: 1, category: 1, shortDescription: 1, price: 1,
      tags: 1, fileType: 1, ratingAverage: 1, totalSales: 1,
    })
    .toArray();
  if (!products.length) {
    res.json({ recommendations: [], note: "No approved products are available for recommendations yet." });
    return;
  }

  let answer: { ids: string[]; note?: string };
  try {
    answer = await askProvider(parsed.data.q, products.map((p) => ({ ...p, id: p._id })));
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "AbortError";
    throw new AppError(504, timedOut ? "The recommendation service timed out. Please try again." : "Recommendations are temporarily unavailable. Please try again shortly.", "AI_ERROR");
  }

  const validIds = new Set(products.map((p) => p._id));
  const ids = [...new Set(answer.ids.filter((id) => validIds.has(id)))].slice(0, parsed.data.limit);
  // Re-read approved records so the response always reflects live marketplace data.
  const matched = ids.length
    ? await getDatabase().collection<ProductRecord>(COLLECTIONS.PRODUCTS)
      .find({ _id: { $in: ids }, status: "approved" }).toArray()
    : [];
  const byId = new Map(matched.map((p) => [p._id, p]));
  res.json({
    recommendations: ids.map((id) => byId.get(id)).filter(Boolean).map((p) => publicProduct(p!)),
    note: answer.note ?? "Picked from approved PixelMart listings based on your request.",
  });
}));
