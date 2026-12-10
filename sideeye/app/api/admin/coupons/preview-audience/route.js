import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../../lib/guards.js";
import { isAdminRole } from "../../../../../lib/roles.js";
import { prisma } from "../../../../../lib/prisma.js";

function parseEmailList(raw) {
  return String(raw ?? "")
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Live audience count preview for the unified Admin Coupon form.
 */
export async function POST(req) {
  const user = await getCurrentUser();
  if (!user || !isAdminRole(user.role)) {
    return NextResponse.json({ ok: false, error: "Forbidden." }, { status: 403 });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON." }, { status: 400 });
  }

  const targetMode = body?.targetMode || "all";
  const targetOrderCount = Number(body?.targetOrderCount);
  const targetGender = typeof body?.targetGender === "string" ? body.targetGender.toLowerCase() : null;
  const targetEmails = parseEmailList(body?.targetEmails);

  if (targetMode === "all") {
    const count = await prisma.user.count({ where: { isActive: true } });
    return NextResponse.json({ ok: true, count });
  }

  if (targetMode === "gender") {
    if (!targetGender || !["male", "female"].includes(targetGender)) {
      return NextResponse.json({ ok: true, count: 0 });
    }
    const count = await prisma.user.count({
      where: { isActive: true, gender: targetGender },
    });
    return NextResponse.json({ ok: true, count });
  }

  if (targetMode === "orders_lt" || targetMode === "orders_gt") {
    if (!Number.isInteger(targetOrderCount) || targetOrderCount < 0) {
      return NextResponse.json({ ok: true, count: 0 });
    }
    const users = await prisma.user.findMany({
      where: { isActive: true },
      select: {
        _count: {
          select: {
            orders: { where: { status: { notIn: ["cancelled", "refunded"] } } },
          },
        },
      },
    });
    const count = users.filter((u) =>
      targetMode === "orders_lt"
        ? u._count.orders < targetOrderCount
        : u._count.orders > targetOrderCount,
    ).length;
    return NextResponse.json({ ok: true, count });
  }

  if (targetMode === "users") {
    if (targetEmails.length === 0) {
      return NextResponse.json({ ok: true, count: 0 });
    }
    const count = await prisma.user.count({
      where: { isActive: true, email: { in: targetEmails } },
    });
    return NextResponse.json({ ok: true, count });
  }

  return NextResponse.json({ ok: true, count: 0 });
}
