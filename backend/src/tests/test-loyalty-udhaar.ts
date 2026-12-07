/**
 * Loyalty points + udhaar (LOCAL DB ONLY): earn, redeem, credit on partial payment, payment collection,
 * walk-in rejection, and reversal on void.
 * Run: DATABASE_URL=postgresql://postgres:postgres@localhost:5433/orion TZ=UTC bun src/tests/test-loyalty-udhaar.ts
 */
import assert from "assert";
import { env } from "../config/env";
import { db, getPool } from "../db";
import { products } from "../db/schema";
import { storeStorage } from "../db/context";
import { CheckoutService } from "../services/checkout.service";
import { CustomerCreditService } from "../services/customer-credit.service";
import { SalesService } from "../services/sales.service";

const url = process.env.DATABASE_URL || env.DATABASE_URL;
if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)[:/]/.test(url)) { console.error("REFUSING non-local DB"); process.exit(1); }

const RUN = Date.now().toString().slice(-7);
const PHONE = `98${RUN}0`.slice(0, 10);
const KEYS = ["loyalty_enabled", "loyalty_points_per_100", "loyalty_point_value"];
const checkout = new CheckoutService();
const credit = new CustomerCreditService();

async function setSetting(key: string, value: string | null) {
  await getPool().query("delete from settings where store_id = 1 and key = $1", [key]);
  if (value !== null) await getPool().query("insert into settings (store_id, key, value) values (1, $1, $2)", [key, value]);
}
const customer = async () => (await getPool().query(
  "select id, loyalty_points, credit_balance from customers where store_id = 1 and phone = $1", [PHONE])).rows[0];

async function main() {
  const saved = (await getPool().query("select key, value from settings where store_id = 1 and key = any($1)", [KEYS])).rows;
  const ctx = { organizationId: 1, currentStoreId: 1, userId: 1, role: "admin" } as any;
  try {
    await setSetting("loyalty_enabled", "1");
    await setSetting("loyalty_points_per_100", "1");
    await setSetting("loyalty_point_value", "1");

    await storeStorage.run(ctx, async () => {
      const [p] = await db.insert(products).values({ organization_id: 1, store_id: 1, name: `LU${RUN}`, sku: `LU${RUN}`,
        purchase_price: 0, selling_price: 100000, stock: 100, gst: 0, is_active: 1 } as any).returning();
      const item = [{ productId: p.id, quantity: 1 }];

      // ₹1000 bill, ₹600 paid now: ₹400 udhaar, 10 points earned.
      const s1: any = await checkout.executeCheckout({ customerPhone: PHONE, customerName: "Udhaar Test", paymentMethod: "Cash", cashierName: "T", items: item, paidAmount: 600 } as any);
      assert.deepStrictEqual([s1.grandTotal, s1.paidAmount, s1.balance, s1.loyaltyPointsEarned], [1000, 600, 400, 10]);
      let c = await customer();
      assert.deepStrictEqual([c.credit_balance, c.loyalty_points], [40000, 10]);
      console.log("PASS partial payment: ₹400 udhaar, 10 points");

      // Redeem 5 points (₹5): pays ₹995, earns 9.
      const s2: any = await checkout.executeCheckout({ customerPhone: PHONE, paymentMethod: "UPI", cashierName: "T", items: item, redeemPoints: 5 } as any);
      assert.deepStrictEqual([s2.loyaltyDiscount, s2.grandTotal, s2.balance, s2.loyaltyPointsEarned, s2.loyaltyPointsRedeemed], [5, 995, 0, 9, 5]);
      c = await customer();
      assert.strictEqual(c.loyalty_points, 14);
      const row = (await getPool().query("select grand_total, loyalty_discount from sales where id = $1", [s2.saleId])).rows[0];
      assert.deepStrictEqual([Number(row.grand_total), Number(row.loyalty_discount)], [99500, 500]);
      console.log("PASS redeem 5 points: ₹995 charged, 14 points left");

      await assert.rejects(checkout.executeCheckout({ customerPhone: PHONE, paymentMethod: "UPI", cashierName: "T", items: item, redeemPoints: 999 } as any), /only 14 loyalty points/);
      const walkInDue = async () => Number((await getPool().query("select coalesce(sum(credit_balance),0) as d from customers where store_id = 1 and (is_system = 1 or phone = '0000000000')")).rows[0]?.d ?? 0);
      const before = await walkInDue();
      await checkout.executeCheckout({ customerPhone: "0000000000", paymentMethod: "Cash", cashierName: "T", items: item, paidAmount: 100 } as any);
      assert.strictEqual(await walkInDue(), before, "walk-in balance never becomes udhaar");
      console.log("PASS over-redeem is rejected; a walk-in balance is not udhaar");

      // Collect ₹150 of the ₹400.
      const pay = await credit.recordPayment(c.id, 150, "Cash", null, "T");
      assert.strictEqual(pay.balanceAfter, 250);
      await assert.rejects(credit.recordPayment(c.id, 300, "Cash", null, "T"), /more than the due/);
      const ledger = await credit.getLedger(c.id);
      assert.strictEqual(ledger.customer.credit_balance, 250);
      assert.deepStrictEqual(ledger.entries.map((e) => e.type).sort(), ["BILL", "PAYMENT"]);
      const dues = await credit.listDues();
      assert.ok(dues.some((d) => d.id === c.id && d.credit_balance === 250));
      console.log("PASS payment ₹150: due ₹250, ledger and dues list correct");

      // Void the udhaar bill: its ₹400 due and 10 points come off.
      await new SalesService().voidInvoice(s1.saleId, "test", "T", 1);
      c = await customer();
      assert.deepStrictEqual([c.credit_balance, c.loyalty_points], [-15000, 4]);
      console.log("PASS void reverses udhaar (now ₹150 advance) and points");

      // A bill from before the upgrade has a balance but credit_added = 0: voiding it leaves udhaar alone.
      const s3: any = await checkout.executeCheckout({ customerPhone: PHONE, customerName: "Udhaar Test", paymentMethod: "Cash", cashierName: "T", items: item, paidAmount: 700 } as any);
      await getPool().query("update sales set credit_added = 0 where id = $1", [s3.saleId]);
      await getPool().query("update customers set credit_balance = credit_balance - 30000 where id = $1", [c.id]);
      const dueBefore = (await customer()).credit_balance;
      const ledger2: any = await new CustomerCreditService().getLedger(c.id);
      assert.ok(!ledger2.entries.some((e: any) => e.invoice === s3.invoice), "old bill not in udhaar ledger");
      await new SalesService().voidInvoice(s3.saleId, "test", "T", 1);
      assert.strictEqual((await customer()).credit_balance, dueBefore, "voiding an old bill does not touch udhaar");
      console.log("PASS old bills (no credit_added) never change udhaar");
    });
    console.log("ALL PASSED");
  } finally {
    for (const k of KEYS) await setSetting(k, saved.find((r: any) => r.key === k)?.value ?? null);
  }
}
main().catch((e) => { console.error("FAILED:", e.message); process.exitCode = 1; })
  .finally(async () => { await getPool().end().catch(() => {}); process.exit(process.exitCode || 0); });
