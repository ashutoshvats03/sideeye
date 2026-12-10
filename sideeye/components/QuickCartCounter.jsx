"use client";

import { useSyncExternalStore } from "react";
import {
  addItem,
  CART_CHANGED_EVENT,
  readCart,
  removeItem,
  updateItem,
} from "../lib/cart-storage.js";

function subscribeCart(callback) {
  window.addEventListener(CART_CHANGED_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CART_CHANGED_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

/**
 * Inline `+` / `- [qty] +` cart counter for product cards so shoppers can
 * add or adjust quantities straight from `/shop` and `/` without opening
 * the product detail page.
 */
export default function QuickCartCounter({ slug, stockQty, name }) {
  const qty = useSyncExternalStore(
    subscribeCart,
    () => readCart().find((l) => l.slug === slug)?.qty ?? 0,
    () => 0,
  );

  if (!stockQty || stockQty <= 0) return null;

  if (qty === 0) {
    return (
      <button
        type="button"
        aria-label={`Add ${name} to bag`}
        onClick={() => addItem(slug, 1, { maxQty: stockQty })}
        className="inline-flex h-8 items-center gap-1 rounded-full bg-brand px-3 text-xs font-extrabold text-white transition hover:bg-brand-dark focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        <span>Add</span>
        <span aria-hidden="true" className="text-sm leading-none">
          +
        </span>
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label={`Quantity in bag for ${name}`}
      className="inline-flex h-8 items-center overflow-hidden rounded-full border-2 border-brand bg-white text-xs font-extrabold text-brand"
    >
      <button
        type="button"
        aria-label={`Remove one ${name}`}
        onClick={() => {
          if (qty <= 1) {
            removeItem(slug);
          } else {
            updateItem(slug, qty - 1, { maxQty: stockQty });
          }
        }}
        className="flex h-full w-7 items-center justify-center transition hover:bg-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
      >
        −
      </button>
      <span className="min-w-6 px-1 text-center text-neutral-900">{qty}</span>
      <button
        type="button"
        aria-label={`Add one more ${name}`}
        disabled={qty >= stockQty}
        onClick={() => addItem(slug, 1, { maxQty: stockQty })}
        className="flex h-full w-7 items-center justify-center transition hover:bg-surface disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
      >
        +
      </button>
    </div>
  );
}
