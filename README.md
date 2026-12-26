# PixelMart Server

Modular Express + TypeScript API for PixelMart.

## Setup

```bash
cp .env.example .env
npm install
npm run dev         # tsx watch src/server.ts
npm run typecheck
npm run build
npm start           # node dist/server.js
npm run seed        # optional local development data
```

Health check: `GET http://localhost:4000/api/health` (also verifies MongoDB connectivity). Startup logs print the connected database, CORS origins, and JWKS URL.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `NODE_ENV`, `PORT`, `CLIENT_ORIGIN` | Runtime and comma-separated allowed browser origins |
| `MONGODB_URI`, `MONGODB_DATABASE` | MongoDB replica-set connection and database name |
| `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_JWKS_URL` | JWT verification against Better Auth's JWKS |
| `AI_API_KEY`, `AI_PROVIDER` (`openai` \| `gemini`), `AI_MODEL`, `AI_BASE_URL` | AI recommendation provider (returns 503 when unset) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CURRENCY` | Stripe Checkout and signed webhook verification |
| `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Private product file storage and short-lived presigned download URLs |

## Modules

- `config/` — env validation, MongoDB connection, six-collection schema definitions and indexes.
- `middleware/` — JWKS JWT verification with live DB role/status checks, role guards, async error handling.
- `modules/catalog` — approved product search/filter/sort/pagination, facets and home aggregations.
- `modules/products` — seller CRUD, private S3 upload presigning, admin moderation, ownership checks.
- `modules/seller-applications` — concurrency-safe application submission and admin decisions.
- `modules/reviews` — verified purchase reviews, rating sync and admin moderation.
- `modules/payments` — server-calculated summary, Stripe checkout, signed idempotent webhooks, admin transactions.
- `modules/dashboard` — buyer, seller and admin MongoDB aggregation statistics and management endpoints.
- `modules/profile` — permitted profile updates, embedded wishlist, public seller profiles.
- `modules/ai` — Express-backed AI recommendation endpoint bounded to approved catalog context.

## Auth verification

`verifyToken` validates the Better Auth JWT signature via JWKS (`issuer`, `audience`, expiry) and then reads the user's current `role` and `accountStatus` from MongoDB. `verifyBuyer`, `verifySeller`, and `verifyAdmin` enforce role boundaries; ownership is derived from `req.user.id`, never from request bodies. Blocked users receive `403 ACCOUNT_BLOCKED` on all authenticated endpoints.

## Indexes & CORS

`ensureIndexes()` runs on startup covering text search, effective price, category, status, seller ownership, buyer orders, paid order items, and unique review/application constraints. Production CORS allows only origins listed in `CLIENT_ORIGIN` with credentials.
