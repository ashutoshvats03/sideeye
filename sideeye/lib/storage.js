/**
 * Product image storage — the single seam for where bytes live.
 *
 * Two backends, selected at runtime by env vars:
 *   - Cloudflare R2 (when R2_ACCOUNT_ID + R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY
 *     + R2_BUCKET_NAME + R2_PUBLIC_URL are set): objects are PUT to R2 and served
 *     from R2_PUBLIC_URL. This is the production path (Vercel/serverless safe).
 *   - Local disk `public/uploads` (fallback when R2 is not configured): v1 VPS path,
 *     used in dev and by the storage tests via the `{ dir }` override.
 *
 * Nothing else in the app learns where bytes live: callers use only
 * `saveImage(buffer, originalName)` → public URL and `deleteImage(url)`.
 */
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { join, basename, extname } from "node:path";
import { randomBytes } from "node:crypto";

/** Image extensions we accept from admin uploads. Lowercase, with dot. */
export const ALLOWED_IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"];

/** Sane per-file cap for server-action single uploads: 5 MiB. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Per-file cap for direct-to-R2 bulk uploads: 25 MiB. */
export const MAX_BULK_IMAGE_BYTES = 25 * 1024 * 1024;

/** Immutable 1-year CDN cache header for uploaded R2 objects. */
export const R2_CACHE_CONTROL = "public, max-age=31536000, immutable";

export function sanitizeImageName(original) {
  if (typeof original !== "string" || original.length === 0) {
    throw new Error("Image filename is required.");
  }
  const bare = basename(original);
  const ext = extname(bare).toLowerCase();
  if (!ALLOWED_IMAGE_EXTENSIONS.includes(ext)) {
    throw new Error(`Unsupported image type "${ext || "(none)"}".`);
  }
  const stem = bare.slice(0, bare.length - ext.length);
  let base = stem
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  if (!base) base = "image";
  return `${base}${ext}`;
}

export function sanitizeFolder(folder) {
  if (typeof folder !== "string") return "";
  const clean = folder
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^a-zA-Z0-9/_-]+/g, "");
  if (!clean || clean.includes("..")) return "";
  return clean;
}

export function buildStoredFilename(original) {
  const safe = sanitizeImageName(original);
  const prefix = `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
  return `${prefix}-${safe}`;
}

/** True when all R2 env vars are present. */
export function r2Config() {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET_NAME;
  const publicUrl =
    process.env.R2_PUBLIC_DOMAIN ||
    process.env.NEXT_PUBLIC_R2_PUBLIC_DOMAIN ||
    process.env.R2_PUBLIC_URL;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicUrl) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket, publicUrl: publicUrl.replace(/\/+$/, "") };
}

export function isR2Configured() {
  return r2Config() !== null;
}

function resolveUploadsDir(opts) {
  if (opts?.dir && typeof opts.dir === "string") return opts.dir;
  return join(process.cwd(), "public", "uploads");
}

export async function saveImage(buffer, originalName, opts) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  const maxBytes = typeof opts?.maxBytes === "number" ? opts.maxBytes : MAX_IMAGE_BYTES;
  if (bytes.length === 0) throw new Error("Image is empty.");
  if (bytes.length > maxBytes) {
    throw new Error(`Image is too large (max ${Math.round(maxBytes / (1024 * 1024))}MB).`);
  }

  const stored = opts?.key ? sanitizeImageName(opts.key) : buildStoredFilename(originalName);
  const folder = sanitizeFolder(opts?.folder);
  const objectKey = folder ? `${folder}/${stored}` : stored;
  const cfg = r2Config();

  // Test override forces local disk even when R2 is configured.
  if (!cfg || opts?.dir) {
    const dir = resolveUploadsDir(opts);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, stored), bytes);
    return `/uploads/${stored}`;
  }

  const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: objectKey,
      Body: bytes,
      ContentType: mimeTypeFor(stored),
      CacheControl: R2_CACHE_CONTROL,
    }),
  );
  return `${cfg.publicUrl}/${objectKey}`;
}

export async function deleteImage(url, opts) {
  const cfg = r2Config();

  // Local-disk path (legacy /uploads/ URLs or test override).
  if (!cfg || opts?.dir || (typeof url === "string" && url.startsWith("/uploads/"))) {
    if (typeof url !== "string" || !url.startsWith("/uploads/")) return false;
    const name = url.slice("/uploads/".length);
    if (!name || name !== basename(name) || name.includes("\\")) return false;
    const target = join(/*turbopackIgnore: true*/ resolveUploadsDir(opts), name);
    try {
      await unlink(target);
      return true;
    } catch (err) {
      if (err?.code === "ENOENT") return false;
      throw err;
    }
  }

  // R2 path: URL is `${publicUrl}/${key}` (supports optional folder prefix).
  if (typeof url !== "string" || !url.startsWith(cfg.publicUrl + "/")) return false;
  const key = url.slice(cfg.publicUrl.length + 1);
  if (!key || key.includes("..") || key.includes("\\") || key.startsWith("/")) return false;
  const { S3Client, DeleteObjectCommand } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  try {
    await client.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Generate a short-lived presigned PUT URL for direct browser-to-R2 uploads
 * (avoids routing 1.5GB+ bulk image batches through Next.js server memory).
 * Returns `null` when R2 is not configured.
 */
export async function createPresignedUploadUrl(originalName, contentType, opts) {
  const cfg = r2Config();
  if (!cfg) return null;

  const baseKey = opts?.key ? sanitizeImageName(opts.key) : buildStoredFilename(originalName);
  const folder = sanitizeFolder(opts?.folder);
  const key = folder ? `${folder}/${baseKey}` : baseKey;
  const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });

  const command = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
    ContentType: contentType || mimeTypeFor(key),
    CacheControl: R2_CACHE_CONTROL,
  });
  const uploadUrl = await getSignedUrl(client, command, { expiresIn: 900 });
  return {
    key,
    uploadUrl,
    publicUrl: `${cfg.publicUrl}/${key}`,
    contentType: contentType || mimeTypeFor(key),
  };
}

/**
 * Convert an uploaded image into two WebP variants using `sharp` and store both:
 *   - `<stem>_thumb.webp` (500px wide, q80) for listing grids & admin previews
 *   - `<stem>_full.webp`  (1400px wide, q85) for product detail & hover-zoom
 *
 * Returns `{ thumbUrl, fullUrl }`.
 */
export async function saveImageVariants(buffer, originalName, opts) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  const maxBytes = typeof opts?.maxBytes === "number" ? opts.maxBytes : MAX_IMAGE_BYTES;
  if (bytes.length === 0) throw new Error("Image is empty.");
  if (bytes.length > maxBytes) {
    throw new Error(`Image is too large (max ${Math.round(maxBytes / (1024 * 1024))}MB).`);
  }

  const safeName = sanitizeImageName(originalName);
  const ext = extname(safeName);
  const baseStem = safeName.slice(0, safeName.length - ext.length);
  const prefix = opts?.key
    ? baseStem
    : `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}-${baseStem}`;

  const sharp = (await import("sharp")).default;
  const [thumbBuf, fullBuf] = await Promise.all([
    sharp(bytes)
      .rotate()
      .resize({ width: 500, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer(),
    sharp(bytes)
      .rotate()
      .resize({ width: 1400, withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer(),
  ]);

  const [thumbUrl, fullUrl] = await Promise.all([
    saveImage(thumbBuf, `${prefix}_thumb.webp`, { ...opts, key: `${prefix}_thumb.webp` }),
    saveImage(fullBuf, `${prefix}_full.webp`, { ...opts, key: `${prefix}_full.webp` }),
  ]);

  return { thumbUrl, fullUrl };
}

/**
 * Extract the R2 object key from a full R2 public URL, or null if not an R2 URL.
 */
export function r2KeyFromUrl(url) {
  if (typeof url !== "string" || !url) return null;
  const cfg = r2Config();
  if (cfg && url.startsWith(cfg.publicUrl + "/")) {
    return url.slice(cfg.publicUrl.length + 1);
  }
  try {
    const u = new URL(url);
    return u.pathname.replace(/^\/+/, "") || null;
  } catch {
    return null;
  }
}

/**
 * Build the deterministic expected R2 URL (or local fallback) for an Excel `picture_name`
 * when importing Excel-only without uploading image bytes yet.
 */
export function buildExpectedR2ImageUrl(angleId, folder = "phtotoshoot") {
  const raw = String(angleId || "").trim();
  const hasExt = ALLOWED_IMAGE_EXTENSIONS.includes(extname(raw).toLowerCase());
  const safeName = sanitizeImageName(hasExt ? raw : `${raw}.png`);
  const ext = extname(safeName);
  const stem = safeName.slice(0, safeName.length - ext.length);
  const fileKey = `${stem}_full.webp`;
  const cleanFolder = sanitizeFolder(folder);
  const objectKey = cleanFolder ? `${cleanFolder}/${fileKey}` : fileKey;
  const cfg = r2Config();
  if (cfg) return `${cfg.publicUrl}/${objectKey}`;
  return `https://pending-r2.local/${objectKey}`;
}

/**
 * Check whether an image URL has a matching object key in the R2 bucket key set.
 * Matches exact key, `_thumb.webp` variant, raw `.png`/`.jpg`/`.webp` key, or root-level key.
 */
export function hasR2ImageForUrl(url, r2Keys) {
  if (!r2Keys || typeof r2Keys.has !== "function") return false;
  const key = r2KeyFromUrl(url);
  if (!key) return false;
  if (r2Keys.has(key)) return true;

  const lower = key.toLowerCase();
  if (r2Keys.has(lower)) return true;

  // Check without folder prefix (in case uploaded directly to bucket root)
  const bare = key.includes("/") ? key.split("/").pop() : key;
  if (bare && (r2Keys.has(bare) || r2Keys.has(bare.toLowerCase()))) return true;

  // If URL is `_full.webp`, also accept raw extension or `_thumb.webp`
  if (/_full\.webp$/i.test(key)) {
    const stemKey = key.replace(/_full\.webp$/i, "");
    const stemBare = bare ? bare.replace(/_full\.webp$/i, "") : "";
    const candidates = [
      `${stemKey}_thumb.webp`,
      `${stemKey}.webp`,
      `${stemKey}.png`,
      `${stemKey}.jpg`,
      `${stemKey}.jpeg`,
    ];
    if (stemBare) {
      candidates.push(
        `${stemBare}_full.webp`,
        `${stemBare}_thumb.webp`,
        `${stemBare}.webp`,
        `${stemBare}.png`,
        `${stemBare}.jpg`,
        `${stemBare}.jpeg`,
      );
    }
    for (const c of candidates) {
      if (r2Keys.has(c) || r2Keys.has(c.toLowerCase())) return true;
    }
  }

  return false;
}

/**
 * List all object keys in the configured R2 bucket (optionally under a prefix).
 * Returns a Set<string> containing both original and lowercase keys for O(1) lookup.
 */
export async function listR2Keys(prefix = "") {
  const cfg = r2Config();
  if (!cfg) return new Set();

  const { S3Client, ListObjectsV2Command } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });

  const keys = new Set();
  let continuationToken;
  const cleanPrefix = sanitizeFolder(prefix);

  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: cfg.bucket,
        Prefix: cleanPrefix ? `${cleanPrefix}/` : undefined,
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of res.Contents ?? []) {
      if (obj.Key) {
        keys.add(obj.Key);
        keys.add(obj.Key.toLowerCase());
      }
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);

  return keys;
}

/**
 * List public R2 URLs for all image objects under a folder prefix (e.g. "banner").
 * Returns sorted URLs with properly URI-encoded path segments.
 */
export async function listR2PublicUrls(prefix = "") {
  const cfg = r2Config();
  if (!cfg) return [];

  const { S3Client, ListObjectsV2Command } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });

  const keys = [];
  let continuationToken;
  const cleanPrefix = sanitizeFolder(prefix);

  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: cfg.bucket,
        Prefix: cleanPrefix ? `${cleanPrefix}/` : undefined,
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of res.Contents ?? []) {
      const key = obj.Key;
      if (!key || key.endsWith("/")) continue;
      if (!ALLOWED_IMAGE_EXTENSIONS.includes(extname(key).toLowerCase())) continue;
      keys.push(key);
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);

  keys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  return keys.map(
    (key) => `${cfg.publicUrl}/${key.split("/").map(encodeURIComponent).join("/")}`,
  );
}

function mimeTypeFor(name) {
  const ext = extname(name).toLowerCase();
  return (
    {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".webp": "image/webp",
      ".gif": "image/gif",
      ".avif": "image/avif",
    }[ext] || "application/octet-stream"
  );
}
