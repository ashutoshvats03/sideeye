"use client";

import { startTransition, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { formatPaise } from "../../lib/money.js";
import { computeTotals } from "../../lib/pricing.js";
import { formatProductName } from "../../lib/catalog.js";
import { brandAssetUrl } from "../../lib/images.js";
import { addItem, removeItem, clearCart } from "../../lib/cart-storage.js";
import {
  DRAFT_KEY,
  parseDraft,
  isAddressStepComplete,
} from "../../lib/checkout-draft.js";

/** Read the persisted draft once (client-only; SSR has no localStorage). */
function loadDraft() {
  if (typeof window === "undefined") return null;
  try {
    return parseDraft(JSON.parse(window.localStorage.getItem(DRAFT_KEY)));
  } catch {
    return null;
  }
}

const LOGO_URL = brandAssetUrl("assets/logo.PNG");

function buildWhatsAppUrl({ whatsappNumber, orderNumber, totalPaise, lines, customerName }) {
  const itemLines = lines.map((l) => `• ${formatProductName(l.name)} × ${l.qty}`).join("\n");
  const message = [
    `Hi SideEye! I just placed order *${orderNumber}* for *${formatPaise(totalPaise)}*.`,
    customerName ? `Name: ${customerName}` : null,
    "",
    "Items:",
    itemLines,
    "",
    "Please share the payment details to complete my order.",
  ]
    .filter((line) => line !== null)
    .join("\n");

  const phone = String(
    whatsappNumber || process.env.NEXT_PUBLIC_WHATSAPP_NUMBER || "",
  ).replace(/\D/g, "");
  const encoded = encodeURIComponent(message);
  return phone
    ? `https://wa.me/${phone}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}

export default function CheckoutForm({
  lines,
  totals,
  suggestions,
  user,
  placeOrder,
  savedAddresses,
  whatsappNumber = "",
}) {
  const router = useRouter();
  const saved = Array.isArray(savedAddresses) ? savedAddresses : [];
  // Draft-first init: a shopper who leaves checkout for the cart (qty change)
  // and comes back sees the address they already typed.
  const [selectedId, setSelectedId] = useState(() => {
    const draft = loadDraft();
    if (draft && (draft.selectedId === "new" || saved.some((a) => a.id === draft.selectedId))) {
      return draft.selectedId;
    }
    return saved.length > 0 ? saved[0].id : "new";
  });
  const [address, setAddress] = useState(() => ({
    name: user.name ?? "",
    phone: "",
    line1: "",
    line2: "",
    city: "",
    state: "",
    pincode: "",
    ...(loadDraft()?.address ?? {}),
  }));
  const [couponCode, setCouponCode] = useState(() => loadDraft()?.couponCode ?? "");
  const [couponState, setCouponState] = useState(null);
  const [couponMessage, setCouponMessage] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(1);
  const [whatsappRedirect, setWhatsappRedirect] = useState(null);
  const [pinnedSuggestions, setPinnedSuggestions] = useState([]);
  const [optimisticOps, setOptimisticOps] = useState({});

  const effectiveLines = useMemo(() => {
    const base = lines.filter((l) => optimisticOps[l.slug]?.type !== "remove");
    for (const [slug, op] of Object.entries(optimisticOps)) {
      if (op.type === "add" && !base.some((l) => l.slug === slug)) {
        base.push({ ...op.item, qty: 1 });
      }
    }
    return base;
  }, [lines, optimisticOps]);

  const effectiveBaseTotals = useMemo(
    () =>
      Object.keys(optimisticOps).length === 0
        ? totals
        : computeTotals(
            effectiveLines.map((l) => ({ pricePaise: l.pricePaise, qty: l.qty })),
            null,
          ),
    [optimisticOps, totals, effectiveLines],
  );

  const appliedTotals = couponState?.totals ?? effectiveBaseTotals;
  const activeCouponCode = couponState?.code ?? null;

  // Re-evaluate an active coupon whenever cart lines change (e.g. adding "Complete the look" items).
  useEffect(() => {
    if (!activeCouponCode) return undefined;
    let cancelled = false;
    fetch("/api/coupon", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: activeCouponCode,
        items: effectiveLines.map((l) => ({ slug: l.slug, qty: l.qty })),
      }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data.ok) {
          setCouponState({ code: activeCouponCode, totals: data.totals });
          setCouponMessage(`Coupon applied: -${formatPaise(data.totals.discountPaise)}`);
        } else {
          setCouponState(null);
          setCouponMessage(data.error);
        }
      })
      .catch(() => {
        if (!cancelled) setCouponState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveLines, activeCouponCode]);

  function markWhatsAppRedirected(orderNumber) {
    clearCart();
    fetch("/api/orders/whatsapp-redirect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderNumber }),
      keepalive: true,
    }).catch(() => {});
  }

  useEffect(() => {
    if (!whatsappRedirect) return undefined;
    if (whatsappRedirect.seconds <= 0) {
      markWhatsAppRedirected(whatsappRedirect.orderNumber);
      window.location.assign(whatsappRedirect.url);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setWhatsappRedirect((prev) => (prev ? { ...prev, seconds: prev.seconds - 1 } : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [whatsappRedirect]);

  // Persist the draft on every change so navigating away never loses it.
  useEffect(() => {
    try {
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ selectedId, address, couponCode }));
    } catch {
      // Storage full or blocked — checkout still works, the draft just won't survive.
    }
  }, [selectedId, address, couponCode]);

  function goNext() {
    const checked = isAddressStepComplete(selectedId, address);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setError(null);
    setStep(2);
    window.scrollTo({ top: 0 });
  }

  function update(field) {
    return (e) => setAddress((a) => ({ ...a, [field]: e.target.value }));
  }

  async function applyCoupon(e) {
    e.preventDefault();
    setCouponMessage(null);
    if (!couponCode.trim()) return;
    const res = await fetch("/api/coupon", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: couponCode, items: effectiveLines.map((l) => ({ slug: l.slug, qty: l.qty })) }),
    });
    const data = await res.json();
    if (data.ok) {
      setCouponState({ code: couponCode.trim(), totals: data.totals });
      setCouponMessage(`Coupon applied: -${formatPaise(data.totals.discountPaise)}`);
    } else {
      setCouponState(null);
      setCouponMessage(data.error);
    }
  }

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const idempotencyKey =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    // Saved-address path sends ONLY the id — the server resolves it
    // owner-scoped and freezes it into addressSnapshot. The new-address path
    // sends the inline fields, which the server validates AND saves to the
    // address book (deduped) after the order succeeds.
    const payload =
      selectedId === "new"
        ? { address }
        : { addressId: selectedId };
    try {
      const result = await placeOrder({
        items: effectiveLines.map((l) => ({ slug: l.slug, qty: l.qty })),
        ...payload,
        couponCode: couponCode.trim(),
        idempotencyKey,
      });
      if (result?.ok) {
        try {
          window.localStorage.removeItem(DRAFT_KEY);
        } catch {
          // Harmless — a stale draft just preselects next time.
        }
        const selectedAddr =
          selectedId === "new" ? address : saved.find((a) => a.id === selectedId);
        const url = buildWhatsAppUrl({
          whatsappNumber,
          orderNumber: result.orderNumber,
          totalPaise: appliedTotals.totalPaise,
          lines: effectiveLines,
          customerName: selectedAddr?.name || user?.name || "",
        });
        setWhatsappRedirect({
          orderNumber: result.orderNumber,
          url,
          seconds: 3,
        });
      } else {
        setError(result?.error || "Could not place order. Please try again.");
      }
    } catch (err) {
      setError(err?.message || "Network error while placing order. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_380px]">
    <form onSubmit={submit} className="space-y-6">
      <ol aria-label="Checkout steps" className="flex gap-2 text-sm font-bold">
        <li className={step === 1 ? "text-neutral-900" : "text-neutral-400"}>1. Address</li>
        <li aria-hidden="true" className="text-neutral-300">→</li>
        <li className={step === 2 ? "text-neutral-900" : "text-neutral-400"}>2. Review &amp; buy</li>
      </ol>
      {step === 1 ? (
      <>
      <section aria-labelledby="address-heading">
        <h2 id="address-heading" className="font-display text-xl font-bold">
          Delivery address
        </h2>
        {saved.length > 0 && (
          <fieldset className="mt-4 space-y-3">
            <legend className="text-sm font-semibold text-neutral-600">
              Choose a saved address
            </legend>
            {saved.map((a) => (
              <label
                key={a.id}
                className={`flex cursor-pointer items-start gap-3 rounded-2xl border-2 px-4 py-3 ${
                  selectedId === a.id ? "border-neutral-900" : "border-neutral-200"
                }`}
              >
                <input
                  type="radio"
                  name="saved-address"
                  checked={selectedId === a.id}
                  onChange={() => setSelectedId(a.id)}
                  className="mt-1 h-5 w-5 accent-brand"
                />
                <span className="text-sm">
                  <span className="font-bold">
                    {a.label ? `${a.label} · ` : ""}
                    {a.name}
                  </span>
                  {a.isDefault && (
                    <span className="ml-2 rounded-full bg-brand/10 px-2 py-0.5 text-xs font-bold text-brand-dark">
                      Default
                    </span>
                  )}
                  <span className="mt-0.5 block text-neutral-600">
                    {a.line1}
                    {a.line2 ? `, ${a.line2}` : ""}, {a.city}, {a.state} — {a.pincode}
                  </span>
                  <span className="block text-neutral-600">{a.phone}</span>
                </span>
              </label>
            ))}
            <label
              className={`flex cursor-pointer items-center gap-3 rounded-2xl border-2 px-4 py-3 ${
                selectedId === "new" ? "border-neutral-900" : "border-neutral-200"
              }`}
            >
              <input
                type="radio"
                name="saved-address"
                checked={selectedId === "new"}
                onChange={() => setSelectedId("new")}
                className="h-5 w-5 accent-brand"
              />
              <span className="text-sm font-bold">Use a new address</span>
            </label>
          </fieldset>
        )}
        {selectedId === "new" && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="name" className="block text-sm font-semibold">
              Full name
            </label>
            <input
              id="name"
              value={address.name}
              onChange={update("name")}
              required
              className="mt-1 w-full rounded-xl border-2 border-neutral-300 px-4 py-3 focus:border-brand focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="phone" className="block text-sm font-semibold">
              Mobile number
            </label>
            <input
              id="phone"
              value={address.phone}
              onChange={update("phone")}
              required
              pattern="[6-9][0-9]{9}"
              title="10-digit Indian mobile number"
              placeholder="9876543210"
              className="mt-1 w-full rounded-xl border-2 border-neutral-300 px-4 py-3 focus:border-brand focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="line1" className="block text-sm font-semibold">
              Address line 1
            </label>
            <input
              id="line1"
              value={address.line1}
              onChange={update("line1")}
              required
              placeholder="Flat, house no., building, street"
              className="mt-1 w-full rounded-xl border-2 border-neutral-300 px-4 py-3 focus:border-brand focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="line2" className="block text-sm font-semibold">
              Address line 2 <span className="font-normal text-neutral-500">(optional)</span>
            </label>
            <input
              id="line2"
              value={address.line2}
              onChange={update("line2")}
              placeholder="Area, landmark"
              className="mt-1 w-full rounded-xl border-2 border-neutral-300 px-4 py-3 focus:border-brand focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="city" className="block text-sm font-semibold">
              City
            </label>
            <input
              id="city"
              value={address.city}
              onChange={update("city")}
              required
              className="mt-1 w-full rounded-xl border-2 border-neutral-300 px-4 py-3 focus:border-brand focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="state" className="block text-sm font-semibold">
              State
            </label>
            <input
              id="state"
              value={address.state}
              onChange={update("state")}
              required
              className="mt-1 w-full rounded-xl border-2 border-neutral-300 px-4 py-3 focus:border-brand focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="pincode" className="block text-sm font-semibold">
              Pincode
            </label>
            <input
              id="pincode"
              value={address.pincode}
              onChange={update("pincode")}
              required
              pattern="[0-9]{6}"
              title="6-digit pincode"
              className="mt-1 w-full rounded-xl border-2 border-neutral-300 px-4 py-3 focus:border-brand focus:outline-none"
            />
          </div>
        </div>
        )}
      </section>
      <button
        type="button"
        onClick={goNext}
        className="w-full rounded-2xl bg-neutral-900 px-6 py-4 text-lg font-bold text-white transition hover:bg-black focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
      >
        Review &amp; buy
      </button>
      </>
      ) : (
      <>
      <section aria-labelledby="payment-heading">
        <h2 id="payment-heading" className="font-display text-xl font-bold">
          Payment
        </h2>
        <div className="mt-4 space-y-3">
          <label className="flex items-center gap-3 rounded-2xl border-2 border-neutral-900 px-4 py-3">
            <input type="radio" name="payment" value="COD" defaultChecked className="h-5 w-5 accent-brand" />
            <span className="font-semibold">Cash on delivery</span>
          </label>
          <label className="flex items-center gap-3 rounded-2xl border-2 border-neutral-200 px-4 py-3 opacity-50">
            <input type="radio" name="payment" value="PREPAID" disabled className="h-5 w-5" />
            <span className="font-semibold">Prepaid (coming soon)</span>
          </label>
        </div>
      </section>

      <section aria-labelledby="coupon-heading">
        <h2 id="coupon-heading" className="font-display text-xl font-bold">
          Coupon
        </h2>
        <div className="mt-4 flex gap-3">
          <input
            value={couponCode}
            onChange={(e) => {
              setCouponCode(e.target.value);
              if (!e.target.value.trim()) {
                setCouponState(null);
                setCouponMessage(null);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") applyCoupon(e);
            }}
            placeholder="Enter code"
            className="flex-1 rounded-xl border-2 border-neutral-300 px-4 py-3 uppercase focus:border-brand focus:outline-none"
          />
          <button
            type="button"
            onClick={applyCoupon}
            className="rounded-xl border-2 border-neutral-900 px-6 py-3 font-bold transition hover:bg-neutral-900 hover:text-white focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
          >
            Apply
          </button>
        </div>
        {couponMessage && (
          <p role="status" className="mt-2 text-sm font-semibold text-brand-dark">
            {couponMessage}
          </p>
        )}
      </section>

      {(() => {
        const railSuggestions = [...pinnedSuggestions];
        for (const s of suggestions) {
          if (!railSuggestions.some((x) => x.slug === s.slug)) {
            railSuggestions.push(s);
          }
        }
        if (railSuggestions.length === 0) return null;
        return (
          <section aria-labelledby="suggestions-heading">
            <h2 id="suggestions-heading" className="font-display text-xl font-bold">
              Complete the look
            </h2>
            <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {railSuggestions.map((s) => {
                const inCart = effectiveLines.some((l) => l.slug === s.slug);
                return (
                  <li key={s.slug} className="rounded-2xl bg-surface p-3 ring-1 ring-neutral-200">
                    <p className="truncate text-sm font-semibold">
                      {formatProductName(s.name)}
                    </p>
                    <p className="text-sm text-neutral-600">{formatPaise(s.pricePaise)}</p>
                    <button
                      type="button"
                      onClick={() => {
                        if (inCart) {
                          setOptimisticOps((prev) => ({
                            ...prev,
                            [s.slug]: { type: "remove" },
                          }));
                          removeItem(s.slug);
                        } else {
                          setPinnedSuggestions((prev) =>
                            prev.some((x) => x.slug === s.slug) ? prev : [...prev, s],
                          );
                          setOptimisticOps((prev) => ({
                            ...prev,
                            [s.slug]: { type: "add", item: s },
                          }));
                          addItem(s.slug, 1, { maxQty: 99 });
                        }
                        startTransition(() => router.refresh());
                      }}
                      className={`mt-2 w-full rounded-lg border-2 border-brand py-1.5 text-sm font-bold transition focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red ${
                        inCart
                          ? "bg-white text-brand hover:bg-surface"
                          : "bg-brand text-white hover:bg-brand-dark"
                      }`}
                    >
                      {inCart ? "Remove" : "Add"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })()}

      {error && (
        <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">
          {error}
        </p>
      )}

      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => {
            setStep(1);
            window.scrollTo({ top: 0 });
          }}
          className="rounded-2xl border-2 border-neutral-900 px-6 py-4 text-lg font-bold transition hover:bg-neutral-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
        >
          ← Previous
        </button>
        <button
          type="submit"
          disabled={busy}
          className="flex-1 rounded-2xl bg-brand px-6 py-4 text-lg font-bold text-white transition hover:bg-brand-dark disabled:opacity-50 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
        >
          {busy ? "Placing order…" : `Place order · ${formatPaise(appliedTotals.totalPaise)}`}
        </button>
      </div>
      </>
      )}
      </form>
      <aside className="rounded-3xl bg-surface p-6 ring-1 ring-neutral-200 h-fit">
        <h2 className="font-display text-xl font-bold">Order summary</h2>
        <dl className="mt-4 space-y-3 text-sm">
          {effectiveLines.map((l) => (
            <div key={l.slug} className="flex justify-between">
              <dt>
                {formatProductName(l.name)} × {l.qty}
              </dt>
              <dd className="font-semibold">{formatPaise(l.pricePaise * l.qty)}</dd>
            </div>
          ))}
          <div className="flex justify-between border-t border-neutral-200 pt-3">
            <dt>Subtotal</dt>
            <dd className="font-semibold">{formatPaise(appliedTotals.subtotalPaise)}</dd>
          </div>
          {appliedTotals.discountPaise > 0 && (
            <div className="flex justify-between text-green-700">
              <dt>Discount</dt>
              <dd>-{formatPaise(appliedTotals.discountPaise)}</dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt>Shipping</dt>
            <dd className="font-semibold">
              {appliedTotals.shippingPaise === 0 ? "Free" : formatPaise(appliedTotals.shippingPaise)}
            </dd>
          </div>
          <div className="flex justify-between border-t border-neutral-200 pt-3 text-lg font-bold">
            <dt>Total</dt>
            <dd>{formatPaise(appliedTotals.totalPaise)}</dd>
          </div>
        </dl>
      </aside>

      {whatsappRedirect && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="whatsapp-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/60 p-4 backdrop-blur-sm"
        >
          <div className="relative w-full max-w-md rounded-3xl border border-border-brand bg-white p-6 text-center shadow-2xl sm:p-8">
            <button
              type="button"
              aria-label="Close and go to home page"
              onClick={() => {
                setWhatsappRedirect(null);
                router.push("/");
              }}
              className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 text-lg font-bold text-neutral-600 transition hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-red"
            >
              ×
            </button>
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-surface p-2 ring-1 ring-border-brand">
              <Image
                src={LOGO_URL}
                alt="SideEye"
                width={96}
                height={96}
                className="h-12 w-auto object-contain"
              />
            </div>

            <p className="mt-4 inline-block rounded-full bg-surface px-3 py-1 text-xs font-bold uppercase tracking-widest text-brand-dark ring-1 ring-border-brand">
              Order {whatsappRedirect.orderNumber} · {formatPaise(appliedTotals.totalPaise)}
            </p>

            <h2
              id="whatsapp-modal-title"
              className="mt-3 font-display text-2xl font-black text-neutral-900"
            >
              Completing your order on WhatsApp
            </h2>

            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
              We don&apos;t have a payment gateway yet, so we are redirecting you to our
              WhatsApp to complete your payment there. We are a new brand — thank you so
              much for supporting us!
            </p>

            <p className="mt-4 text-xs font-bold text-brand-red">
              {whatsappRedirect.seconds > 0
                ? `Redirecting to WhatsApp in ${whatsappRedirect.seconds}s…`
                : "Opening WhatsApp…"}
            </p>

            <div className="mt-5 flex flex-col gap-2.5">
              <a
                href={whatsappRedirect.url}
                onClick={() => markWhatsAppRedirected(whatsappRedirect.orderNumber)}
                className="inline-flex w-full items-center justify-center rounded-2xl bg-[#25D366] px-5 py-3.5 text-sm font-extrabold text-neutral-950 transition hover:brightness-95 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
              >
                Continue to WhatsApp
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}