import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "../../../../../lib/guards.js";
import { isAdminRole } from "../../../../../lib/roles.js";
import { prisma } from "../../../../../lib/prisma.js";
import { parseExcelRows, buildBulkPreview } from "../../../../../lib/bulk-products.js";
import { validateProductInput } from "../../../../../lib/product-input.js";
import { saveImage, deleteImage } from "../../../../../lib/storage.js";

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

async function commitProductsAtomically(productPayloads) {
  const normalized = productPayloads.map((p) => ({
    ...p,
    // Never publish a product on the storefront without both a price and stock > 0.
    isActive: p.isActive && p.pricePaise > 0 && p.stockQty > 0,
  }));

  const slugs = normalized.map((p) => p.slug);
  const existing = await prisma.product.findMany({
    where: { slug: { in: slugs } },
    select: { slug: true },
  });
  const existingSet = new Set(existing.map((e) => e.slug));

  const toCreate = normalized.filter((p) => !existingSet.has(p.slug));
  const toUpdate = normalized.filter((p) => existingSet.has(p.slug));

  // Track the 1st product from each category in this upload batch to update Category.image
  const firstImageByCategory = new Map();
  for (const item of normalized) {
    if (!firstImageByCategory.has(item.categoryId) && item.images?.length > 0) {
      firstImageByCategory.set(item.categoryId, item.images[0]);
    }
  }

  const saved = await prisma.$transaction(
    async (tx) => {
      if (toCreate.length > 0) {
        await tx.product.createMany({ data: toCreate });
      }
      for (const item of toUpdate) {
        await tx.product.update({
          where: { slug: item.slug },
          data: item,
        });
      }
      for (const [categoryId, image] of firstImageByCategory.entries()) {
        await tx.category.update({
          where: { id: categoryId },
          data: { image },
        });
      }
      return tx.product.findMany({
        where: { slug: { in: slugs } },
        select: PRODUCT_SELECT,
      });
    },
    { maxWait: 10000, timeout: 30000 },
  );

  revalidatePath("/admin/products");
  revalidatePath("/shop");
  revalidatePath("/");

  return { saved, createdCount: toCreate.length, updatedCount: toUpdate.length };
}

export async function POST(req) {
  const user = await getCurrentUser();
  if (!user || !isAdminRole(user.role)) {
    return NextResponse.json({ ok: false, error: "Forbidden." }, { status: 403 });
  }

  const contentType = req.headers.get("content-type") || "";

  // Preferred path for large (1.5GB+) R2 batches: browser uploaded images directly
  // via presigned PUT URLs and posts only lightweight JSON product payloads here.
  if (contentType.includes("application/json")) {
    let body;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
    }

    const rawProducts = Array.isArray(body?.products) ? body.products : [];
    if (rawProducts.length === 0) {
      return NextResponse.json({ ok: false, error: "No products to import." }, { status: 400 });
    }

    const productPayloads = [];
    const seenSlugs = new Set();
    for (const item of rawProducts) {
      const checked = validateProductInput(item);
      if (!checked.ok) {
        return NextResponse.json(
          { ok: false, error: `${item?.name || "Product"}: ${checked.error}` },
          { status: 400 },
        );
      }
      if (seenSlugs.has(checked.data.slug)) {
        return NextResponse.json(
          { ok: false, error: `Duplicate slug "${checked.data.slug}" in batch.` },
          { status: 400 },
        );
      }
      seenSlugs.add(checked.data.slug);
      productPayloads.push(checked.data);
    }

    try {
      const { saved, createdCount, updatedCount } =
        await commitProductsAtomically(productPayloads);
      return NextResponse.json({
        ok: true,
        createdCount,
        updatedCount,
        totalCount: saved.length,
        products: saved,
      });
    } catch (err) {
      return NextResponse.json(
        { ok: false, error: err?.message || "Bulk import failed." },
        { status: 400 },
      );
    }
  }

  // Fallback FormData path (small batches / local disk dev without R2).
  let formData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid multipart form data." }, { status: 400 });
  }

  const excel = formData.get("excel");
  if (!excel || typeof excel.arrayBuffer !== "function") {
    return NextResponse.json({ ok: false, error: "Please select an .xlsx file." }, { status: 400 });
  }

  const skipInvalid = formData.get("skipInvalid") === "true";
  const imageFiles = formData
    .getAll("images")
    .filter((f) => f && typeof f.arrayBuffer === "function" && typeof f.name === "string");

  const fileByName = new Map();
  for (const f of imageFiles) {
    fileByName.set(f.name.trim().toLowerCase(), f);
  }

  const uploadedUrls = [];

  try {
    const excelBuffer = Buffer.from(await excel.arrayBuffer());
    const parsed = await parseExcelRows(excelBuffer);
    if (!parsed.ok) {
      return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
    }

    const [categories, existingProducts] = await Promise.all([
      prisma.category.findMany({
        orderBy: { sortOrder: "asc" },
        select: { id: true, name: true, slug: true },
      }),
      prisma.product.findMany({ select: { slug: true } }),
    ]);

    const preview = buildBulkPreview({
      rows: parsed.rows,
      categories,
      uploadedFiles: imageFiles.map((f) => ({ name: f.name, size: Number(f.size) || 0 })),
      existingSlugs: existingProducts.map((p) => p.slug),
    });

    const itemsToImport = skipInvalid
      ? preview.items.filter((i) => i.valid)
      : preview.items;

    if (itemsToImport.length === 0 || (!skipInvalid && preview.summary.invalidProducts > 0)) {
      return NextResponse.json(
        {
          ok: false,
          error: "Fix validation errors or enable 'Skip rows with errors' before importing.",
          ...preview,
        },
        { status: 400 },
      );
    }

    const productPayloads = [];
    for (const item of itemsToImport) {
      const urls = [];
      for (const angle of item.angles) {
        const file = fileByName.get(String(angle.fileName || "").trim().toLowerCase());
        if (!file) {
          throw new Error(`Missing image file "${angle.fileName}" during upload.`);
        }
        const buf = Buffer.from(await file.arrayBuffer());
        const url = await saveImage(buf, file.name, { key: file.name, folder: "phtotoshoot" });
        uploadedUrls.push(url);
        urls.push(url);
      }

      const checked = validateProductInput({
        name: item.name,
        slug: item.slug,
        description: item.description,
        care: item.care,
        materials: item.materials,
        pricePaise: item.pricePaise,
        mrpPaise: item.mrpPaise,
        stockQty: item.stockQty,
        categoryId: item.categoryId,
        vibes: item.vibes,
        tags: item.tags,
        images: urls,
        isActive: item.isActive,
      });
      if (!checked.ok) {
        throw new Error(`${item.name}: ${checked.error}`);
      }
      productPayloads.push(checked.data);
    }

    const { saved, createdCount, updatedCount } =
      await commitProductsAtomically(productPayloads);
    return NextResponse.json({
      ok: true,
      createdCount,
      updatedCount,
      totalCount: saved.length,
      products: saved,
    });
  } catch (err) {
    await Promise.allSettled(uploadedUrls.map((u) => deleteImage(u)));
    return NextResponse.json(
      { ok: false, error: err?.message || "Bulk import failed." },
      { status: 500 },
    );
  }
}
