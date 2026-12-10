# Phase 8: Performance & Future Growth Recommendations

## 1. Payment Gateway Integration (Razorpay)
- **Recommended Gateway:** **Razorpay** (supports UPI Intent/QR, Cards, Netbanking, and Wallets with INR settlement).
- **Integration Path:**
  - Keep WhatsApp/COD alongside Razorpay as a selectable option at checkout.
  - Create a `POST /api/checkout/razorpay-order` endpoint that computes `totalPaise` server-side from Postgres and creates a Razorpay Order.
  - Add an idempotent `POST /api/webhooks/razorpay` handler verifying `X-Razorpay-Signature` with HMAC-SHA256 before transitioning the order to `confirmed` + `paid` and atomically decrementing `stockQty`.
  - Never trust client-returned payment amounts or status flags.

## 2. Automated Serverless Cron for Payment Reminders
- On Vercel, in-memory `setTimeout` timers in `/api/orders/whatsapp-redirect` may terminate when a serverless invocation finishes.
- Add a `vercel.json` cron job hitting `/api/cron/payment-reminders` every 5 minutes (`*/5 * * * *`) with `Authorization: Bearer $CRON_SECRET` so 10-minute unpaid WhatsApp reminder emails fire reliably in production.

## 3. Media & CDN Performance
- **Convert static brand assets to WebP:** Re-upload `assets/mascott.PNG`, `assets/logo.PNG`, and `mascott_with_brand_story.jpg` as optimized WebP/AVIF to reduce hero/header payload size.
- **Cloudflare Image Transformations:** When moving from `.r2.dev` to a custom domain on Cloudflare, enable `/cdn-cgi/image/width=...,quality=auto,format=auto/` for adaptive AVIF/WebP delivery.
- **Route Prefetching:** Keep `loading="eager"` + `fetchPriority="high"` strictly on the above-the-fold hero mascot and first row of `/shop` cards; keep `loading="lazy"` on everything below the fold.

## 4. Database & Search Scaling
- **Trigram Search Index:** As the catalog grows beyond a few hundred products, add a PostgreSQL `pg_trgm` GIN index on `Product(name, description)` so `ILIKE` / `contains` queries on `/shop` stay sub-10ms.
- **Connection Pooling:** Continue using Neon's `-pooler` endpoint in `DATABASE_URL` for serverless Vercel functions to avoid connection exhaustion.

## 5. Conversion & Retention Features
- **Automated Low-Stock Admin Alerts:** Email the admin when any confirmed order drops a product below `LOW_STOCK_THRESHOLD` (5 units).
- **Back-in-Stock Notifications:** Allow shoppers to subscribe on sold-out product pages (`stockQty === 0`) and notify them automatically when admin restocks.
- **Abandoned Cart / Checkout Recovery:** Trigger a reminder email if a signed-in shopper starts checkout without placing an order within 24 hours.
- **Customer Loyalty Tiers:** Leverage the new `targetMode: "orders_gt"` coupon segment to reward repeat buyers (e.g., VIP 15% off after 3+ orders).
