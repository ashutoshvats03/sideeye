import { formatProductName } from "./catalog.js";
import { formatPaise } from "./money.js";

const LOST_STATUSES = new Set(["cancelled", "refunded"]);

/**
 * Compute category performance, profit/loss signals, top sellers, and
 * actionable recommendations from raw Prisma rows.
 */
export function buildAdminAnalytics({
  categories = [],
  products = [],
  orderItems = [],
  reviews = [],
  orders = [],
}) {
  const productById = new Map(products.map((p) => [p.id, p]));
  const categoryStats = new Map();

  for (const c of categories) {
    categoryStats.set(c.id, {
      id: c.id,
      name: c.name,
      slug: c.slug,
      activeProducts: 0,
      hiddenProducts: 0,
      totalStock: 0,
      unitsSold: 0,
      revenuePaise: 0,
      lostUnits: 0,
      lostRevenuePaise: 0,
      ratingSum: 0,
      ratingCount: 0,
    });
  }

  for (const p of products) {
    const cat = categoryStats.get(p.categoryId);
    if (!cat) continue;
    if (p.isActive) cat.activeProducts++;
    else cat.hiddenProducts++;
    cat.totalStock += p.stockQty || 0;
  }

  const productPerf = new Map();
  for (const p of products) {
    productPerf.set(p.id, {
      id: p.id,
      name: formatProductName(p.name),
      slug: p.slug,
      categoryId: p.categoryId,
      pricePaise: p.pricePaise,
      stockQty: p.stockQty,
      isActive: p.isActive,
      unitsSold: 0,
      revenuePaise: 0,
      lostUnits: 0,
      ratingSum: 0,
      ratingCount: 0,
    });
  }

  for (const item of orderItems) {
    const prod = item.productId ? productById.get(item.productId) : null;
    const status = item.order?.status || "pending";
    const isLost = LOST_STATUSES.has(status);
    const lineTotal = (item.pricePaise || 0) * (item.qty || 0);

    if (prod) {
      const cat = categoryStats.get(prod.categoryId);
      if (cat) {
        if (isLost) {
          cat.lostUnits += item.qty || 0;
          cat.lostRevenuePaise += lineTotal;
        } else {
          cat.unitsSold += item.qty || 0;
          cat.revenuePaise += lineTotal;
        }
      }

      const pp = productPerf.get(prod.id);
      if (pp) {
        if (isLost) {
          pp.lostUnits += item.qty || 0;
        } else {
          pp.unitsSold += item.qty || 0;
          pp.revenuePaise += lineTotal;
        }
      }
    }
  }

  for (const r of reviews) {
    const prod = productById.get(r.productId);
    if (!prod) continue;
    const cat = categoryStats.get(prod.categoryId);
    if (cat) {
      cat.ratingSum += r.rating || 0;
      cat.ratingCount++;
    }
    const pp = productPerf.get(prod.id);
    if (pp) {
      pp.ratingSum += r.rating || 0;
      pp.ratingCount++;
    }
  }

  const categoryRows = Array.from(categoryStats.values())
    .map((c) => {
      const avgRating = c.ratingCount > 0 ? Math.round((c.ratingSum / c.ratingCount) * 10) / 10 : null;
      const totalAttempts = c.unitsSold + c.lostUnits;
      const lossRatePct = totalAttempts > 0 ? Math.round((c.lostUnits / totalAttempts) * 100) : 0;

      let health = "Doing well";
      let healthTone = "good";
      if (c.unitsSold === 0 || lossRatePct >= 30 || (avgRating !== null && avgRating < 3.5)) {
        health = "Needs attention";
        healthTone = "bad";
      } else if (lossRatePct >= 15 || (avgRating !== null && avgRating < 4.0)) {
        health = "Watch";
        healthTone = "warn";
      }

      return {
        ...c,
        avgRating,
        lossRatePct,
        health,
        healthTone,
      };
    })
    .sort((a, b) => b.revenuePaise - a.revenuePaise || b.unitsSold - a.unitsSold);

  const allProductPerf = Array.from(productPerf.values()).map((p) => ({
    ...p,
    avgRating: p.ratingCount > 0 ? Math.round((p.ratingSum / p.ratingCount) * 10) / 10 : null,
  }));

  const topSelling = allProductPerf
    .filter((p) => p.unitsSold > 0)
    .sort((a, b) => b.revenuePaise - a.revenuePaise || b.unitsSold - a.unitsSold)
    .slice(0, 5);

  const lowRatedProducts = allProductPerf
    .filter((p) => p.avgRating !== null && p.avgRating < 3.5)
    .sort((a, b) => a.avgRating - b.avgRating)
    .slice(0, 5);

  const restockOpportunities = allProductPerf
    .filter((p) => p.isActive && p.stockQty <= 5 && (p.unitsSold > 0 || (p.avgRating ?? 0) >= 4))
    .sort((a, b) => b.unitsSold - a.unitsSold || a.stockQty - b.stockQty)
    .slice(0, 5);

  let confirmedRevenuePaise = 0;
  let unpaidPendingPaise = 0;
  let unpaidPendingCount = 0;
  let cancelledLossPaise = 0;
  let cancelledCount = 0;
  let totalDiscountPaise = 0;

  for (const o of orders) {
    if (LOST_STATUSES.has(o.status)) {
      cancelledLossPaise += o.totalPaise || 0;
      cancelledCount++;
    } else {
      totalDiscountPaise += o.discountPaise || 0;
      if (o.paymentStatus === "paid" || o.status !== "pending") {
        confirmedRevenuePaise += o.totalPaise || 0;
      } else {
        unpaidPendingPaise += o.totalPaise || 0;
        unpaidPendingCount++;
      }
    }
  }

  const cancellationRatePct =
    orders.length > 0 ? Math.round((cancelledCount / orders.length) * 100) : 0;

  const recommendations = [];
  if (unpaidPendingCount > 0) {
    recommendations.push(
      `Follow up on ${unpaidPendingCount} unpaid WhatsApp order(s) worth ${formatPaise(unpaidPendingPaise)} to convert pending demand into confirmed revenue.`,
    );
  }
  if (restockOpportunities.length > 0) {
    recommendations.push(
      `Restock ${restockOpportunities.length} high-demand/high-rated piece(s) (e.g. ${restockOpportunities[0].name}) before they sell out.`,
    );
  }
  if (lowRatedProducts.length > 0) {
    recommendations.push(
      `Inspect ${lowRatedProducts.length} low-rated product(s) (< 3.5★, starting with ${lowRatedProducts[0].name}) to cut future cancellations and refunds.`,
    );
  }
  const laggingCats = categoryRows.filter((c) => c.unitsSold === 0 && c.activeProducts > 0);
  if (laggingCats.length > 0) {
    recommendations.push(
      `Categories with 0 sales (${laggingCats.map((c) => c.name).join(", ")}): feature them on the home drop or test a bundle/coupon.`,
    );
  }
  if (cancellationRatePct >= 15) {
    recommendations.push(
      `Cancellation rate is ${cancellationRatePct}% (${formatPaise(cancelledLossPaise)} lost) — review sizing/material notes on frequently cancelled items.`,
    );
  }

  return {
    summary: {
      confirmedRevenuePaise,
      unpaidPendingPaise,
      unpaidPendingCount,
      cancelledLossPaise,
      cancelledCount,
      cancellationRatePct,
      totalDiscountPaise,
    },
    categoryRows,
    topSelling,
    lowRatedProducts,
    restockOpportunities,
    recommendations,
  };
}
