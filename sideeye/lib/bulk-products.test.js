import { describe, it, expect } from "bun:test";
import ExcelJS from "exceljs";
import {
  slugifyProductName,
  parseRupeesToPaise,
  parseExcelRows,
  buildBulkPreview,
} from "./bulk-products.js";

const CATEGORIES = [
  { id: "cat_ring", name: "Ring", slug: "ring" },
  { id: "cat_earring", name: "Earring", slug: "earring" },
];

async function makeWorkbookBuffer(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Products");
  ws.addRow(["jewellery_name", "jewellery_name_angle_number", "category", "price_of_jewellery", "vibes"]);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("bulk-products helpers", () => {
  it("slugifies names and converts rupees to integer paise", () => {
    expect(slugifyProductName("Ruby Ember Ring!")).toBe("ruby-ember-ring");
    expect(parseRupeesToPaise("499")).toBe(49900);
    expect(parseRupeesToPaise("499.5")).toBe(49950);
    expect(parseRupeesToPaise("")).toBeNull();
    expect(Number.isNaN(parseRupeesToPaise("abc"))).toBe(true);
  });

  it("parses xlsx rows and groups multi-angle products cleanly", async () => {
    const buf = await makeWorkbookBuffer([
      ["Crimson Hoops", "crimson-hoops-2.jpg", "Earring", "349", "Slay, Baddie"],
      ["Crimson Hoops", "crimson-hoops-1.jpg", "Earring", "349", "Slay, Baddie"],
    ]);

    const parsed = await parseExcelRows(buf);
    expect(parsed.ok).toBe(true);
    expect(parsed.rows.length).toBe(2);

    const preview = buildBulkPreview({
      rows: parsed.rows,
      categories: CATEGORIES,
      uploadedFiles: [
        { name: "crimson-hoops-1.jpg", size: 12000 },
        { name: "crimson-hoops-2.jpg", size: 14000 },
      ],
    });

    expect(preview.summary.totalProducts).toBe(1);
    expect(preview.summary.validProducts).toBe(1);
    expect(preview.summary.matchedImages).toBe(2);
    expect(preview.items[0].pricePaise).toBe(34900);
    // Sorted by angle number 1 then 2
    expect(preview.items[0].angles.map((a) => a.angleId)).toEqual([
      "crimson-hoops-1.jpg",
      "crimson-hoops-2.jpg",
    ]);
  });

  it("flags missing images, unknown category, and existing DB slug collisions", async () => {
    const buf = await makeWorkbookBuffer([
      ["Existing Ring", "ring-1", "UnknownCat", "299", ""],
    ]);
    const parsed = await parseExcelRows(buf);
    const preview = buildBulkPreview({
      rows: parsed.rows,
      categories: CATEGORIES,
      uploadedFiles: [],
      existingSlugs: ["existing-ring"],
    });

    expect(preview.summary.validProducts).toBe(0);
    expect(preview.summary.invalidProducts).toBe(1);
    expect(preview.summary.missingImages).toBe(1);
    expect(preview.items[0].errors.length).toBeGreaterThanOrEqual(3);
  });

  it("auto-detects Row 5 headers starting at Column B and normalizes plural categories", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Selected images");
    ws.getCell("B2").value = "Side Eye — Jewelry Product Catalogue";
    ws.getCell("B3").value = "Subtitle";
    ws.getRow(5).values = [
      undefined,
      "ID",
      "name",
      "category",
      "picture_name",
      "cost_price",
      "selling_price",
      "stock",
      "buyer",
      "material",
      "description",
      "care",
      "vibe",
      "slug",
    ];
    ws.getRow(6).values = [
      undefined,
      "jw-004-1",
      "Emerald Stem Tulip",
      "Earrings",
      "JW-004_emerald-stem-tulip_angle-1.png",
      115,
      290,
      "",
      "sale",
      "Gold-toned alloy",
      "Delicate gold huggie earrings.",
      "Keep dry.",
      "Queen",
      { formula: 'LOWER(SUBSTITUTE(TRIM(C6)," ","-"))', result: "emerald-stem-tulip" },
    ];
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const parsed = await parseExcelRows(buf);
    expect(parsed.ok).toBe(true);

    const preview = buildBulkPreview({
      rows: parsed.rows,
      categories: CATEGORIES,
      uploadedFiles: [{ name: "JW-004_emerald-stem-tulip_angle-1.png", size: 8_000_000 }],
    });

    expect(preview.summary.validProducts).toBe(1);
    expect(preview.items[0].categoryId).toBe("cat_earring");
    expect(preview.items[0].pricePaise).toBe(29000);
    expect(preview.items[0].stockQty).toBe(0);
    expect(preview.items[0].vibes).toEqual(["Queen"]);
    expect(preview.items[0].tags).toContain("sale");
  });

  it("derives slug from name when Excel formula cell has no cached result", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Selected images");
    ws.getRow(5).values = [undefined, "name", "category", "picture_name", "selling_price", "slug"];
    ws.getRow(6).values = [
      undefined,
      "Molten Drip Cascade",
      "Earrings",
      "JW-001_molten-drip-cascade_angle-1.png",
      290,
      { formula: 'LOWER(SUBSTITUTE(TRIM(B6)," ","-"))' },
    ];
    ws.getRow(7).values = [
      undefined,
      "Crystal Mini Tote",
      "Earrings",
      "JW-002_crystal-mini-tote_angle-1.png",
      350,
      { sharedFormula: "F6" },
    ];
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const parsed = await parseExcelRows(buf);
    const preview = buildBulkPreview({
      rows: parsed.rows,
      categories: CATEGORIES,
      uploadedFiles: [
        { name: "JW-001_molten-drip-cascade_angle-1.png", size: 1000 },
        { name: "JW-002_crystal-mini-tote_angle-1.png", size: 1000 },
      ],
    });

    expect(preview.summary.totalProducts).toBe(2);
    expect(preview.items.map((i) => i.slug)).toEqual([
      "molten-drip-cascade",
      "crystal-mini-tote",
    ]);
  });

  it("supports Excel-only import: hides products missing in R2 and activates those present in R2", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Products");
    ws.addRow(["name", "picture_name", "category", "selling_price", "stock", "vibe"]);
    ws.addRow(["Hidden Studs", "Earring-001_hidden-studs_angle-1.png", "Earrings", "299", "5", "Slay"]);
    ws.addRow(["Visible Hoops", "Earring-002_visible-hoops_angle-1.png", "Earrings", "399", "5", "Queen"]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const parsed = await parseExcelRows(buf);
    const r2Keys = new Set([
      "phtotoshoot/earring-002_visible-hoops_angle-1_full.webp",
    ]);

    const preview = buildBulkPreview({
      rows: parsed.rows,
      categories: CATEGORIES,
      uploadedFiles: [],
      excelOnly: true,
      r2Keys,
    });

    expect(preview.summary.totalProducts).toBe(2);
    expect(preview.summary.validProducts).toBe(2);
    expect(preview.summary.pendingR2Products).toBe(1);
    expect(preview.summary.excelOnly).toBe(true);

    const hidden = preview.items.find((i) => i.slug === "hidden-studs");
    const visible = preview.items.find((i) => i.slug === "visible-hoops");

    expect(hidden.isActive).toBe(false);
    expect(hidden.pendingR2).toBe(true);
    expect(hidden.angles[0].expectedUrl).toContain("phtotoshoot/earring-001_hidden-studs_angle-1_full.webp");

    expect(visible.isActive).toBe(true);
    expect(visible.pendingR2).toBe(false);
  });

  it("allows blank price or zero stock (hidden until priced and stocked) and supports re-upload updates", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Products");
    ws.addRow(["name", "picture_name", "category", "selling_price", "stock"]);
    ws.addRow(["Unpriced Ring", "ring-1.png", "Ring", "", "2"]);
    ws.addRow(["Out Of Stock Ring", "ring-2.png", "Ring", "299", "0"]);
    ws.addRow(["Ready Ring", "ring-3.png", "Ring", "399", "5"]);

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const parsed = await parseExcelRows(buf);
    const preview = buildBulkPreview({
      rows: parsed.rows,
      categories: CATEGORIES,
      uploadedFiles: [
        { name: "ring-1.png", size: 1000 },
        { name: "ring-2.png", size: 1000 },
        { name: "ring-3.png", size: 1000 },
      ],
      existingSlugs: ["ready-ring"],
      allowUpdateExisting: true,
    });

    expect(preview.summary.validProducts).toBe(3);
    expect(preview.summary.hiddenProducts).toBe(2);
    expect(preview.summary.updateProducts).toBe(1);

    const unpriced = preview.items.find((i) => i.slug === "unpriced-ring");
    const noStock = preview.items.find((i) => i.slug === "out-of-stock-ring");
    const ready = preview.items.find((i) => i.slug === "ready-ring");

    expect(unpriced.pricePaise).toBe(0);
    expect(unpriced.missingPrice).toBe(true);
    expect(unpriced.isActive).toBe(false);

    expect(noStock.stockQty).toBe(0);
    expect(noStock.missingStock).toBe(true);
    expect(noStock.isActive).toBe(false);

    expect(ready.existsInDb).toBe(true);
    expect(ready.isActive).toBe(true);
  });
});
