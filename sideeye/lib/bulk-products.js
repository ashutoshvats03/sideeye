/**
 * Bulk Excel product import parser & validator.
 *
 * Supports both the SideEye visual catalogue sheet (header row auto-detected,
 * e.g. Row 5: `ID`, `name`, `category`, `picture_name`, `cost_price`,
 * `selling_price`, `stock`, `buyer`, `material`, `description`, `care`, `vibe`,
 * `slug`) and the generic column names (`jewellery_name`,
 * `jewellery_name_angle_number`, `price_of_jewellery`, `stock_qty`, etc.).
 *
 * Groups rows by product, matches each picture/angle identifier to an uploaded
 * image file, converts rupee amounts to integer paise without floats, and
 * validates against `validateProductInput`.
 */

import { extname } from "node:path";
import { PRODUCT_VIBES } from "./catalog.js";
import { validateProductInput } from "./product-input.js";
import {
  ALLOWED_IMAGE_EXTENSIONS,
  MAX_BULK_IMAGE_BYTES,
  buildExpectedR2ImageUrl,
  hasR2ImageForUrl,
} from "./storage.js";

export function slugifyProductName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

/**
 * Convert rupees (number or string like "499" or "499.50") to integer paise.
 * Returns null for blank, NaN for invalid.
 */
export function parseRupeesToPaise(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (s === "") return null;
  const m = s.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return NaN;
  const rupees = Number(m[1]);
  const paisePart = (m[2] ?? "").padEnd(2, "0");
  return rupees * 100 + Number(paisePart);
}

function normalizeHeader(h) {
  return String(h ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function cellText(val) {
  if (val == null) return "";
  if (typeof val === "object") {
    if (val instanceof Date) return val.toISOString();
    if (val.text != null) return String(val.text).trim();
    if (val.result != null) {
      return typeof val.result === "object" ? cellText(val.result) : String(val.result).trim();
    }
    if (Array.isArray(val.richText)) {
      return val.richText.map((t) => t.text ?? "").join("").trim();
    }
    // Uncached formula / sharedFormula object (e.g. { sharedFormula: "N6" } with no result)
    return "";
  }
  return String(val).trim();
}

const HEADER_MARKERS = new Set([
  "name",
  "jewellery_name",
  "picture_name",
  "jewellery_name_angle_number",
  "selling_price",
  "price_of_jewellery",
  "category",
]);

function findHeaderRow(sheet) {
  const maxScan = Math.min(sheet.rowCount || 20, 25);
  for (let r = 1; r <= maxScan; r++) {
    const row = sheet.getRow(r);
    const cols = [];
    let hits = 0;
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const h = normalizeHeader(cellText(cell.value));
      cols[colNumber] = h;
      if (HEADER_MARKERS.has(h)) hits++;
    });
    if (hits >= 2) {
      return { headerRowNumber: r, headers: cols };
    }
  }
  // Fallback to row 1
  const row1 = sheet.getRow(1);
  const cols = [];
  row1.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    cols[colNumber] = normalizeHeader(cellText(cell.value));
  });
  return { headerRowNumber: 1, headers: cols };
}

/**
 * Parse an `.xlsx` buffer into normalized row objects using ExcelJS.
 * Automatically detects the header row (e.g. Row 1 or Row 5) and starting column.
 * @param {Buffer|Uint8Array|ArrayBuffer} buffer
 */
export async function parseExcelRows(buffer) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const sheet = workbook.worksheets[0];
  if (!sheet) {
    return { ok: false, error: "Spreadsheet has no worksheets.", rows: [], headers: [] };
  }

  const { headerRowNumber, headers } = findHeaderRow(sheet);

  const rows = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber <= headerRowNumber) return;
    const obj = { _rowNumber: rowNumber };
    let hasValue = false;
    for (let col = 1; col < headers.length; col++) {
      const key = headers[col];
      if (!key) continue;
      const text = cellText(row.getCell(col).value);
      if (text !== "") hasValue = true;
      obj[key] = text;
    }
    if (hasValue) rows.push(obj);
  });

  if (rows.length === 0) {
    return { ok: false, error: "Spreadsheet has no data rows.", rows: [], headers: headers.filter(Boolean) };
  }

  return { ok: true, rows, headers: headers.filter(Boolean) };
}

function findMatchingFile(angleId, uploadedFiles) {
  const target = String(angleId || "").trim().toLowerCase();
  if (!target) return null;

  for (const f of uploadedFiles) {
    const fname = String(f.name || "").trim().toLowerCase();
    if (!fname) continue;
    if (fname === target) return f;
    const ext = extname(fname);
    const stem = ext ? fname.slice(0, -ext.length) : fname;
    if (stem === target) return f;
  }
  return null;
}

function angleSortValue(angleId) {
  const m = String(angleId || "").match(/(\d+)(?!.*\d)/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

function parseCsvList(raw) {
  if (!raw) return [];
  return String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

const CATEGORY_ALIASES = {
  earrings: "earring",
  earcuff: "earring",
  earcuffs: "earring",
  rings: "ring",
  bracelets: "bracelet",
  necklaces: "necklace",
  anklets: "anklet",
  "arm bracelets": "arm-bracelet",
  "arm-bracelets": "arm-bracelet",
};

function resolveCategory(rawCategory, categoryByKey) {
  const key = String(rawCategory || "").trim().toLowerCase();
  if (!key) return null;
  if (categoryByKey.has(key)) return categoryByKey.get(key);
  const alias = CATEGORY_ALIASES[key];
  if (alias && categoryByKey.has(alias)) return categoryByKey.get(alias);
  if (key.endsWith("s") && categoryByKey.has(key.slice(0, -1))) {
    return categoryByKey.get(key.slice(0, -1));
  }
  return null;
}

/**
 * Group parsed Excel rows into product candidates and validate every field + image match.
 */
export function buildBulkPreview({
  rows,
  categories,
  uploadedFiles = [],
  existingSlugs = [],
  excelOnly = false,
  r2Keys = null,
  allowUpdateExisting = false,
}) {
  const existingSet = new Set(Array.from(existingSlugs, (s) => String(s).toLowerCase()));
  const categoryByKey = new Map();
  for (const c of categories) {
    categoryByKey.set(c.name.trim().toLowerCase(), c);
    categoryByKey.set(c.slug.trim().toLowerCase(), c);
  }

  const groups = new Map();
  const order = [];

  for (const row of rows) {
    const name = String(row.name ?? row.jewellery_name ?? "").trim();
    const rawSlug = String(row.slug ?? "").trim();
    const slug = rawSlug ? slugifyProductName(rawSlug) : slugifyProductName(name);
    const groupKey = slug || `__row_${row._rowNumber}`;

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        key: groupKey,
        name,
        slug,
        rows: [],
      });
      order.push(groupKey);
    }
    groups.get(groupKey).rows.push(row);
  }

  const items = [];
  const seenSlugs = new Set();

  for (const groupKey of order) {
    const group = groups.get(groupKey);
    const first = group.rows[0];
    const errors = [];
    const rowNumbers = group.rows.map((r) => r._rowNumber);

    const name = group.name;
    const slug = group.slug;
    if (!name) errors.push("Missing product name.");
    if (!slug) errors.push("Could not derive a valid slug from name.");

    let existsInDb = false;
    if (slug) {
      if (seenSlugs.has(slug)) errors.push(`Duplicate slug "${slug}" in spreadsheet.`);
      seenSlugs.add(slug);
      if (existingSet.has(slug)) {
        if (allowUpdateExisting) {
          existsInDb = true;
        } else {
          errors.push(`Slug "${slug}" already exists in database.`);
        }
      }
    }

    const catRaw = String(first.category ?? "").trim();
    const cat = resolveCategory(catRaw, categoryByKey);
    if (!catRaw) errors.push("Missing category.");
    else if (!cat) errors.push(`Unknown category "${catRaw}".`);

    const priceRaw = first.selling_price ?? first.price_of_jewellery ?? "";
    const parsedPrice = parseRupeesToPaise(priceRaw);
    const pricePaise = parsedPrice === null ? 0 : parsedPrice;
    if (parsedPrice !== null && (!Number.isInteger(pricePaise) || pricePaise < 1)) {
      errors.push(`Invalid selling_price "${priceRaw}".`);
    }

    const mrpRaw = first.mrp ?? first.mrp_of_jewellery ?? "";
    const mrpPaise = mrpRaw === "" ? null : parseRupeesToPaise(mrpRaw);
    if (mrpRaw !== "" && (mrpPaise == null || !Number.isInteger(mrpPaise) || mrpPaise < 1)) {
      errors.push(`Invalid mrp "${mrpRaw}".`);
    }

    const stockRaw = first.stock ?? first.stock_qty ?? "";
    const stockQty = stockRaw === "" ? 0 : Number(stockRaw);
    if (!Number.isInteger(stockQty) || stockQty < 0) {
      errors.push(`Invalid stock "${stockRaw}".`);
    }

    const rawVibes = parseCsvList(first.vibe ?? first.vibes);
    const invalidVibes = rawVibes.filter((v) => !PRODUCT_VIBES.includes(v));
    if (invalidVibes.length > 0) {
      errors.push(`Invalid vibes: ${invalidVibes.join(", ")}. Allowed: ${PRODUCT_VIBES.join(", ")}.`);
    }

    const tags = parseCsvList(first.tags);
    const buyer = String(first.buyer ?? "").trim().toLowerCase();
    if (buyer && !tags.includes(buyer)) {
      tags.push(buyer);
    }

    const description =
      String(first.description ?? "").trim() ||
      (name && cat ? `${name} — anti-tarnish ${cat.name.toLowerCase()} by SideEye.` : "");
    const materials = String(first.material ?? first.materials ?? "").trim();
    const care = String(first.care ?? "").trim();
    const isActiveRaw = String(first.is_active ?? "").trim().toLowerCase();
    const isActive = isActiveRaw === "" ? true : isActiveRaw !== "false" && isActiveRaw !== "0";

    // Sort and match picture/angle images
    const sortedRows = [...group.rows].sort((a, b) => {
      const aPic = a.picture_name ?? a.jewellery_name_angle_number;
      const bPic = b.picture_name ?? b.jewellery_name_angle_number;
      return angleSortValue(aPic) - angleSortValue(bPic);
    });

    const angles = [];
    for (const r of sortedRows) {
      const angleId = String(r.picture_name ?? r.jewellery_name_angle_number ?? "").trim();
      if (!angleId) {
        errors.push(`Row ${r._rowNumber}: missing picture_name.`);
        continue;
      }
      const matched = findMatchingFile(angleId, uploadedFiles);
      if (!matched) {
        if (excelOnly) {
          let expectedUrl = null;
          try {
            expectedUrl = buildExpectedR2ImageUrl(angleId, "phtotoshoot");
          } catch {
            errors.push(`Invalid picture_name "${angleId}".`);
            continue;
          }
          const inR2 = r2Keys ? hasR2ImageForUrl(expectedUrl, r2Keys) : false;
          angles.push({
            angleId,
            matched: inR2,
            pendingR2: !inR2,
            fileName: null,
            expectedUrl,
            error: inR2 ? null : "Not in R2 yet (hidden until uploaded)",
          });
        } else {
          angles.push({ angleId, matched: false, pendingR2: true, fileName: null, expectedUrl: null, error: "Image file not provided" });
          errors.push(`Missing image file for "${angleId}".`);
        }
      } else {
        const ext = extname(matched.name).toLowerCase();
        if (!ALLOWED_IMAGE_EXTENSIONS.includes(ext)) {
          angles.push({ angleId, matched: false, pendingR2: true, fileName: matched.name, expectedUrl: null, error: `Unsupported type ${ext}` });
          errors.push(`Unsupported image type for "${matched.name}".`);
        } else if (matched.size <= 0 || matched.size > MAX_BULK_IMAGE_BYTES) {
          angles.push({ angleId, matched: false, pendingR2: true, fileName: matched.name, expectedUrl: null, error: "File empty or > 25MB" });
          errors.push(`Image "${matched.name}" must be between 1B and 25MB.`);
        } else {
          const expectedUrl = buildExpectedR2ImageUrl(matched.name, "phtotoshoot");
          angles.push({ angleId, matched: true, pendingR2: false, fileName: matched.name, expectedUrl, error: null });
        }
      }
    }

    if (angles.length > 10) {
      errors.push("At most 10 photos are allowed per product.");
    }

    const hasAllImagesInR2 = angles.length > 0 && angles.every((a) => !a.pendingR2);
    const hasPrice = Number.isInteger(pricePaise) && pricePaise > 0;
    const hasStock = Number.isInteger(stockQty) && stockQty > 0;
    const effectiveIsActive = isActive && hasAllImagesInR2 && hasPrice && hasStock;

    if (errors.length === 0) {
      const checked = validateProductInput({
        name,
        slug,
        description,
        care,
        materials,
        pricePaise,
        mrpPaise,
        stockQty,
        categoryId: cat.id,
        vibes: rawVibes,
        tags,
        images: angles.map(
          (a) => a.expectedUrl || `https://placeholder.r2.dev/${encodeURIComponent(a.fileName || a.angleId)}`,
        ),
        isActive: effectiveIsActive,
      });
      if (!checked.ok) errors.push(checked.error);
    }

    items.push({
      key: groupKey,
      rowNumbers,
      name,
      slug,
      categoryName: cat?.name ?? catRaw,
      categoryId: cat?.id ?? null,
      pricePaise: Number.isInteger(pricePaise) ? pricePaise : 0,
      mrpPaise: Number.isInteger(mrpPaise) ? mrpPaise : null,
      stockQty: Number.isInteger(stockQty) ? stockQty : 0,
      description,
      materials,
      care,
      vibes: rawVibes,
      tags,
      isActive: effectiveIsActive,
      existsInDb,
      pendingR2: !hasAllImagesInR2,
      missingPrice: !hasPrice,
      missingStock: !hasStock,
      angles,
      errors,
      valid: errors.length === 0,
    });
  }

  const totalImages = items.reduce((acc, it) => acc + it.angles.length, 0);
  const matchedImages = items.reduce(
    (acc, it) => acc + it.angles.filter((a) => a.matched).length,
    0,
  );

  return {
    items,
    summary: {
      totalProducts: items.length,
      validProducts: items.filter((i) => i.valid).length,
      invalidProducts: items.filter((i) => !i.valid).length,
      pendingR2Products: items.filter((i) => i.valid && i.pendingR2).length,
      hiddenProducts: items.filter((i) => i.valid && !i.isActive).length,
      updateProducts: items.filter((i) => i.valid && i.existsInDb).length,
      totalImages,
      matchedImages,
      missingImages: totalImages - matchedImages,
      excelOnly,
    },
  };
}
