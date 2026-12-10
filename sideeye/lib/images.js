/**
 * Shared product-image fallback.
 *
 * A product may legitimately have no photos (listed before the shoot).
 * Every render site must go through `primaryImage` — passing
 * `images[0]` straight into `next/image` crashes the page when it is
 * `undefined`, which is exactly the no-photo malfunction.
 */

const R2_BASE = (
  process.env.NEXT_PUBLIC_R2_PUBLIC_DOMAIN ||
  process.env.R2_PUBLIC_DOMAIN ||
  process.env.R2_PUBLIC_URL ||
  ""
).replace(/\/+$/, "");

/** Build a public URL for a brand asset stored in R2 (or relative fallback if unset). */
export function brandAssetUrl(assetPath) {
  const clean = String(assetPath ?? "").replace(/^\/+/, "");
  return R2_BASE ? `${R2_BASE}/${clean}` : `/${clean}`;
}

/** Shown whenever a product has no usable photo of its own. */
export const FALLBACK_PRODUCT_IMAGE = brandAssetUrl("assets/mascott.PNG");

/**
 * First usable photo, or the brand fallback.
 *
 * @param {unknown} images product images (or anything unexpected)
 * @returns {string} a src that is always safe for next/image
 */
export function primaryImage(images) {
  if (Array.isArray(images)) {
    const first = images.find((s) => typeof s === "string" && s.trim().length > 0);
    if (first) return first;
  }
  return FALLBACK_PRODUCT_IMAGE;
}

/**
 * Append an uploaded photo url to the form's image list.
 *
 * @param {unknown} images current list (or anything unexpected)
 * @param {unknown} url uploaded photo url
 * @returns {string[]} new list, unchanged when the url is blank
 */
export function appendImage(images, url) {
  const list = Array.isArray(images) ? images : [];
  if (typeof url !== "string" || url.trim().length === 0) return [...list];
  return [...list, url];
}

/**
 * Derive the ~500px WebP thumbnail URL from a stored `_full.webp` URL.
 * Legacy URLs without `_full.webp` are returned unchanged.
 */
export function thumbImage(url) {
  if (typeof url !== "string" || url.trim().length === 0) return FALLBACK_PRODUCT_IMAGE;
  return url.endsWith("_full.webp") ? `${url.slice(0, -"_full.webp".length)}_thumb.webp` : url;
}

/**
 * Derive the ~1400px WebP full-res URL from a stored `_thumb.webp` URL.
 * Legacy or already-full URLs are returned unchanged.
 */
export function fullImage(url) {
  if (typeof url !== "string" || url.trim().length === 0) return FALLBACK_PRODUCT_IMAGE;
  return url.endsWith("_thumb.webp") ? `${url.slice(0, -"_thumb.webp".length)}_full.webp` : url;
}
