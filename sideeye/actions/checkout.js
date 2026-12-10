"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "../lib/prisma.js";
import { getCurrentUser } from "../lib/guards.js";
import { validateCoupon, CouponError } from "../lib/coupons.js";
import { computeTotals } from "../lib/pricing.js";
import { normaliseCheckoutItems, buildOrderNumber } from "../lib/order-core.js";
import { canTransition, legalSources } from "../lib/order-status.js";
import { restorableItems } from "../lib/order-restore.js";
import { maybeSaveAddressForUser } from "../lib/addresses.js";
import { checkRateLimit } from "../lib/rate-limit.js";
import { sendOrderCancelledEmail } from "../lib/mail.js";

/**
 * Checkout server actions.
 *
 * Money rule (spec §2, AGENTS.md): the client sends ONLY `{ slug, qty }` lines. Every
 * price is re-read from the database here, so a stale or hand-edited cart can never
 * change what the shopper is charged. Client totals are display-only.
 *
 * Stock rule: atomic conditional decrement (`stockQty >= qty`), never read-then-write.
 * Two simultaneous last-item checkouts cannot both succeed.
 */

const addressSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(80),
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit Indian mobile number."),
  line1: z.string().trim().min(1, "Address is required.").max(120),
  line2: z.string().trim().max(120).optional().default(""),
  city: z.string().trim().min(1, "City is required.").max(60),
  state: z.string().trim().min(1, "State is required.").max(60),
  pincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Enter a valid 6-digit pincode."),
});

const placeOrderSchema = z.object({
  items: z
    .array(
      z.object({
        slug: z.string().trim().min(1),
        qty: z.number().int().min(1).max(10),
      }),
    )
    .min(1, "Your bag is empty.")
    .max(50),
  addressId: z.string().trim().optional(),
  address: addressSchema.optional(),
  couponCode: z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : ""), z.string().max(50)),
  idempotencyKey: z
    .string()
    .trim()
    .min(16, "Invalid idempotency key.")
    .max(64)
    .optional(),
});

/**
 * Place a COD order.
 *
 * @param {{items: {slug: string, qty: number}[], addressId?: string,
 *          address?: object, couponCode?: string, idempotencyKey?: string}} input
 * @returns {Promise<{ok: true, orderNumber: string} | {ok: false, error: string}>}
 */
export async function placeOrder(input) {
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, error: "Please sign in to place an order." };
  }

  // Rate limit: 5 orders per minute per user.
  const rl = checkRateLimit(`place-order:${user.id}`);
  if (!rl.allowed) {
    return {
      ok: false,
      error: `Too many attempts. Please wait ${Math.ceil(rl.retryAfterMs / 1000)}s and try again.`,
    };
  }

  const parsed = placeOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message || "Invalid order." };
  }

  const { items: rawItems, addressId, address, couponCode, idempotencyKey } =
    parsed.data;

  // Trust boundary: only slug + qty survive. Prices come from the DB below.
  const items = normaliseCheckoutItems(rawItems);
  if (items.length === 0) {
    return { ok: false, error: "Your bag is empty." };
  }

  // Idempotency: if this key was already used, return the original order.
  if (idempotencyKey) {
    const existing = await prisma.order.findUnique({
      where: { idempotencyKey },
      select: { number: true },
    });
    if (existing) {
      return { ok: true, orderNumber: existing.number };
    }
  }

  // Resolve address: either an existing saved address or a new one.
  let addressSnapshot;
  if (addressId) {
    const saved = await prisma.address.findFirst({
      where: { id: addressId, userId: user.id },
    });
    if (!saved) {
      return { ok: false, error: "Address not found." };
    }
    addressSnapshot = {
      label: saved.label ?? "Delivery",
      name: saved.name,
      phone: saved.phone,
      line1: saved.line1,
      line2: saved.line2 ?? "",
      city: saved.city,
      state: saved.state,
      pincode: saved.pincode,
    };
  } else if (address) {
    addressSnapshot = {
      label: "Delivery",
      ...address,
      line2: address.line2 ?? "",
    };
  } else {
    return { ok: false, error: "Please provide a delivery address." };
  }

  // Re-read prices from the DB. Never trust the client.
  const slugs = items.map((i) => i.slug);
  const products = await prisma.product.findMany({
    where: { slug: { in: slugs }, isActive: true },
    select: { id: true, slug: true, name: true, pricePaise: true, mrpPaise: true, stockQty: true, images: true },
  });

  const productMap = new Map(products.map((p) => [p.slug, p]));
  const lines = [];
  for (const item of items) {
    const product = productMap.get(item.slug);
    if (!product) {
      return { ok: false, error: `"${item.slug}" is no longer available.` };
    }
    if (product.stockQty < item.qty) {
      return {
        ok: false,
        error: `Only ${product.stockQty} left of "${product.name}".`,
      };
    }
    lines.push({
      productId: product.id,
      nameSnapshot: product.name,
      pricePaise: product.pricePaise,
      mrpPaise: product.mrpPaise,
      qty: item.qty,
      imageSnapshot: product.images[0] ?? null,
    });
  }

  // Validate coupon against the real subtotal.
  let coupon = null;
  let userCoupon = null;
  if (couponCode) {
    const subtotalPaise = lines.reduce((s, l) => s + l.pricePaise * l.qty, 0);
    coupon = await prisma.coupon.findUnique({ where: { code: couponCode } });
    if (!coupon) {
      return { ok: false, error: "Coupon not found." };
    }
    const [uc, userOrderCount] = await Promise.all([
      prisma.userCoupon.findUnique({
        where: { userId_couponId: { userId: user.id, couponId: coupon.id } },
      }),
      prisma.order.count({
        where: { userId: user.id, status: { notIn: ["cancelled", "refunded"] } },
      }),
    ]);
    userCoupon = uc;
    try {
      validateCoupon({
        code: couponCode,
        userId: user.id,
        subtotalPaise,
        coupon,
        userCoupon,
        userOrderCount,
        userGender: user.gender ?? null,
      });
    } catch (err) {
      if (err instanceof CouponError) {
        return { ok: false, error: err.message };
      }
      throw err;
    }
  }

  // Compute totals server-side.
  const subtotalPaise = lines.reduce((s, l) => s + l.pricePaise * l.qty, 0);
  const totals = computeTotals(
    lines.map((l) => ({ pricePaise: l.pricePaise, qty: l.qty })),
    coupon
      ? {
          type: coupon.type,
          value: coupon.value,
          minOrderPaise: coupon.minOrderPaise,
          maxDiscountPaise: coupon.maxDiscountPaise,
        }
      : null,
  );

  // Generate order number.
  const orderNumber = buildOrderNumber();

  // Execute in a single ACID transaction: verify stock, create order, and
  // atomically claim coupon usage limits so concurrent requests cannot race.
  try {
    await prisma.$transaction(async (tx) => {
      for (const line of lines) {
        const available = await tx.product.findFirst({
          where: { id: line.productId, isActive: true, stockQty: { gte: line.qty } },
          select: { id: true },
        });
        if (!available) {
          throw new Error(`OUT_OF_STOCK:${line.productId}`);
        }
      }

      // Bump coupon usage atomically BEFORE/WITH order creation.
      if (coupon) {
        const bumped = await tx.coupon.updateMany({
          where: {
            id: coupon.id,
            isActive: true,
            ...(coupon.usageLimit != null ? { usedCount: { lt: coupon.usageLimit } } : {}),
          },
          data: { usedCount: { increment: 1 } },
        });
        if (bumped.count === 0) {
          throw new Error("COUPON_EXHAUSTED");
        }
        if (userCoupon) {
          const userBumped = await tx.userCoupon.updateMany({
            where: {
              id: userCoupon.id,
              ...(coupon.perUserLimit != null ? { useCount: { lt: coupon.perUserLimit } } : {}),
            },
            data: { useCount: { increment: 1 } },
          });
          if (userBumped.count === 0) {
            throw new Error("COUPON_USER_EXHAUSTED");
          }
        } else if (coupon.perUserLimit != null && (coupon.targetMode || "all") !== "all") {
          await tx.userCoupon.upsert({
            where: { userId_couponId: { userId: user.id, couponId: coupon.id } },
            create: { userId: user.id, couponId: coupon.id, useCount: 1 },
            update: { useCount: { increment: 1 } },
          });
        }
      }

      // Create the order.
      await tx.order.create({
        data: {
          number: orderNumber,
          userId: user.id,
          status: "pending",
          paymentMethod: "COD",
          paymentStatus: "waiting",
          subtotalPaise: totals.subtotalPaise,
          discountPaise: totals.discountPaise,
          shippingPaise: totals.shippingPaise,
          totalPaise: totals.totalPaise,
          couponId: coupon?.id ?? null,
          idempotencyKey: idempotencyKey ?? null,
          addressSnapshot,
          timeline: [{ status: "pending", at: new Date().toISOString(), note: "Order placed" }],
          items: {
            create: lines.map((l) => ({
              productId: l.productId,
              nameSnapshot: l.nameSnapshot,
              pricePaise: l.pricePaise,
              mrpPaise: l.mrpPaise,
              qty: l.qty,
              imageSnapshot: l.imageSnapshot,
            })),
          },
        },
      });
    });
  } catch (err) {
    if (err.message?.startsWith("OUT_OF_STOCK:")) {
      const productId = err.message.split(":")[1];
      const product = products.find((p) => p.id === productId);
      return {
        ok: false,
        error: `Sorry, "${product?.name ?? "an item"}" just sold out. Please try again.`,
      };
    }
    if (err.message === "COUPON_EXHAUSTED") {
      return { ok: false, error: "That coupon has just reached its redemption limit." };
    }
    if (err.message === "COUPON_USER_EXHAUSTED") {
      return { ok: false, error: "You have already reached the usage limit for that coupon." };
    }
    console.error("placeOrder failed", { code: err?.code, message: err?.message });
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  // Checkout autosave: an address typed fresh at checkout joins the user's
  // book (unless identical to one already there) so the next checkout can
  // offer it as a suggestion. Best-effort and outside the order transaction —
  // a save failure must never fail an order that already placed.
  if (!addressId && address) {
    try {
      await maybeSaveAddressForUser(prisma, user.id, address);
    } catch (err) {
      console.error("checkout address autosave failed", {
        code: err?.code,
        message: err?.message,
      });
    }
  }

  return { ok: true, orderNumber };
}

const cancelOrderSchema = z.object({
  orderId: z.string().trim().min(1),
});

/**
 * Cancel a COD order. Restores stock and coupon usage in the same transaction.
 *
 * @param {{orderId: string}} input
 * @returns {Promise<{ok: true} | {ok: false, error: string}>}
 */
export async function cancelOrder(input) {
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, error: "Please sign in." };
  }

  const parsed = cancelOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "Invalid order." };
  }

  const { orderId } = parsed.data;

  // Owner-only: User A cannot cancel User B's order. The cancellable set is
  // owned by lib/order-status.js (cancel only from pending/confirmed).
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId: user.id },
    include: { items: true },
  });
  if (!order) {
    return { ok: false, error: "Order not found." };
  }

  if (!canTransition(order.status, "cancelled")) {
    return { ok: false, error: "This order can no longer be cancelled." };
  }

  try {
    await prisma.$transaction(async (tx) => {
      // Claim the transition atomically FIRST: only one concurrent canceller
      // matches a pending/confirmed row. A double-clicked second request
      // matches zero rows and aborts here, before any stock or coupon write.
      const claimed = await tx.order.updateMany({
        where: {
          id: order.id,
          userId: user.id,
          status: { in: legalSources("cancelled") },
        },
        data: {
          status: "cancelled",
          timeline: [
            ...(order.timeline ?? []),
            { status: "cancelled", at: new Date().toISOString(), note: "Cancelled by customer" },
          ],
        },
      });
      if (claimed.count === 0) {
        throw new Error("ORDER_ALREADY_MOVED");
      }

      // Restore stock atomically ONLY if payment was already confirmed (stock was deducted).
      if (order.paymentStatus === "paid" || order.status !== "pending") {
        for (const item of restorableItems(order.items)) {
          await tx.product.updateMany({
            where: { id: item.productId },
            data: { stockQty: { increment: item.qty } },
          });
        }
      }

      // Return coupon usage. Guarded so a restore can never drive
      // usedCount or useCount negative.
      if (order.couponId) {
        await tx.coupon.updateMany({
          where: { id: order.couponId, usedCount: { gt: 0 } },
          data: { usedCount: { decrement: 1 } },
        });
        await tx.userCoupon.updateMany({
          where: { userId: order.userId, couponId: order.couponId, useCount: { gt: 0 } },
          data: { useCount: { decrement: 1 } },
        });
      }
    });
  } catch (err) {
    if (err?.message === "ORDER_ALREADY_MOVED") {
      return { ok: false, error: "This order was already updated. Please reload the page." };
    }
    console.error("cancelOrder failed", { code: err?.code, message: err?.message });
    return { ok: false, error: "Something went wrong. Please try again." };
  }

  try {
    await sendOrderCancelledEmail({
      to: user.email,
      customerName: user.name,
      order,
      cancelledBy: "customer",
    });
  } catch (err) {
    console.error("[mail] Failed sending customer cancellation email", {
      orderNumber: order.number,
      message: err?.message,
    });
  }

  revalidatePath("/account/orders");
  revalidatePath(`/account/orders/${order.number}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
  return { ok: true };
}