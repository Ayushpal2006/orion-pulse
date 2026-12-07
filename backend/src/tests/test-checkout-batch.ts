/**
 * Batched checkout (LOCAL DB ONLY): multi-item cart, the same product twice, stock movements,
 * out-of-stock rollback, and the number of DB queries one sale costs.
 * Run: DATABASE_URL=postgresql://postgres:postgres@localhost:5433/orion TZ=UTC bun src/tests/test-checkout-batch.ts
 */
import assert from "assert";
import { Client } from "pg";
import { env } from "../config/env";
import { db, getPool } from "../db";
import { products } from "../db/schema";
import { storeStorage } from "../db/context";
import { CheckoutService } from "../services/checkout.service";

const url = process.env.DATABASE_URL || env.DATABASE_URL;
if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)[:/]/.test(url)) { console.error("REFUSING non-local DB"); process.exit(1); }

const RUN = `CB${Date.now().toString().slice(-7)}`;
const svc = new CheckoutService();
const mk = async (n: string, stock: number) => (await db.insert(products).values({
  organization_id: 1, store_id: 1, name: `${RUN}-${n}`, sku: `${RUN}-${n}`, purchase_price: 0,
  selling_price: 10000, stock, gst: 0, is_active: 1,
} as any).returning())[0];

// Count every query that reaches Postgres (pool clients and transactions all go through Client.query).
let queries = 0;
const origQuery = (Client.prototype as any).query;
(Client.prototype as any).query = function (...args: any[]) { queries++; return origQuery.apply(this, args); };

async function stock(id: number) {
  return Number((await getPool().query("select stock from products where id=$1", [id])).rows[0].stock);
}

async function main() {
  const ctx = { organizationId: 1, currentStoreId: 1, userId: 1, role: "admin" } as any;
  await storeStorage.run(ctx, async () => {
    const a = await mk("A", 10), b = await mk("B", 10), c = await mk("C", 10);

    // 5 lines, product A twice.
    queries = 0;
    const res: any = await svc.executeCheckout({ customerPhone: "0000000000", paymentMethod: "Cash", cashierName: "T",
      items: [
        { productId: a.id, quantity: 2 }, { productId: b.id, quantity: 1 }, { productId: a.id, quantity: 3 },
        { productId: c.id, quantity: 4 }, { productId: b.id, quantity: 1 },
      ] } as any);
    const saleQueries = queries;
    assert.deepStrictEqual([await stock(a.id), await stock(b.id), await stock(c.id)], [5, 8, 6], "stock deducted per product");
    assert.strictEqual(res.grandTotal, 1100, "11 units x ₹100");
    assert.strictEqual(res.items.length, 5);

    const mv = (await getPool().query(
      "select product_id, quantity, previous_stock, new_stock from inventory_movements where reference_id=$1 order by id", [res.invoice])).rows;
    assert.deepStrictEqual(mv.filter((m: any) => m.product_id === a.id).map((m: any) => [m.previous_stock, m.new_stock]), [[10, 8], [8, 5]],
      "movements for a repeated product stay sequential");
    assert.strictEqual(mv.length, 5);
    const logs = (await getPool().query("select count(*)::int n from inventory_logs where reference=$1", [res.invoice])).rows[0].n;
    assert.strictEqual(logs, 5);
    console.log(`PASS 5-line cart: stock, totals, movements. DB queries for the sale: ${saleQueries}`);
    assert.ok(saleQueries <= 20, `expected <= 20 queries per sale, got ${saleQueries}`);

    // Out of stock: whole sale rolls back, nothing deducted.
    const before = (await getPool().query("select count(*)::int n from sales")).rows[0].n;
    await assert.rejects(
      svc.executeCheckout({ customerPhone: "0000000000", paymentMethod: "Cash", cashierName: "T",
        items: [{ productId: b.id, quantity: 1 }, { productId: c.id, quantity: 7 }] } as any),
      /Cannot adjust stock below zero/
    );
    assert.deepStrictEqual([await stock(b.id), await stock(c.id)], [8, 6], "rollback keeps stock");
    assert.strictEqual((await getPool().query("select count(*)::int n from sales")).rows[0].n, before, "no sale row on failure");
    console.log("PASS out-of-stock rolls back the whole sale");

    // Unknown product id.
    await assert.rejects(
      svc.executeCheckout({ customerPhone: "0000000000", paymentMethod: "Cash", cashierName: "T",
        items: [{ productId: 999999999, quantity: 1 }] } as any),
      /not found/
    );
    console.log("PASS unknown product is rejected");
  });
  console.log("ALL PASSED");
}
main().catch(e => { console.error("FAILED:", e.message); process.exitCode = 1; })
  .finally(async () => { await getPool().end().catch(() => {}); process.exit(process.exitCode || 0); });
