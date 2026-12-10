import { prisma } from "./prisma.js";
import { formatPaise } from "./money.js";
import { formatProductName } from "./catalog.js";
import { sendPaymentReminderEmail } from "./mail.js";

export const REMINDER_DELAY_MS = 2 * 60 * 1000;

export function getWhatsAppNumber() {
  return (
    process.env.NEXT_PUBLIC_WHATSAPP_NUMBER ||
    process.env.WHATSAPP_NUMBER ||
    ""
  ).replace(/\D/g, "");
}

export function buildOrderWhatsAppUrl({
  orderNumber,
  totalPaise,
  items = [],
  customerName = "",
}) {
  const itemLines = items
    .map((it) => `• ${formatProductName(it.nameSnapshot || it.name)} × ${it.qty}`)
    .join("\n");
  const message = [
    `Hi SideEye! I want to complete payment for order *${orderNumber}* (*${formatPaise(totalPaise)}*).`,
    customerName ? `Name: ${customerName}` : null,
    itemLines ? `\nItems:\n${itemLines}` : null,
    "",
    "Please share the payment details.",
  ]
    .filter((line) => line !== null)
    .join("\n");

  const params = new URLSearchParams();
  const phone = getWhatsAppNumber();
  if (phone) params.set("phone", phone);
  params.set("text", message);
  return `https://api.whatsapp.com/send?${params.toString()}`;
}

/**
 * Send a reminder email for a single order if it is still pending/unpaid and
 * has not already received a reminder. Claims `paymentReminderSentAt` atomically
 * so concurrent timers/sweeps cannot double-send.
 */
export async function sendReminderIfDue(orderId) {
  const cutoff = new Date(Date.now() - REMINDER_DELAY_MS);
  const claimed = await prisma.order.updateMany({
    where: {
      id: orderId,
      status: "pending",
      paymentStatus: { in: ["waiting", "pending"] },
      paymentReminderSentAt: null,
      whatsappRedirectedAt: { lte: cutoff },
    },
    data: { paymentReminderSentAt: new Date() },
  });

  if (claimed.count === 0) return { sent: false, skipped: true };

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      user: { select: { email: true, name: true } },
      items: true,
    },
  });
  if (!order) return { sent: false, skipped: true };

  const whatsappUrl = buildOrderWhatsAppUrl({
    orderNumber: order.number,
    totalPaise: order.totalPaise,
    items: order.items,
    customerName: order.user?.name || "",
  });

  try {
    return await sendPaymentReminderEmail({
      to: order.user?.email,
      customerName: order.user?.name,
      order,
      whatsappUrl,
    });
  } catch (err) {
    console.error("[mail] Failed sending payment reminder", {
      orderNumber: order.number,
      message: err?.message,
    });
    return { sent: false, error: err?.message };
  }
}

/**
 * Sweep all due pending orders (10+ minutes since WhatsApp redirect, still unpaid).
 */
export async function processDuePaymentReminders() {
  const cutoff = new Date(Date.now() - REMINDER_DELAY_MS);
  const due = await prisma.order.findMany({
    where: {
      status: "pending",
      paymentStatus: { in: ["waiting", "pending"] },
      paymentReminderSentAt: null,
      whatsappRedirectedAt: { lte: cutoff },
    },
    select: { id: true },
    take: 50,
  });

  let sentCount = 0;
  for (const row of due) {
    const res = await sendReminderIfDue(row.id);
    if (res?.sent) sentCount++;
  }
  return { checked: due.length, sentCount };
}
