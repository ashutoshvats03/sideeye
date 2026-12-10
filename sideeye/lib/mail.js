import nodemailer from "nodemailer";
import { formatPaise } from "./money.js";
import { formatProductName } from "./catalog.js";

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getBaseUrl() {
  return (
    process.env.AUTH_URL ||
    process.env.NEXTAUTH_URL ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");
}

function createTransporter() {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const port = Number(process.env.SMTP_PORT || 587);

  if (!host || !user || !pass) return null;

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
}

function getFromAddress() {
  return process.env.SMTP_FROM || process.env.SMTP_USER || "SideEye <no-reply@sideeye.in>";
}

/**
 * Send order & payment confirmation email after admin confirms payment.
 */
export async function sendPaymentConfirmedEmail({ to, customerName, order }) {
  if (!to) return { sent: false, reason: "Missing recipient email." };
  const transporter = createTransporter();
  if (!transporter) {
    console.warn("[mail] SMTP not configured; skipped payment confirmation email for", order.number);
    return { sent: false, reason: "SMTP not configured." };
  }

  const orderUrl = `${getBaseUrl()}/account/orders/${encodeURIComponent(order.number)}`;
  const items = Array.isArray(order.items) ? order.items : [];
  const addr = order.addressSnapshot && typeof order.addressSnapshot === "object" ? order.addressSnapshot : {};
  const addrLine = [addr.line1, addr.line2, addr.city, addr.state, addr.pincode]
    .filter(Boolean)
    .join(", ");

  const itemRowsHtml = items
    .map(
      (it) =>
        `<tr>
          <td style="padding:8px 0;border-bottom:1px solid #f0d5d7;">${escapeHtml(formatProductName(it.nameSnapshot))} &times; ${it.qty}</td>
          <td style="padding:8px 0;border-bottom:1px solid #f0d5d7;text-align:right;font-weight:700;">${escapeHtml(formatPaise(it.pricePaise * it.qty))}</td>
        </tr>`,
    )
    .join("");

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#171717;background:#ffffff;">
      <p style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#e63946;margin:0;">SideEye · Worth the second look</p>
      <h1 style="font-size:24px;margin:8px 0 4px;">Payment Confirmed!</h1>
      <p style="color:#525252;margin:0 0 20px;">Hi ${escapeHtml(customerName || addr.name || "there")}, we've confirmed your payment for order <strong>${escapeHtml(order.number)}</strong>.</p>

      <div style="background:#fff7f7;border:1px solid #f0d5d7;border-radius:16px;padding:16px;margin-bottom:20px;">
        <p style="margin:0 0 6px;font-size:13px;"><strong>Order ID:</strong> ${escapeHtml(order.number)}</p>
        <p style="margin:0 0 6px;font-size:13px;"><strong>Payment Status:</strong> Paid &amp; Confirmed</p>
        <p style="margin:0 0 6px;font-size:13px;"><strong>Total Paid:</strong> ${escapeHtml(formatPaise(order.totalPaise))}</p>
        ${addrLine ? `<p style="margin:0;font-size:13px;"><strong>Delivery To:</strong> ${escapeHtml(addrLine)}</p>` : ""}
      </div>

      <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px;">
        ${itemRowsHtml}
      </table>

      <a href="${escapeHtml(orderUrl)}" style="display:inline-block;background:#e63946;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 24px;border-radius:999px;font-size:14px;">
        View Order Details
      </a>
    </div>
  `;

  const text = [
    `Hi ${customerName || addr.name || "there"},`,
    ``,
    `Your payment for SideEye order ${order.number} (${formatPaise(order.totalPaise)}) has been confirmed!`,
    addrLine ? `Delivery address: ${addrLine}` : null,
    ``,
    `Items:`,
    ...items.map((it) => `- ${formatProductName(it.nameSnapshot)} x ${it.qty}: ${formatPaise(it.pricePaise * it.qty)}`),
    ``,
    `View your order: ${orderUrl}`,
  ]
    .filter((line) => line !== null)
    .join("\n");

  await transporter.sendMail({
    from: getFromAddress(),
    to,
    subject: `Order Confirmed · ${order.number} — SideEye`,
    text,
    html,
  });

  return { sent: true };
}

/**
 * Send 10-minute unpaid reminder email when admin hasn't confirmed payment yet.
 */
export async function sendPaymentReminderEmail({ to, customerName, order, whatsappUrl }) {
  if (!to) return { sent: false, reason: "Missing recipient email." };
  const transporter = createTransporter();
  if (!transporter) {
    console.warn("[mail] SMTP not configured; skipped payment reminder email for", order.number);
    return { sent: false, reason: "SMTP not configured." };
  }

  const orderUrl = `${getBaseUrl()}/account/orders/${encodeURIComponent(order.number)}`;
  const amount = formatPaise(order.totalPaise);

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#171717;background:#ffffff;">
      <p style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#e63946;margin:0;">SideEye · Worth the second look</p>
      <h1 style="font-size:22px;margin:8px 0 4px;">Complete payment for order ${escapeHtml(order.number)}</h1>
      <p style="color:#525252;margin:0 0 18px;">
        Hi ${escapeHtml(customerName || "there")}, we noticed your payment of <strong>${escapeHtml(amount)}</strong> for order <strong>${escapeHtml(order.number)}</strong> hasn't been confirmed yet.
      </p>
      <p style="color:#525252;margin:0 0 20px;font-size:14px;">
        Please complete your payment on WhatsApp so we can reserve your items and dispatch your order!
      </p>
      <div style="margin-bottom:20px;">
        <a href="${escapeHtml(whatsappUrl)}" style="display:inline-block;background:#25D366;color:#171717;text-decoration:none;font-weight:800;padding:12px 24px;border-radius:999px;font-size:14px;margin-right:8px;">
          Pay ${escapeHtml(amount)} on WhatsApp
        </a>
        <a href="${escapeHtml(orderUrl)}" style="display:inline-block;border:2px solid #171717;color:#171717;text-decoration:none;font-weight:700;padding:10px 20px;border-radius:999px;font-size:14px;">
          View Order
        </a>
      </div>
    </div>
  `;

  const text = [
    `Hi ${customerName || "there"},`,
    ``,
    `Your payment of ${amount} for SideEye order ${order.number} is still pending.`,
    `Please complete your payment on WhatsApp so we can confirm your order and reserve your pieces:`,
    whatsappUrl,
    ``,
    `View your order: ${orderUrl}`,
  ].join("\n");

  await transporter.sendMail({
    from: getFromAddress(),
    to,
    subject: `Action needed: Pay ${amount} for order ${order.number} — SideEye`,
    text,
    html,
  });

  return { sent: true };
}

/**
 * Send order cancellation email when cancelled by the user or by an admin.
 */
export async function sendOrderCancelledEmail({ to, customerName, order, cancelledBy = "customer" }) {
  if (!to) return { sent: false, reason: "Missing recipient email." };
  const transporter = createTransporter();
  if (!transporter) {
    console.warn("[mail] SMTP not configured; skipped cancellation email for", order.number);
    return { sent: false, reason: "SMTP not configured." };
  }

  const orderUrl = `${getBaseUrl()}/account/orders/${encodeURIComponent(order.number)}`;
  const items = Array.isArray(order.items) ? order.items : [];
  const wasPaid = order.paymentStatus === "paid";
  const reasonLine =
    cancelledBy === "admin"
      ? `Your SideEye order <strong>${escapeHtml(order.number)}</strong> has been cancelled by our team.`
      : `Your SideEye order <strong>${escapeHtml(order.number)}</strong> has been cancelled as requested.`;

  const itemRowsHtml = items
    .map(
      (it) =>
        `<tr>
          <td style="padding:8px 0;border-bottom:1px solid #f0d5d7;">${escapeHtml(formatProductName(it.nameSnapshot))} &times; ${it.qty}</td>
          <td style="padding:8px 0;border-bottom:1px solid #f0d5d7;text-align:right;font-weight:700;">${escapeHtml(formatPaise(it.pricePaise * it.qty))}</td>
        </tr>`,
    )
    .join("");

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#171717;background:#ffffff;">
      <p style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#e63946;margin:0;">SideEye · Worth the second look</p>
      <h1 style="font-size:24px;margin:8px 0 4px;">Order Cancelled</h1>
      <p style="color:#525252;margin:0 0 18px;">Hi ${escapeHtml(customerName || "there")}, ${reasonLine}</p>

      <div style="background:#fff7f7;border:1px solid #f0d5d7;border-radius:16px;padding:16px;margin-bottom:20px;">
        <p style="margin:0 0 6px;font-size:13px;"><strong>Order ID:</strong> ${escapeHtml(order.number)}</p>
        <p style="margin:0 0 6px;font-size:13px;"><strong>Order Total:</strong> ${escapeHtml(formatPaise(order.totalPaise))}</p>
        <p style="margin:0;font-size:13px;"><strong>Status:</strong> Cancelled${wasPaid ? " (Refund will be processed shortly)" : ""}</p>
      </div>

      ${items.length > 0 ? `<table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px;">${itemRowsHtml}</table>` : ""}

      <a href="${escapeHtml(orderUrl)}" style="display:inline-block;background:#171717;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 24px;border-radius:999px;font-size:14px;">
        View Order
      </a>
    </div>
  `;

  const text = [
    `Hi ${customerName || "there"},`,
    ``,
    cancelledBy === "admin"
      ? `Your SideEye order ${order.number} (${formatPaise(order.totalPaise)}) has been cancelled by our team.`
      : `Your SideEye order ${order.number} (${formatPaise(order.totalPaise)}) has been cancelled as requested.`,
    wasPaid ? "Since payment was already confirmed, our team will process your refund shortly." : null,
    ``,
    `View order: ${orderUrl}`,
  ]
    .filter((line) => line !== null)
    .join("\n");

  await transporter.sendMail({
    from: getFromAddress(),
    to,
    subject: `Order Cancelled · ${order.number} — SideEye`,
    text,
    html,
  });

  return { sent: true };
}
