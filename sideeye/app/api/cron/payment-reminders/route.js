import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../lib/guards.js";
import { isAdminRole } from "../../../../lib/roles.js";
import { processDuePaymentReminders } from "../../../../lib/payment-reminders.js";

async function handleSweep(req) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers.get("authorization") || "";
  const hasValidCronSecret = cronSecret && authHeader === `Bearer ${cronSecret}`;

  if (!hasValidCronSecret) {
    const user = await getCurrentUser();
    if (!user || !isAdminRole(user.role)) {
      return NextResponse.json({ ok: false, error: "Forbidden." }, { status: 403 });
    }
  }

  const result = await processDuePaymentReminders();
  return NextResponse.json({ ok: true, ...result });
}

export async function GET(req) {
  return handleSweep(req);
}

export async function POST(req) {
  return handleSweep(req);
}
