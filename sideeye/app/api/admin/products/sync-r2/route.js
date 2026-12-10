import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "../../../../../lib/guards.js";
import { isAdminRole } from "../../../../../lib/roles.js";
import { prisma } from "../../../../../lib/prisma.js";
import { listR2Keys, hasR2ImageForUrl, isR2Configured } from "../../../../../lib/storage.js";

const PRODUCT_SELECT = {
  id: true,
  name: true,
  slug: true,
  description: true,
  care: true,
  materials: true,
  pricePaise: true,
  mrpPaise: true,
  stockQty: true,
  images: true,
  categoryId: true,
  vibes: true,
  tags: true,
  isActive: true,
  category: { select: { name: true } },
};

/**
 * Sync `Product.isActive` with actual Cloudflare R2 object presence:
 * - Products whose images are all in R2 -> `isActive: true`
 * - Products missing any image in R2 -> `isActive: false` (hidden on storefront)
 */
export async function POST() {
  const user = await getCurrentUser();
  if (!user || !isAdminRole(user.role)) {
    return NextResponse.json({ ok: false, error: "Forbidden." }, { status: 403 });
  }

  if (!isR2Configured()) {
    return NextResponse.json(
      { ok: false, error: "Cloudflare R2 is not configured in .env." },
      { status: 400 },
    );
  }

  try {
    const [r2Keys, allProducts] = await Promise.all([
      listR2Keys(),
      prisma.product.findMany({
        select: { id: true, images: true, pricePaise: true, stockQty: true, isActive: true },
      }),
    ]);

    const toShowIds = [];
    const toHideIds = [];

    for (const p of allProducts) {
      const imgs = Array.isArray(p.images) ? p.images : [];
      const hasAllImages =
        imgs.length > 0 &&
        imgs.every((url) => {
          if (typeof url !== "string") return false;
          // Keep static local brand assets active if ever referenced directly
          if (url.startsWith("/brand/")) return true;
          return hasR2ImageForUrl(url, r2Keys);
        });

      const shouldBeActive = hasAllImages && p.pricePaise > 0 && p.stockQty > 0;

      if (shouldBeActive && !p.isActive) {
        toShowIds.push(p.id);
      } else if (!shouldBeActive && p.isActive) {
        toHideIds.push(p.id);
      }
    }

    if (toShowIds.length > 0) {
      await prisma.product.updateMany({
        where: { id: { in: toShowIds } },
        data: { isActive: true },
      });
    }
    if (toHideIds.length > 0) {
      await prisma.product.updateMany({
        where: { id: { in: toHideIds } },
        data: { isActive: false },
      });
    }

    revalidatePath("/admin/products");
    revalidatePath("/shop");
    revalidatePath("/");

    const products = await prisma.product.findMany({
      orderBy: { createdAt: "desc" },
      take: 20,
      select: PRODUCT_SELECT,
    });

    return NextResponse.json({
      ok: true,
      shownCount: toShowIds.length,
      hiddenCount: toHideIds.length,
      totalChecked: allProducts.length,
      products,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Failed to sync R2 visibility." },
      { status: 500 },
    );
  }
}

