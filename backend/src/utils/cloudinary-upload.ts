import { createHash } from "crypto";

/**
 * Signed Cloudinary upload over plain fetch (works in Node and in the Cloudflare Worker; the
 * Node SDK uploader expects a file path). Reads env at call time because the Worker fills
 * process.env per request.
 */
export function getCloudinaryCreds(): { cloud: string; key: string; secret: string } | null {
  const url = process.env.CLOUDINARY_URL || "";
  const m = url.match(/^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/);
  if (m) return { key: m[1], secret: m[2], cloud: m[3] };
  const cloud = process.env.CLOUDINARY_CLOUD_NAME, key = process.env.CLOUDINARY_API_KEY, secret = process.env.CLOUDINARY_API_SECRET;
  return cloud && key && secret ? { cloud, key, secret } : null;
}

export function signCloudinaryParams(params: Record<string, string | number>, secret: string): string {
  const toSign = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&");
  return createHash("sha1").update(toSign + secret).digest("hex");
}

/** Uploads a data URL (or https URL) under a fixed public id, replacing the previous file. Returns secure_url. */
export async function uploadImageToCloudinary(file: string, folder: string, publicId: string): Promise<string> {
  const c = getCloudinaryCreds();
  if (!c) throw new Error("Cloudinary is not configured");
  const params = { folder, invalidate: "true", overwrite: "true", public_id: publicId, timestamp: Math.floor(Date.now() / 1000) };
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, String(v));
  form.append("file", file);
  form.append("api_key", c.key);
  form.append("signature", signCloudinaryParams(params, c.secret));
  const res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(c.cloud)}/image/upload`, { method: "POST", body: form });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.secure_url) throw new Error(`Cloudinary upload failed: ${body?.error?.message || res.status}`);
  return body.secure_url;
}
