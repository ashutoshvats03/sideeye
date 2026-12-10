import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { requireUser } from "../../lib/guards.js";
import { parseCartCookie, CART_COOKIE_KEY } from "../../lib/cart.js";
import { buildCartLines } from "../../lib/cart-lines.js";
import { computeTotals } from "../../lib/pricing.js";
import { prisma } from "../../lib/prisma.js";
import { placeOrder } from "../../actions/checkout.js";
import CheckoutForm from "./CheckoutForm.jsx";

export const dynamic = "force-dynamic";

export default async function CheckoutPage() {
  const user = await requireUser("/checkout");
  // The cart lives in the browser (localStorage), which the server cannot see.
  // cart-storage mirrors it into a plain slugs-and-quantities cookie on every
  // mutation; that mirror is the server's only view of the cart. Prices and stock
  // are still re-read from the database below, so a tampered cookie cannot change
  // what the shopper is charged.
  const cookieStore = await cookies();
  const cart = parseCartCookie(cookieStore.get(CART_COOKIE_KEY)?.value);
  const { lines: cartLines } = await buildCartLines(cart);

  if (cartLines.length === 0) {
    redirect("/cart");
  }

  // buildCartLines returns `{ product, qty }` pairs; the summary, the totals and
  // CheckoutForm all expect flat lines (`slug`, `name`, `pricePaise`, `qty`).
  const lines = cartLines.map(({ product, qty }) => ({ ...product, qty }));

  const totals = computeTotals(
    lines.map((l) => ({ pricePaise: l.pricePaise, qty: l.qty })),
    null,
  );

  const seenSlugs = [...new Set(cart.map((c) => c.slug))];
  const categoryIds = [...new Set(lines.map((l) => l.categoryId).filter(Boolean))];

  // Fetch saved addresses and "Complete the look" suggestions in parallel (1 query each).
  const [savedAddressRows, suggestions] = await Promise.all([
    prisma.address.findMany({
      where: { userId: user.id },
      orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        label: true,
        name: true,
        phone: true,
        line1: true,
        line2: true,
        city: true,
        state: true,
        pincode: true,
        isDefault: true,
      },
    }),
    categoryIds.length > 0
      ? prisma.product.findMany({
          where: {
            categoryId: { in: categoryIds },
            isActive: true,
            stockQty: { gt: 0 },
            slug: { notIn: seenSlugs },
          },
          select: { slug: true, name: true, pricePaise: true, images: true },
          take: 4,
        })
      : Promise.resolve([]),
  ]);
  const savedAddresses = savedAddressRows.map((a) => ({ ...a }));

  const whatsappNumber = (
    process.env.NEXT_PUBLIC_WHATSAPP_NUMBER ||
    process.env.WHATSAPP_NUMBER ||
    ""
  ).replace(/\D/g, "");

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <h1 className="font-display text-3xl font-bold">Checkout</h1>
      <p className="mt-2 text-neutral-600">
        Place your order and complete payment directly with us on WhatsApp.
      </p>

      <CheckoutForm
        lines={lines}
        totals={totals}
        suggestions={suggestions}
        user={user}
        placeOrder={placeOrder}
        savedAddresses={savedAddresses}
        whatsappNumber={whatsappNumber}
      />
    </div>
  );
}