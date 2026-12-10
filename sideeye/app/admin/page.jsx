import Link from "next/link";
import { requireAdmin } from "../../lib/guards.js";
import { prisma } from "../../lib/prisma.js";
import { formatPaise } from "../../lib/money.js";
import { formatProductName } from "../../lib/catalog.js";
import { buildAdminAnalytics } from "../../lib/admin-analytics.js";
import AdminNav from "./nav.jsx";

export const metadata = {
  title: "Admin dashboard — SideEye",
};

/** Stock at or below this flags on the dashboard. */
export const LOW_STOCK_THRESHOLD = 5;

const TERMINAL_STATUSES = ["delivered", "cancelled", "refunded"];

export default async function AdminDashboardPage() {
  await requireAdmin();

  const [
    byStatus,
    collected,
    pending,
    lowStock,
    productCount,
    categories,
    allProducts,
    allOrders,
    allOrderItems,
    approvedReviews,
  ] = await Promise.all([
    prisma.order.groupBy({
      by: ["status"],
      _count: { _all: true },
      _sum: { totalPaise: true },
    }),
    prisma.order.aggregate({
      where: { paymentMethod: "COD", status: "delivered" },
      _sum: { totalPaise: true },
      _count: { _all: true },
    }),
    prisma.order.aggregate({
      where: {
        paymentMethod: "COD",
        status: { notIn: TERMINAL_STATUSES },
      },
      _sum: { totalPaise: true },
      _count: { _all: true },
    }),
    prisma.product.findMany({
      where: { stockQty: { lte: LOW_STOCK_THRESHOLD } },
      orderBy: { stockQty: "asc" },
      take: 20,
      select: { id: true, name: true, slug: true, stockQty: true, isActive: true },
    }),
    prisma.product.count(),
    prisma.category.findMany({
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true, slug: true },
    }),
    prisma.product.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        categoryId: true,
        pricePaise: true,
        stockQty: true,
        isActive: true,
      },
    }),
    prisma.order.findMany({
      select: {
        id: true,
        status: true,
        paymentStatus: true,
        totalPaise: true,
        discountPaise: true,
      },
    }),
    prisma.orderItem.findMany({
      select: {
        productId: true,
        qty: true,
        pricePaise: true,
        order: { select: { status: true } },
      },
    }),
    prisma.review.findMany({
      where: { isApproved: true },
      select: { productId: true, rating: true },
    }),
  ]);

  const ordered = [...byStatus].sort((a, b) => b._count._all - a._count._all);
  const analytics = buildAdminAnalytics({
    categories,
    products: allProducts,
    orderItems: allOrderItems,
    reviews: approvedReviews,
    orders: allOrders,
  });

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
      <h1 className="font-display text-3xl font-extrabold tracking-tight">Admin</h1>

      <AdminNav current="/admin" pager={false} />

      <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-neutral-200 p-4">
          <p className="text-sm text-neutral-600">COD collected</p>
          <p className="mt-1 text-2xl font-extrabold">
            {formatPaise(collected._sum.totalPaise ?? 0)}
          </p>
          <p className="mt-1 text-xs text-neutral-500">
            {collected._count._all} delivered order(s)
          </p>
        </div>
        <div className="rounded-2xl border border-neutral-200 p-4">
          <p className="text-sm text-neutral-600">COD pending</p>
          <p className="mt-1 text-2xl font-extrabold">
            {formatPaise(pending._sum.totalPaise ?? 0)}
          </p>
          <p className="mt-1 text-xs text-neutral-500">
            {pending._count._all} open order(s)
          </p>
        </div>
        <div className="rounded-2xl border border-neutral-200 p-4">
          <p className="text-sm text-neutral-600">Products</p>
          <p className="mt-1 text-2xl font-extrabold">{productCount}</p>
          <p className="mt-1 text-xs text-neutral-500">
            <Link href="/admin/products" className="underline">
              Manage catalogue
            </Link>
          </p>
        </div>
        <div className="rounded-2xl border border-neutral-200 p-4">
          <p className="text-sm text-neutral-600">Low stock (≤ {LOW_STOCK_THRESHOLD})</p>
          <p className="mt-1 text-2xl font-extrabold">{lowStock.length}</p>
          <p className="mt-1 text-xs text-neutral-500">Restock before they 404 sales</p>
        </div>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-2">
        <section aria-labelledby="orders-by-status">
          <h2 id="orders-by-status" className="font-display text-xl font-extrabold">
            Orders by status
          </h2>
          {ordered.length === 0 ? (
            <p className="mt-2 text-sm text-neutral-600">No orders yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-neutral-100 rounded-2xl border border-neutral-200">
              {ordered.map((row) => (
                <li
                  key={row.status}
                  className="flex items-center justify-between px-4 py-2.5 text-sm"
                >
                  <span className="font-bold capitalize">{row.status}</span>
                  <span className="text-neutral-600">
                    {row._count._all} · {formatPaise(row._sum.totalPaise ?? 0)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="low-stock">
          <h2 id="low-stock" className="font-display text-xl font-extrabold">
            Low stock
          </h2>
          {lowStock.length === 0 ? (
            <p className="mt-2 text-sm text-neutral-600">Everything is stocked up.</p>
          ) : (
            <ul className="mt-3 divide-y divide-neutral-100 rounded-2xl border border-neutral-200">
              {lowStock.map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between px-4 py-2.5 text-sm"
                >
                  <span>
                    <span className="font-bold">{formatProductName(p.name)}</span>{" "}
                    {!p.isActive && (
                      <span className="ml-1 rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-500">
                        hidden
                      </span>
                    )}
                  </span>
                  <span
                    className={
                      p.stockQty === 0
                        ? "font-extrabold text-red-700"
                        : "text-neutral-600"
                    }
                  >
                    {p.stockQty} left
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Profit & Loss Snapshot */}
      <section aria-labelledby="profit-loss-heading" className="mt-10">
        <h2 id="profit-loss-heading" className="font-display text-xl font-extrabold">
          Profit &amp; loss signals
        </h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-green-200 bg-green-50/50 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-green-800">
              Confirmed revenue
            </p>
            <p className="mt-1 text-2xl font-extrabold text-green-950">
              {formatPaise(analytics.summary.confirmedRevenuePaise)}
            </p>
            <p className="mt-1 text-xs text-green-800">Paid &amp; confirmed orders</p>
          </div>
          <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-amber-800">
              Unpaid WhatsApp pending
            </p>
            <p className="mt-1 text-2xl font-extrabold text-amber-950">
              {formatPaise(analytics.summary.unpaidPendingPaise)}
            </p>
            <p className="mt-1 text-xs text-amber-800">
              {analytics.summary.unpaidPendingCount} order(s) awaiting payment
            </p>
          </div>
          <div className="rounded-2xl border border-red-200 bg-red-50/50 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-red-800">
              Cancelled / refunded loss
            </p>
            <p className="mt-1 text-2xl font-extrabold text-red-950">
              {formatPaise(analytics.summary.cancelledLossPaise)}
            </p>
            <p className="mt-1 text-xs text-red-800">
              {analytics.summary.cancelledCount} order(s) · {analytics.summary.cancellationRatePct}% rate
            </p>
          </div>
          <div className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-neutral-600">
              Coupon discounts given
            </p>
            <p className="mt-1 text-2xl font-extrabold text-neutral-900">
              {formatPaise(analytics.summary.totalDiscountPaise)}
            </p>
            <p className="mt-1 text-xs text-neutral-600">Margin invested in promos</p>
          </div>
        </div>
      </section>

      {/* Actionable Recommendations */}
      {analytics.recommendations.length > 0 && (
        <section aria-labelledby="insights-heading" className="mt-8 rounded-2xl border border-neutral-200 bg-neutral-50/70 p-5">
          <h2 id="insights-heading" className="font-display text-lg font-extrabold">
            Recommended actions to grow profit &amp; cut losses
          </h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-neutral-800">
            {analytics.recommendations.map((rec, i) => (
              <li key={i}>{rec}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Category Performance */}
      <section aria-labelledby="category-perf-heading" className="mt-8">
        <h2 id="category-perf-heading" className="font-display text-xl font-extrabold">
          Category performance
        </h2>
        <div className="mt-3 overflow-x-auto rounded-2xl border border-neutral-200">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-neutral-200 bg-neutral-50 text-xs uppercase tracking-wide text-neutral-600">
              <tr>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Products</th>
                <th className="px-4 py-3">Units Sold</th>
                <th className="px-4 py-3">Revenue</th>
                <th className="px-4 py-3">Avg Rating</th>
                <th className="px-4 py-3">Lost (Cancel/Refund)</th>
                <th className="px-4 py-3">Health</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {analytics.categoryRows.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-3 font-bold">{c.name}</td>
                  <td className="px-4 py-3 text-neutral-600">
                    {c.activeProducts} live
                    {c.hiddenProducts > 0 ? ` · ${c.hiddenProducts} hidden` : ""}
                  </td>
                  <td className="px-4 py-3 font-semibold">{c.unitsSold}</td>
                  <td className="px-4 py-3 font-bold">{formatPaise(c.revenuePaise)}</td>
                  <td className="px-4 py-3">
                    {c.avgRating !== null ? (
                      <span className="font-semibold">
                        {c.avgRating} ★ <span className="text-xs text-neutral-500">({c.ratingCount})</span>
                      </span>
                    ) : (
                      <span className="text-neutral-400">No reviews</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-neutral-600">
                    {c.lostUnits > 0
                      ? `${c.lostUnits} (${formatPaise(c.lostRevenuePaise)})`
                      : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        c.healthTone === "good"
                          ? "bg-green-100 text-green-800"
                          : c.healthTone === "warn"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-red-100 text-red-800"
                      }`}
                    >
                      {c.health}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Top Sellers, Restock Opportunities, Low-Rated Alerts */}
      <div className="mt-8 grid gap-8 lg:grid-cols-3">
        <section aria-labelledby="top-sellers-heading">
          <h2 id="top-sellers-heading" className="font-display text-lg font-extrabold">
            Top selling products
          </h2>
          {analytics.topSelling.length === 0 ? (
            <p className="mt-2 text-sm text-neutral-600">No sales recorded yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-neutral-100 rounded-2xl border border-neutral-200 text-sm">
              {analytics.topSelling.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-bold">{p.name}</p>
                    <p className="text-xs text-neutral-500">
                      {p.unitsSold} sold{p.avgRating !== null ? ` · ${p.avgRating} ★` : ""}
                    </p>
                  </div>
                  <span className="shrink-0 font-extrabold">{formatPaise(p.revenuePaise)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="restock-heading">
          <h2 id="restock-heading" className="font-display text-lg font-extrabold">
            Restock high-demand items
          </h2>
          {analytics.restockOpportunities.length === 0 ? (
            <p className="mt-2 text-sm text-neutral-600">No urgent restocks needed.</p>
          ) : (
            <ul className="mt-3 divide-y divide-neutral-100 rounded-2xl border border-neutral-200 text-sm">
              {analytics.restockOpportunities.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-bold">{p.name}</p>
                    <p className="text-xs text-neutral-500">
                      {p.unitsSold} sold{p.avgRating !== null ? ` · ${p.avgRating} ★` : ""}
                    </p>
                  </div>
                  <span className="shrink-0 font-bold text-amber-700">{p.stockQty} left</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="low-rated-heading">
          <h2 id="low-rated-heading" className="font-display text-lg font-extrabold">
            Low-rated alerts (&lt; 3.5★)
          </h2>
          {analytics.lowRatedProducts.length === 0 ? (
            <p className="mt-2 text-sm text-neutral-600">No low-rated products right now.</p>
          ) : (
            <ul className="mt-3 divide-y divide-neutral-100 rounded-2xl border border-neutral-200 text-sm">
              {analytics.lowRatedProducts.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-bold">{p.name}</p>
                    <p className="text-xs text-neutral-500">{p.ratingCount} review(s)</p>
                  </div>
                  <span className="shrink-0 font-bold text-red-700">{p.avgRating} ★</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
