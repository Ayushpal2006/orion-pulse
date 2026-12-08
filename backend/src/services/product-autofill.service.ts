import { productRepository } from "../repositories";
import { getTenantContext } from "../db/context";
import { guessCategory, isUnsetCategory, photoSearchTerms } from "../utils/auto-category";
import { getCloudinaryCreds, uploadImageToCloudinary } from "../utils/cloudinary-upload";
import { logger } from "../logger/logger";

const UA = "ApkaBillPOS/1.0 (product photo autofill)";
// Wikipedia article for words whose plain article is not the item itself.
const WIKI_TITLE: Record<string, string> = {
  belt: "Belt (clothing)", "leather belt": "Belt (clothing)", underwear: "Undergarment", socks: "Sock",
  "usb cable": "Charging cable", "phone charger cable": "Mobile phone charger", "phone battery": "Lithium-ion battery",
  shoes: "Shoe", shorts: "Bermuda shorts", "shorts clothing": "Bermuda shorts", "shirt clothing": "Shirt", folder: "File folder",
  "file folder": "File folder", stationery: "Stationery", "track pants": "Tracksuit", trousers: "Trousers",
  "milk dairy": "Milk", "beverage drink": "Drink", snacks: "Snack", "rice grains": "Rice",
  "fresh vegetables": "Vegetable", "soap toiletries": "Soap", "household cleaning": "Cleaning agent",
  "fast food": "Fast food", "indian thali": "Thali", "tea cup": "Tea", "kathi roll": "Kati roll",
  chips: "Potato chips", atta: "Atta flour", dal: "Dal", oil: "Cooking oil", ghee: "Ghee", "baseball cap": "Cap", notebook: "Notebook", "t-shirt": "T-shirt",
};

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lead picture of the Wikipedia article for a word ("jeans" -> Jeans), as a JPEG/PNG data URL. */
export async function wikipediaPhoto(term: string): Promise<string | null> {
  const title = WIKI_TITLE[term] ?? term.charAt(0).toUpperCase() + term.slice(1);
  const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
  });
  if (!res.ok) return null;
  const page: any = await res.json().catch(() => null);
  const src: string | undefined = page?.type === "standard" ? page?.thumbnail?.source : undefined;
  if (!src || /\.svg/i.test(src) || /logo/i.test(src)) return null; // logos and diagrams are not product photos
  // Wikimedia only serves standard widths; small originals have no 500px copy, so fall back to the given one.
  let img = await fetch(src.replace(/\/\d+px-/, "/500px-"), { headers: { "User-Agent": UA } });
  if (!img.ok) img = await fetch(src, { headers: { "User-Agent": UA } });
  if (!img.ok) return null;
  const type = img.headers.get("content-type") || "image/jpeg";
  if (!/^image\/(jpe?g|png|webp)/.test(type)) return null;
  const bytes = Buffer.from(await img.arrayBuffer());
  return `data:${type.split(";")[0]};base64,${bytes.toString("base64")}`;
}

/** A clean tile with the product's name, for names no photo can be found for. */
export function nameTile(name: string): string {
  const colors = ["#2563eb", "#16a34a", "#db2777", "#ea580c", "#7c3aed", "#0891b2", "#ca8a04"];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const color = colors[h % colors.length];
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const words = name.trim().split(/\s+/);
  const initials = esc(words.slice(0, 2).map((w) => w[0] || "").join("").toUpperCase() || "?");
  const label = esc(name.length > 22 ? `${name.slice(0, 21)}…` : name);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="${color}"/><text x="300" y="320" font-family="Arial,sans-serif" font-size="200" font-weight="700" fill="#fff" text-anchor="middle">${initials}</text><text x="300" y="470" font-family="Arial,sans-serif" font-size="40" fill="#fff" text-anchor="middle">${label}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export class ProductAutofillService {
  /** Fills empty / "General" categories from product names in the current store. Never overwrites a real category. */
  async fillCategories(): Promise<number> {
    let changed = 0;
    for (const p of await productRepository.getAll()) {
      if (!isUnsetCategory(p.category)) continue;
      const category = guessCategory(p.name);
      if (!category) continue;
      await productRepository.update(p.id, { category } as any);
      changed++;
    }
    return changed;
  }

  /**
   * Adds a photo to up to `limit` products without one (keeps each call well under the Workers
   * subrequest cap; the app calls again while `remaining` > 0). Existing photos are never replaced.
   */
  async fillPhotos(limit = 6, exclude: number[] = []): Promise<{ added: number; remaining: number; failedIds: number[] }> {
    if (!getCloudinaryCreds()) throw Object.assign(new Error("Photo upload is not set up yet (Cloudinary)."), { statusCode: 503 });
    const { organizationId, currentStoreId } = getTenantContext();
    const missing = (await productRepository.getAll()).filter(
      (p) => !String(p.image_url || "").trim() && !exclude.includes(p.id),
    );
    let added = 0;
    const failedIds: number[] = [];
    for (const p of missing.slice(0, limit)) {
      try {
        let dataUrl: string | null = null;
        for (const term of photoSearchTerms(p.name)) {
          dataUrl = await wikipediaPhoto(term).catch(() => null);
          if (dataUrl) break;
          await pause(300);
        }
        const uploaded = await uploadImageToCloudinary(
          dataUrl || nameTile(p.name),
          `orion_products/org_${organizationId}/store_${currentStoreId}`,
          `product_${p.id}`,
        );
        // Name tiles are SVG; Cloudinary serves the same asset as PNG, which every phone shows.
        const url = uploaded.replace(/\.svg$/i, ".png");
        await productRepository.update(p.id, { image_url: url } as any);
        added++;
      } catch (e: any) {
        logger.warn(`[autofill] photo failed for product ${p.id}: ${e?.message}`);
        failedIds.push(p.id);
      }
    }
    return { added, remaining: Math.max(0, missing.length - added - failedIds.length), failedIds };
  }
}
