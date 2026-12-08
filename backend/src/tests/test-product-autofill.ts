/**
 * Auto category from product names (LOCAL DB ONLY): set on create, backfill keeps real categories.
 * Run: DATABASE_URL=postgresql://postgres:postgres@localhost:5433/orion TZ=UTC bun src/tests/test-product-autofill.ts
 */
import assert from "assert";
import { env } from "../config/env";
import { getPool } from "../db";
import { storeStorage } from "../db/context";
import { ProductService } from "../services/product.service";
import { ProductAutofillService, nameTile } from "../services/product-autofill.service";
import { guessCategory, isUnsetCategory } from "../utils/auto-category";

const url = process.env.DATABASE_URL || env.DATABASE_URL;
if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)[:/]/.test(url)) { console.error("REFUSING non-local DB"); process.exit(1); }
const RUN = Date.now().toString().slice(-7);

async function main() {
  assert.strictEqual(guessCategory("Amul Butter 500g"), "Dairy");
  assert.strictEqual(guessCategory("Ultra premium shoes"), "Footwear");
  assert.strictEqual(guessCategory("Mobicrewn data cable 100wt"), "Mobile Accessories");
  assert.strictEqual(guessCategory("Pendrive 32GB"), "Mobile Accessories", "pen must not match pendrive");
  assert.strictEqual(guessCategory("Hemmer flow"), null);
  assert.ok(isUnsetCategory("General") && isUnsetCategory(null) && !isUnsetCategory("Shoes"));
  assert.ok(Buffer.from(nameTile("Bn56 <x>").split(",")[1], "base64").toString().includes("Bn56 &#60;x&#62;"), "tile escapes the name");
  console.log("PASS category rules and name tile");

  await storeStorage.run({ organizationId: 1, currentStoreId: 1, userId: 1, role: "admin" } as any, async () => {
    const svc = new ProductService();
    const base = { purchase_price: 0, selling_price: 1000, stock: 1, gst: 0 } as any;
    const a = await svc.create({ ...base, name: `Tata Tea ${RUN}`, sku: `AF1${RUN}`, category: "General" });
    const b = await svc.create({ ...base, name: `Belt ${RUN}`, sku: `AF2${RUN}`, category: "My Belts" });
    assert.strictEqual(a.category, "Beverages", "create fills a General category");
    assert.strictEqual(b.category, "My Belts", "create keeps the shop's own category");

    await getPool().query("update products set category = 'General' where id = $1", [b.id]);
    await getPool().query("update products set category = null where id = $1", [a.id]);
    const changed = await new ProductAutofillService().fillCategories();
    assert.ok(changed >= 2);
    const rows = (await getPool().query("select id, category from products where id = any($1)", [[a.id, b.id]])).rows;
    assert.deepStrictEqual(Object.fromEntries(rows.map((r: any) => [r.id, r.category])), { [a.id]: "Beverages", [b.id]: "Accessories" });
    await getPool().query("update products set is_active = 0 where id = any($1)", [[a.id, b.id]]);
    console.log("PASS create and backfill categories from names");
  });
  console.log("ALL PASSED");
}
main().catch((e) => { console.error("FAILED:", e.message); process.exitCode = 1; })
  .finally(async () => { await getPool().end().catch(() => {}); process.exit(process.exitCode || 0); });
