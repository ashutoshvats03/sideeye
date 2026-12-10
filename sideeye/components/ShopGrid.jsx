"use client";

import { useState } from "react";
import ProductCard from "./ProductCard.jsx";

export default function ShopGrid({
  initialProducts,
  initialRatings,
  totalCount,
  pageSize,
  filters,
}) {
  const [products, setProducts] = useState(initialProducts);
  const [ratings, setRatings] = useState(initialRatings ?? {});
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);

  const hasMore = products.length < totalCount;

  async function loadMore() {
    if (loading || !hasMore) return;
    setLoading(true);
    try {
      const nextPage = page + 1;
      const qs = new URLSearchParams({
        page: String(nextPage),
        pageSize: String(pageSize),
      });
      if (filters.category) qs.set("category", filters.category);
      if (filters.vibe) qs.set("vibe", filters.vibe);
      if (filters.q) qs.set("q", filters.q);
      if (filters.sort) qs.set("sort", filters.sort);

      const res = await fetch(`/api/products?${qs.toString()}`);
      const data = await res.json();
      if (res.ok && data.ok && Array.isArray(data.products)) {
        setProducts((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...data.products.filter((p) => !seen.has(p.id))];
        });
        setRatings((prev) => ({ ...prev, ...(data.ratings ?? {}) }));
        setPage(nextPage);
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <ul
        className="grid grid-cols-2 gap-4 sm:gap-6 md:grid-cols-3 lg:grid-cols-4"
        aria-label="Products"
      >
        {products.map((product, idx) => (
          <li key={product.id} className="h-full">
            <ProductCard
              product={product}
              rating={ratings[product.id]}
              preload={idx < 4}
            />
          </li>
        ))}
      </ul>

      {hasMore ? (
        <div className="mt-10 flex flex-col items-center gap-2">
          <p className="text-xs text-neutral-500">
            Showing {products.length} of {totalCount} pieces
          </p>
          <button
            type="button"
            onClick={loadMore}
            disabled={loading}
            className="rounded-full border-2 border-neutral-900 bg-white px-7 py-2.5 text-sm font-bold text-neutral-900 transition hover:bg-neutral-900 hover:text-white disabled:opacity-50"
          >
            {loading ? "Loading…" : "Load more"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
