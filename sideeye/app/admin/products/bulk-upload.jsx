"use client";

import { useState } from "react";
import { formatPaise } from "../../../lib/money.js";

const UPLOAD_CONCURRENCY = 4;

/**
 * Bulk Add via Excel panel for /admin/products.
 *
 * Designed for large image batches (up to 1.5GB+):
 * 1. `Preview Spreadsheet` sends only the `.xlsx` + `{ name, size }` file metadata.
 * 2. `Upload to R2 & Import` requests presigned R2 PUT URLs via
 *    `/api/admin/products/bulk-presign`, uploads matched images directly from the
 *    browser to R2 in parallel batches with live progress, and commits the
 *    resulting product JSON atomically via `/api/admin/products/bulk-commit`.
 */
export default function BulkUploadPanel({ onImported }) {
  const [excelFile, setExcelFile] = useState(null);
  const [imageFiles, setImageFiles] = useState([]);
  const [preview, setPreview] = useState(null);
  const [skipInvalid, setSkipInvalid] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [status, setStatus] = useState(null);

  async function handlePreview(e) {
    e.preventDefault();
    if (!excelFile) {
      setStatus({ ok: false, text: "Select an .xlsx spreadsheet first." });
      return;
    }

    setBusy(true);
    setStatus(null);
    setPreview(null);

    try {
      const fd = new FormData();
      fd.set("excel", excelFile);
      fd.set(
        "fileMeta",
        JSON.stringify(imageFiles.map((f) => ({ name: f.name, size: f.size }))),
      );

      const res = await fetch("/api/admin/products/bulk-preview", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setStatus({ ok: false, text: data.error || "Preview failed." });
        return;
      }
      setPreview(data);
    } catch {
      setStatus({ ok: false, text: "Network error while previewing spreadsheet." });
    } finally {
      setBusy(false);
    }
  }

  async function handleCommit() {
    if (!excelFile || !preview) return;
    const itemsToImport = skipInvalid
      ? preview.items.filter((i) => i.valid)
      : preview.items;
    if (itemsToImport.length === 0) return;
    if (!skipInvalid && preview.summary.invalidProducts > 0) return;

    setBusy(true);
    setStatus(null);
    setProgress(null);

    try {
      // Build lookup for matched File objects
      const fileByName = new Map();
      for (const f of imageFiles) {
        fileByName.set(f.name.trim().toLowerCase(), f);
      }

      const neededFiles = [];
      const seenNames = new Set();
      for (const item of itemsToImport) {
        for (const angle of item.angles) {
          if (!angle.fileName) continue;
          const key = String(angle.fileName).trim().toLowerCase();
          if (!key || seenNames.has(key)) continue;
          const file = fileByName.get(key);
          if (!file) {
            throw new Error(`Missing image file "${angle.fileName}".`);
          }
          seenNames.add(key);
          neededFiles.push(file);
        }
      }

      // 1. Concurrency-controlled per-file upload + sharp WebP optimization (4 at a time,
      //    up to 2 retries per file). Produces _thumb.webp (500px) + _full.webp (1400px)
      //    on R2 with immutable 1-year Cache-Control headers.
      const publicUrlByName = new Map();
      if (neededFiles.length > 0) {
        const totalBytes = neededFiles.reduce((s, f) => s + f.size, 0);
        let doneCount = 0;
        let doneBytes = 0;
        const queue = [...neededFiles];

        setProgress({ doneCount: 0, totalCount: queue.length, doneBytes: 0, totalBytes });

        async function uploadWithRetry(file, maxRetries = 2) {
          let lastErr;
          for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
              const fd = new FormData();
              fd.set("file", file);
              const res = await fetch("/api/admin/products/bulk-upload-file", {
                method: "POST",
                body: fd,
              });
              const data = await res.json();
              if (!res.ok || !data.ok) {
                throw new Error(data.error || `Upload failed (${res.status}).`);
              }
              return data.publicUrl;
            } catch (err) {
              lastErr = err;
              if (attempt < maxRetries) {
                await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
              }
            }
          }
          throw new Error(`"${file.name}": ${lastErr?.message || "Upload failed after retries."}`);
        }

        async function worker() {
          while (queue.length > 0) {
            const file = queue.shift();
            const key = file.name.trim().toLowerCase();
            const publicUrl = await uploadWithRetry(file);

            publicUrlByName.set(key, publicUrl);
            doneCount++;
            doneBytes += file.size;
            setProgress({
              doneCount,
              totalCount: neededFiles.length,
              doneBytes,
              totalBytes,
            });
          }
        }

        await Promise.all(
          Array.from({ length: Math.min(UPLOAD_CONCURRENCY, neededFiles.length) }, () =>
            worker(),
          ),
        );
      }

      // 3. Commit product rows atomically to Postgres
      const productsPayload = itemsToImport.map((item) => ({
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
        images: item.angles.map((a) => {
          if (a.fileName) {
            return publicUrlByName.get(String(a.fileName).trim().toLowerCase()) || a.expectedUrl;
          }
          return a.expectedUrl;
        }),
        isActive: item.isActive,
      }));

      const commitRes = await fetch("/api/admin/products/bulk-commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ products: productsPayload }),
      });
      const commitData = await commitRes.json();
      if (!commitRes.ok || !commitData.ok) {
        throw new Error(commitData.error || "Database commit failed.");
      }

      finishImport(commitData);
    } catch (err) {
      setStatus({ ok: false, text: err?.message || "Bulk import failed." });
    } finally {
      setBusy(false);
    }
  }

  function finishImport(commitData) {
    const products = Array.isArray(commitData.products) ? commitData.products : [];
    const hiddenCount = products.filter((p) => !p.isActive).length;
    const shownCount = products.length - hiddenCount;
    const created = commitData.createdCount ?? 0;
    const updated = commitData.updatedCount ?? 0;
    setStatus({
      ok: true,
      text: `Saved ${products.length} product(s) (${created} created, ${updated} updated): ${shownCount} active, ${hiddenCount} hidden (missing price, stock, or R2 image).`,
    });
    setPreview(null);
    setProgress(null);
    setExcelFile(null);
    setImageFiles([]);
    if (typeof onImported === "function" && products.length > 0) {
      onImported(products);
    }
  }

  async function handleSyncR2() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/admin/products/sync-r2", { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setStatus({ ok: false, text: data.error || "R2 sync failed." });
        return;
      }
      setStatus({
        ok: true,
        text: `Synced ${data.totalChecked} product(s) with R2: ${data.shownCount} shown, ${data.hiddenCount} hidden.`,
      });
      if (typeof onImported === "function" && Array.isArray(data.products)) {
        onImported(data.products, { replace: true });
      }
    } catch {
      setStatus({ ok: false, text: "Network error while syncing R2 visibility." });
    } finally {
      setBusy(false);
    }
  }

  const readyCount = preview?.summary.validProducts ?? 0;

  return (
    <section
      aria-labelledby="bulk-upload-heading"
      className="mt-6 rounded-2xl border border-neutral-200 bg-neutral-50/60 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="bulk-upload-heading" className="font-display text-xl font-extrabold">
            Bulk Add via Excel
          </h2>
          <p className="text-xs text-neutral-600">
            Upload Excel + images, or Excel-only (products without R2 images stay hidden until synced).
          </p>
        </div>
        <button
          type="button"
          onClick={handleSyncR2}
          disabled={busy}
          className="rounded-full border border-neutral-900 bg-white px-3.5 py-1.5 text-xs font-bold text-neutral-900 hover:bg-neutral-100 disabled:opacity-50"
        >
          Sync R2 Visibility
        </button>
      </div>

      {status && (
        <p
          role={status.ok ? "status" : "alert"}
          className={`mt-3 rounded-xl p-3 text-sm font-bold ${status.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"
            }`}
        >
          {status.text}
        </p>
      )}

      {progress && (
        <div className="mt-3 rounded-xl bg-white p-3 text-xs ring-1 ring-neutral-200">
          <div className="flex justify-between font-bold">
            <span>
              Uploading to R2: {progress.doneCount} / {progress.totalCount} images
            </span>
            <span>
              {(progress.doneBytes / (1024 * 1024)).toFixed(1)} /{" "}
              {(progress.totalBytes / (1024 * 1024)).toFixed(1)} MB
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-neutral-200">
            <div
              className="h-full bg-brand-red transition-all"
              style={{
                width: `${progress.totalCount > 0
                  ? Math.round((progress.doneCount / progress.totalCount) * 100)
                  : 0
                  }%`,
              }}
            />
          </div>
        </div>
      )}

      <form onSubmit={handlePreview} className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="font-bold">1. Excel spreadsheet (.xlsx)</span>
          <input
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              setExcelFile(e.target.files?.[0] ?? null);
              setPreview(null);
            }}
            disabled={busy}
            className="mt-1 block w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs"
          />
        </label>

        <label className="block text-sm">
          <span className="font-bold">
            2. Angle image files (optional — {imageFiles.length} selected)
          </span>
          <input
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => {
              setImageFiles(Array.from(e.target.files ?? []));
              setPreview(null);
            }}
            disabled={busy}
            className="mt-1 block w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs"
          />
        </label>

        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button
            type="submit"
            disabled={busy || !excelFile}
            className="rounded-full border border-neutral-900 bg-white px-4 py-2 text-xs font-bold text-neutral-900 disabled:opacity-50"
          >
            {busy && !preview ? "Parsing…" : "Preview Spreadsheet"}
          </button>

          {preview && (
            <>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-neutral-700">
                <input
                  type="checkbox"
                  checked={skipInvalid}
                  onChange={(e) => setSkipInvalid(e.target.checked)}
                  disabled={busy}
                />
                Skip rows with errors (e.g. blank selling_price)
              </label>

              <button
                type="button"
                onClick={handleCommit}
                disabled={
                  busy ||
                  readyCount === 0 ||
                  (!skipInvalid && preview.summary.invalidProducts > 0)
                }
                className="rounded-full bg-brand-red px-5 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {busy
                  ? "Saving…"
                  : preview.summary?.excelOnly
                    ? `Import Excel to DB (${readyCount})`
                    : `Upload to R2 & Import (${readyCount})`}
              </button>
            </>
          )}
        </div>
      </form>

      {preview && (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-3 text-xs font-bold">
            <span className="rounded-full bg-white px-3 py-1 ring-1 ring-neutral-200">
              Products: {preview.summary.totalProducts}
            </span>
            <span className="rounded-full bg-green-50 px-3 py-1 text-green-800">
              Ready: {preview.summary.validProducts}
            </span>
            {preview.summary.hiddenProducts > 0 && (
              <span className="rounded-full bg-amber-50 px-3 py-1 text-amber-800">
                Hidden (no price/stock/R2): {preview.summary.hiddenProducts}
              </span>
            )}
            {preview.summary.updateProducts > 0 && (
              <span className="rounded-full bg-blue-50 px-3 py-1 text-blue-800">
                Updates: {preview.summary.updateProducts}
              </span>
            )}
            {preview.summary.invalidProducts > 0 && (
              <span className="rounded-full bg-red-50 px-3 py-1 text-red-800">
                Errors: {preview.summary.invalidProducts}
              </span>
            )}
            <span className="rounded-full bg-white px-3 py-1 ring-1 ring-neutral-200">
              Images matched: {preview.summary.matchedImages}/{preview.summary.totalImages}
            </span>
          </div>

          <div className="max-h-96 overflow-auto rounded-xl border border-neutral-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-neutral-200 bg-neutral-50 text-neutral-600">
                <tr>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">Price</th>
                  <th className="px-3 py-2">Angles / Images</th>
                  <th className="px-3 py-2">Validation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {preview.items.map((item) => (
                  <tr key={item.key} className="align-top">
                    <td className="px-3 py-2 font-bold">
                      {!item.valid ? (
                        <span className="text-red-700">Error</span>
                      ) : !item.isActive ? (
                        <span className="text-amber-700">
                          {item.existsInDb ? "Update · " : ""}Hidden (
                          {[
                            item.missingPrice && "no price",
                            item.missingStock && "no stock",
                            item.pendingR2 && "no R2",
                          ]
                            .filter(Boolean)
                            .join(", ") || "inactive"}
                          )
                        </span>
                      ) : (
                        <span className="text-green-700">
                          {item.existsInDb ? "Update · Active" : "Ready (Active)"}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <p className="font-bold text-neutral-900">{item.name || "—"}</p>
                      <p className="text-neutral-500">/{item.slug || "—"}</p>
                    </td>
                    <td className="px-3 py-2">{item.categoryName || "—"}</td>
                    <td className="px-3 py-2 font-semibold">
                      {!item.missingPrice && item.pricePaise > 0
                        ? formatPaise(item.pricePaise)
                        : "—"}
                    </td>
                    <td className="px-3 py-2">
                      <ul className="space-y-1">
                        {item.angles.map((a) => (
                          <li key={a.angleId} className="flex items-center gap-1.5">
                            <span
                              className={`inline-block h-2 w-2 rounded-full ${a.matched ? "bg-green-600" : "bg-red-600"
                                }`}
                            />
                            <span>{a.fileName || a.angleId}</span>
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td className="px-3 py-2 text-red-700">
                      {item.errors.length === 0 ? (
                        <span className="text-neutral-400">OK</span>
                      ) : (
                        <ul className="list-disc pl-4">
                          {item.errors.map((err, idx) => (
                            <li key={idx}>{err}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
