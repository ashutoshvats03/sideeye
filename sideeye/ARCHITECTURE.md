# SideEye — Architecture & Deployment Guide

**Tagline:** *Worth the second look.*  
**Stack:** Next.js 16 (App Router, JavaScript), Bun, Tailwind CSS, Prisma 7 (`@prisma/adapter-pg`), PostgreSQL (Neon), Auth.js (Google OAuth), Cloudflare R2 (`@aws-sdk/client-s3` + `sharp`), ExcelJS, Nodemailer.

---

## 1. Core Architecture & Business Rules

### Money & Pricing (`lib/money.js`, `lib/pricing.js`)
- All prices, discounts, and totals are stored and computed in **integer paise** (never floats).
- Shipping: flat **₹49 (4900 paise)**, free above **₹999 (99900 paise)**.
- Server actions (`actions/checkout.js`) re-read product prices from Postgres; client-supplied totals are display-only.

### Cart & Checkout (`lib/cart.js`, `lib/cart-storage.js`, `actions/checkout.js`)
- Cart persists in `localStorage` (`sideeye.cart.v1`) and mirrors `{ slug, qty }` into a cookie (`CART_COOKIE_KEY`) for SSR `/checkout`.
- Inline **Add + / − [qty] +** quick counter on product cards (`components/QuickCartCounter.jsx`).
- Checkout runs inside an **ACID `prisma.$transaction`**:
  - Verifies live `stockQty >= qty`.
  - Atomically claims `Coupon.usedCount` (`usedCount < usageLimit`) and `UserCoupon.useCount` (`useCount < perUserLimit`).
  - Creates `Order` with `status: "pending"`, `paymentStatus: "waiting"`, and `idempotencyKey`.
- **Stock reservation rule**: Stock is **not** decremented on order placement; it is atomically decremented only when the admin confirms payment (`pending → confirmed`, `paymentStatus: "paid"`).

### WhatsApp Payment & Automated Emails (`lib/mail.js`, `lib/payment-reminders.js`)
- On order placement, checkout opens a branded modal and redirects to WhatsApp (`https://api.whatsapp.com/send`), clears the cart, and records `Order.whatsappRedirectedAt`.
- **10-minute reminder**: If payment is still `waiting` 10 minutes after redirect, `sendReminderIfDue` emails the customer with a direct WhatsApp payment link (`/api/cron/payment-reminders`).
- **Confirmation & cancellation**: Admin payment confirmation emails the order receipt; customer or admin cancellation restores coupon usage (and stock if already paid) and sends a cancellation email.

### Catalogue, Images & R2 CDN (`lib/storage.js`, `lib/images.js`, `lib/bulk-products.js`)
- All product photos (`phtotoshoot/`), banners (`banner/`), and brand assets (`assets/`) live in Cloudflare R2 with `Cache-Control: public, max-age=31536000, immutable`.
- Uploads are converted with `sharp` to `_thumb.webp` (500px) and `_full.webp` (1400px).
- Bulk Excel import (`/admin/products`) supports Excel + images (4-way concurrent queue) or Excel-only (auto-hides products with `isActive: false` until price > 0, stock > 0, and R2 images exist).
- Display names automatically strip internal `Category-NNN-` SKU prefixes (`formatProductName` in `lib/catalog.js`).

### Admin Portal (`/admin`)
- **Dashboard (`/admin`)**: KPIs, Profit & Loss signals, Category Performance table (units sold, revenue, avg rating, loss rate, health badge), Top Sellers, Restock Alerts, Low-Rated Alerts (`lib/admin-analytics.js`).
- **Products (`/admin/products`)**: Interactive image preview & editor modal (zoom, pan, rotate, 1:1 crop, replace) + Bulk Excel uploader + R2 visibility sync.
- **Coupons (`/admin/coupons`)**: Unified create/edit + audience targeting (`all`, `orders_lt`, `orders_gt`, `gender`, `users`) with live matched-user count preview (`/api/admin/coupons/preview-audience`).
- **Orders (`/admin/orders`)**: Payment confirmation (`Confirm Payment`), status transitions (`lib/order-status.js`), and stock/coupon restoration.

---

## 2. Environment Variables (`.env` / Vercel)

```env
DATABASE_URL="postgresql://..."
AUTH_SECRET="..."
AUTH_URL="https://your-domain.vercel.app"
GOOGLE_CLIENT_ID="..."
GOOGLE_CLIENT_SECRET="..."
ADMIN_EMAIL="owner@example.com"

R2_ACCOUNT_ID="..."
R2_ACCESS_KEY_ID="..."
R2_SECRET_ACCESS_KEY="..."
R2_BUCKET_NAME="sideeye"
R2_PUBLIC_DOMAIN="https://your-r2-domain.r2.dev"
NEXT_PUBLIC_R2_PUBLIC_DOMAIN="https://your-r2-domain.r2.dev"

WHATSAPP_NUMBER="919876543210"
SMTP_HOST="smtp-relay.brevo.com"
SMTP_PORT="587"
SMTP_USER="..."
SMTP_PASS="..."
SMTP_FROM="SideEye <no-reply@sideeye.in>"
CRON_SECRET="..."
```

---

## 3. Verification & Release Commands

```bash
bun install
bunx prisma generate
bunx prisma db push
bun test
bun run lint
bunx next build --webpack
```
