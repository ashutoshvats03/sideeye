"use client";

import { useState, useRef } from "react";
import { thumbImage } from "../lib/images.js";

/**
 * Interactive image preview & editor modal for `/admin/products` Add/Edit forms.
 * Supports Zoom In, Zoom Out, Reset Zoom, Rotate 90°, Pan, Square/Original crop,
 * and Replace File, exporting the edited image to upload to R2.
 */
export default function AdminImageEditorModal({
  imageUrl,
  angleIndex,
  onClose,
  onSaveFile,
}) {
  const [srcUrl, setSrcUrl] = useState(imageUrl);
  const [localFileName, setLocalFileName] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [squareCrop, setSquareCrop] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const imgRef = useRef(null);

  function resetTransforms() {
    setZoom(1);
    setRotation(0);
    setOffsetX(0);
    setOffsetY(0);
  }

  function handlePickReplacement(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setLocalFileName(file.name);
    setSrcUrl(URL.createObjectURL(file));
    resetTransforms();
  }

  async function handleApply() {
    setSaving(true);
    setError(null);
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () =>
          reject(
            new Error(
              "Could not load image for editing (try selecting a local replacement file).",
            ),
          );
        img.src = srcUrl;
      });

      const rad = (rotation * Math.PI) / 180;
      const isSwapped = Math.abs(rotation % 180) === 90;
      const baseW = isSwapped ? img.naturalHeight : img.naturalWidth;
      const baseH = isSwapped ? img.naturalWidth : img.naturalHeight;

      const outW = squareCrop ? Math.min(1400, Math.max(800, Math.min(baseW, baseH))) : Math.min(1400, baseW);
      const outH = squareCrop ? outW : Math.round((outW * baseH) / baseW);

      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, outW, outH);

      ctx.save();
      ctx.translate(outW / 2 + (offsetX / 100) * outW, outH / 2 + (offsetY / 100) * outH);
      ctx.rotate(rad);

      const scale = Math.max(outW / baseW, outH / baseH) * zoom;
      const drawW = img.naturalWidth * scale;
      const drawH = img.naturalHeight * scale;
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();

      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/webp", 0.9),
      );
      if (!blob) throw new Error("Failed to encode edited image.");

      const fileName = localFileName
        ? localFileName.replace(/\.[^.]+$/, ".webp")
        : `edited-angle-${angleIndex + 1}.webp`;
      const editedFile = new File([blob], fileName, { type: "image/webp" });
      await onSaveFile(editedFile);
      onClose();
    } catch (err) {
      setError(
        err?.message ||
          "Browser blocked cross-origin canvas export (enable R2 CORS or upload a local replacement file).",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="img-editor-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/70 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-xl rounded-3xl bg-white p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <h3 id="img-editor-title" className="font-display text-xl font-extrabold">
            Preview &amp; Edit Image (Angle {angleIndex + 1})
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-neutral-300 px-3 py-1 text-xs font-bold hover:bg-neutral-100"
          >
            Close
          </button>
        </div>

        <div className="mt-4 flex justify-center">
          <div
            className={`relative overflow-hidden rounded-2xl border border-neutral-200 bg-neutral-100 ${
              squareCrop ? "aspect-square w-72" : "aspect-[4/3] w-80"
            }`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={imgRef}
              src={srcUrl.startsWith("blob:") ? srcUrl : thumbImage(srcUrl)}
              alt={`Angle ${angleIndex + 1} preview`}
              className="h-full w-full object-contain transition-transform duration-150"
              style={{
                transform: `translate(${offsetX}%, ${offsetY}%) rotate(${rotation}deg) scale(${zoom})`,
              }}
            />
          </div>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
              className="rounded-full border border-neutral-300 px-3 py-1.5 font-bold hover:border-neutral-900"
            >
              Zoom Out −
            </button>
            <span className="min-w-12 text-center font-bold">{zoom.toFixed(2)}×</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
              className="rounded-full border border-neutral-300 px-3 py-1.5 font-bold hover:border-neutral-900"
            >
              Zoom In +
            </button>
            <button
              type="button"
              onClick={resetTransforms}
              className="rounded-full border border-neutral-300 px-3 py-1.5 font-bold hover:border-neutral-900"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={() => setRotation((r) => (r - 90 + 360) % 360)}
              className="rounded-full border border-neutral-300 px-3 py-1.5 font-bold hover:border-neutral-900"
            >
              Rotate -90°
            </button>
            <button
              type="button"
              onClick={() => setRotation((r) => (r + 90) % 360)}
              className="rounded-full border border-neutral-300 px-3 py-1.5 font-bold hover:border-neutral-900"
            >
              Rotate +90°
            </button>
            <label className="flex items-center gap-1.5 font-bold">
              <input
                type="checkbox"
                checked={squareCrop}
                onChange={(e) => setSquareCrop(e.target.checked)}
              />
              1:1 Crop
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="font-semibold text-neutral-600">Pan X ({offsetX}%)</span>
              <input
                type="range"
                min="-40"
                max="40"
                value={offsetX}
                onChange={(e) => setOffsetX(Number(e.target.value))}
                className="mt-1 w-full"
              />
            </label>
            <label className="block">
              <span className="font-semibold text-neutral-600">Pan Y ({offsetY}%)</span>
              <input
                type="range"
                min="-40"
                max="40"
                value={offsetY}
                onChange={(e) => setOffsetY(Number(e.target.value))}
                className="mt-1 w-full"
              />
            </label>
          </div>

          <label className="block">
            <span className="font-bold text-neutral-700">Replace with new file: </span>
            <input
              type="file"
              accept="image/*"
              onChange={handlePickReplacement}
              className="mt-1 block text-xs"
            />
          </label>
        </div>

        {error && (
          <p role="alert" className="mt-3 rounded-xl bg-red-50 p-2.5 text-xs font-bold text-red-800">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-neutral-300 px-4 py-2 text-xs font-bold"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleApply}
            className="rounded-full bg-brand px-5 py-2 text-xs font-bold text-white disabled:opacity-50"
          >
            {saving ? "Uploading to R2…" : "Apply & Upload to R2"}
          </button>
        </div>
      </div>
    </div>
  );
}
