"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { formatPaise } from "../../lib/money.js";
import { addItem } from "../../lib/cart-storage.js";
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

export default function CheckoutForm({ lines, totals, suggestions, user, placeOrder, savedAddresses }) {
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
  const [couponMessage, setCouponMessage] = useState(null);
  const [appliedTotals, setAppliedTotals] = useState(totals);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(1);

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
      body: JSON.stringify({ code: couponCode, items: lines.map((l) => ({ slug: l.slug, qty: l.qty })) }),
    });
    const data = await res.json();
    if (data.ok) {
      setCouponMessage(`Coupon applied: -${formatPaise(data.totals.discountPaise)}`);
      setAppliedTotals(data.totals);
    } else {
      setCouponMessage(data.error);
      setAppliedTotals(totals);
    }
  }

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const idempotencyKey = crypto.randomUUID();
    // Saved-address path sends ONLY the id — the server resolves it
    // owner-scoped and freezes it into addressSnapshot. The new-address path
    // sends the inline fields, which the server validates AND saves to the
    // address book (deduped) after the order succeeds.
    const payload =
      selectedId === "new"
        ? { address }
        : { addressId: selectedId };
    const result = await placeOrder({
      items: lines.map((l) => ({ slug: l.slug, qty: l.qty })),
      ...payload,
      couponCode: couponCode.trim(),
      idempotencyKey,
    });
    setBusy(false);
    if (result.ok) {
      try {
        window.localStorage.removeItem(DRAFT_KEY);
      } catch {
        // Harmless — a stale draft just preselects next time.
      }
      router.push(`/order-success?order=${result.orderNumber}`);
    } else {
      setError(result.error);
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
                setAppliedTotals(totals);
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

      {suggestions.length > 0 && (
        <section aria-labelledby="suggestions-heading">
          <h2 id="suggestions-heading" className="font-display text-xl font-bold">
            Complete the look
          </h2>
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {suggestions.map((s) => (
              <li key={s.slug} className="rounded-2xl bg-surface p-3 ring-1 ring-neutral-200">
                <p className="truncate text-sm font-semibold">{s.name}</p>
                <p className="text-sm text-neutral-600">{formatPaise(s.pricePaise)}</p>
                <button
                  type="button"
onClick={() => {
                  addItem(s.slug, 1, { maxQty: 99 });
                  router.refresh();
                }}
                  className="mt-2 w-full rounded-lg border-2 border-neutral-900 py-1.5 text-sm font-bold transition hover:bg-neutral-900 hover:text-white focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
                >
                  Add
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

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
       <a href={`upi://pay?pa=8936820933@superyes&pn=Ashutosh%${formatPaise(appliedTotals.totalPaise)}Vats&am=2&cu=INR`}>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 rounded-2xl bg-brand px-6 py-4 text-lg font-bold text-white transition hover:bg-brand-dark disabled:opacity-50 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-red"
                >
                  {busy ? "Placing order…" : `Place order with upi· ${formatPaise(appliedTotals.totalPaise)}`}
                </button>
              </a>
      </div>
      </>
      )}
      </form>
      <aside className="rounded-3xl bg-surface p-6 ring-1 ring-neutral-200 h-fit">
        <h2 className="font-display text-xl font-bold">Order summary</h2>
        <dl className="mt-4 space-y-3 text-sm">
          {lines.map((l) => (
            <div key={l.slug} className="flex justify-between">
              <dt>
                {l.name} × {l.qty}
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
    </div>
  );
}
