import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../../lib/guards.js";
import { isAdminRole } from "../../../../../lib/roles.js";
import { saveImageVariants, MAX_BULK_IMAGE_BYTES } from "../../../../../lib/storage.js";

/**
 * Single-file server-side R2 upload endpoint for bulk imports.
 * Used automatically when direct browser-to-R2 presigned PUT is blocked by
 * bucket CORS, while still keeping per-request payloads small (one image at a time)
 * so 1.5GB+ batches succeed without hitting memory or proxy limits.
 */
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

  const file = formData.get("file");
  if (!file || typeof file.arrayBuffer !== "function") {
    return NextResponse.json({ ok: false, error: "No image file provided." }, { status: 400 });
  }
  if (file.size <= 0) {
    return NextResponse.json({ ok: false, error: "Image file is empty." }, { status: 400 });
  }
  if (file.size > MAX_BULK_IMAGE_BYTES) {
    return NextResponse.json(
      { ok: false, error: `"${file.name}" exceeds 25MB limit.` },
      { status: 400 },
    );
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const { fullUrl, thumbUrl } = await saveImageVariants(buffer, file.name || "upload.png", {
      maxBytes: MAX_BULK_IMAGE_BYTES,
      key: file.name || "upload.png",
      folder: "phtotoshoot",
    });
    return NextResponse.json({ ok: true, publicUrl: fullUrl, thumbUrl });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Upload failed." },
      { status: 500 },
    );
  }
}
