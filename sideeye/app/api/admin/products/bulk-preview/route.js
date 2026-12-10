import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../../lib/guards.js";
import { isAdminRole } from "../../../../../lib/roles.js";
import { prisma } from "../../../../../lib/prisma.js";
import { parseExcelRows, buildBulkPreview } from "../../../../../lib/bulk-products.js";
import { listR2Keys } from "../../../../../lib/storage.js";

export async function POST(req) {
  const user = await getCurrentUser();
  if (!user || !isAdminRole(user.role)) {
    return NextResponse.json({ ok: false, error: "Forbidden." }, { status: 403 });
  }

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

  let uploadedFiles = [];
  const fileMetaRaw = formData.get("fileMeta");
  if (typeof fileMetaRaw === "string" && fileMetaRaw.trim()) {
    try {
      const parsedMeta = JSON.parse(fileMetaRaw);
      if (Array.isArray(parsedMeta)) {
        uploadedFiles = parsedMeta
          .filter((f) => f && typeof f.name === "string")
          .map((f) => ({ name: f.name, size: Number(f.size) || 0 }));
      }
    } catch {
      return NextResponse.json({ ok: false, error: "Invalid fileMeta payload." }, { status: 400 });
    }
  } else {
    const files = formData.getAll("images");
    uploadedFiles = files
      .filter((f) => f && typeof f.name === "string")
      .map((f) => ({ name: f.name, size: Number(f.size) || 0 }));
  }

  try {
    const buffer = Buffer.from(await excel.arrayBuffer());
    const parsed = await parseExcelRows(buffer);
    if (!parsed.ok) {
      return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
    }

    const excelOnly = uploadedFiles.length === 0;
    const [categories, existingProducts, r2Keys] = await Promise.all([
      prisma.category.findMany({
        orderBy: { sortOrder: "asc" },
        select: { id: true, name: true, slug: true },
      }),
      prisma.product.findMany({ select: { slug: true } }),
      excelOnly ? listR2Keys() : Promise.resolve(null),
    ]);

    const preview = buildBulkPreview({
      rows: parsed.rows,
      categories,
      uploadedFiles,
      existingSlugs: existingProducts.map((p) => p.slug),
      excelOnly,
      r2Keys,
      allowUpdateExisting: true,
    });

    return NextResponse.json({ ok: true, ...preview });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Failed to parse spreadsheet." },
      { status: 400 },
    );
  }
}
