import Link from "next/link";
import { requireAdmin } from "../../../lib/guards.js";
import { prisma } from "../../../lib/prisma.js";
import AdminNav from "../nav.jsx";
import ProductManager from "./manager.jsx";

export const metadata = {
  title: "Admin products — SideEye",
};

const ADMIN_PAGE_SIZE = 20;

export default async function AdminProductsPage({ searchParams }) {
  await requireAdmin();

  const params = await searchParams;
  const page = Math.max(1, Number.parseInt(params?.page ?? "1", 10) || 1);

  const [products, totalProducts, categories] = await Promise.all([
    prisma.product.findMany({
      orderBy: { updatedAt: "desc" },
      skip: (page - 1) * ADMIN_PAGE_SIZE,
      take: ADMIN_PAGE_SIZE,
      select: {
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
      },
    }),
    prisma.product.count(),
    prisma.category.findMany({
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true, slug: true },
    }),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalProducts / ADMIN_PAGE_SIZE));

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
      <h1 className="font-display text-3xl font-extrabold tracking-tight">Products</h1>
      <AdminNav current="/admin/products" />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-neutral-600">
        <p>
          {totalProducts} product(s) · page {page} of {totalPages} · {categories.length}{" "}
          categor(ies). Prices are in rupees below and stored as integer paise.
        </p>
        {totalPages > 1 && (
          <div className="flex items-center gap-2 text-xs font-bold">
            {page > 1 && (
              <Link
                href={`/admin/products?page=${page - 1}`}
                className="rounded-full border border-neutral-300 px-3 py-1 hover:bg-neutral-100"
              >
                Prev
              </Link>
            )}
            {page < totalPages && (
              <Link
                href={`/admin/products?page=${page + 1}`}
                className="rounded-full border border-neutral-300 px-3 py-1 hover:bg-neutral-100"
              >
                Next
              </Link>
            )}
          </div>
        )}
      </div>
      <ProductManager key={page} initialProducts={products} categories={categories} />
    </div>
  );
}
