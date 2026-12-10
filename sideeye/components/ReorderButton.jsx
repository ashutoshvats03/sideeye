"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { addItem } from "../lib/cart-storage.js";

/**
 * Re-adds all still-available items from any past order (pending, confirmed,
 * delivered, cancelled, or refunded) back into the shopper's cart and
 * navigates to `/cart`.
 */
export default function ReorderButton({ items = [] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  const available = items.filter((it) => it && it.slug && (it.stockQty ?? 0) > 0);

  function handleReorder() {
    if (available.length === 0) {
      setNotice("Items from this order are currently out of stock.");
      return;
    }
    setNotice(null);
    setBusy(true);
    for (const item of available) {
      addItem(item.slug, item.qty || 1, { maxQty: item.stockQty || 99 });
    }
    router.push("/cart");
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={handleReorder}
        disabled={busy}
        className="rounded-xl border-2 border-neutral-900 bg-white px-4 py-2 text-sm font-bold text-neutral-900 transition hover:bg-neutral-900 hover:text-white disabled:opacity-50 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
      >
        {busy ? "Adding to bag…" : "Reorder"}
      </button>
      {notice && (
        <span role="status" className="text-xs font-semibold text-red-700">
          {notice}
        </span>
      )}
    </div>
  );
}
