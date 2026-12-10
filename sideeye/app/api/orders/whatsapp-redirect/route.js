import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../lib/guards.js";
import { prisma } from "../../../../lib/prisma.js";
import { REMINDER_DELAY_MS, sendReminderIfDue } from "../../../../lib/payment-reminders.js";

/**
 * Records the exact timestamp when the customer was redirected to WhatsApp
 * and schedules a 10-minute unpaid payment reminder email if admin hasn't
 * confirmed payment by then.
 */
export async function POST(req) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON." }, { status: 400 });
  }

  const orderNumber = typeof body?.orderNumber === "string" ? body.orderNumber.trim() : "";
  if (!orderNumber) {
    return NextResponse.json({ ok: false, error: "Order number is required." }, { status: 400 });
  }

  const order = await prisma.order.findFirst({
    where: { number: orderNumber, userId: user.id },
    select: { id: true, status: true, paymentStatus: true, whatsappRedirectedAt: true },
  });
  if (!order) {
    return NextResponse.json({ ok: false, error: "Order not found." }, { status: 404 });
  }

  if (
    !order.whatsappRedirectedAt &&
    order.status === "pending" &&
    ["waiting", "pending"].includes(order.paymentStatus)
  ) {
    await prisma.order.update({
      where: { id: order.id },
      data: { whatsappRedirectedAt: new Date() },
    });

    const timer = setTimeout(() => {
      sendReminderIfDue(order.id).catch((err) => {
        console.error("[payment-reminder] timer failed", { orderId: order.id, message: err?.message });
      });
    }, REMINDER_DELAY_MS + 1000);
    if (typeof timer.unref === "function") timer.unref();
  }

  return NextResponse.json({ ok: true });
}
