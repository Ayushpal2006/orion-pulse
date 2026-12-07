-- Apka Bill production upgrade, 2026-12-07 (migrations 0026, 0027, 0028).
-- Only ADDS columns, one table and indexes. No existing row is moved or deleted.
-- Safe to run twice. Run in the Neon SQL editor BEFORE merging feat/pos-upgrade-dec to main.
--
-- STEP 1: run this SELECT alone first. It must return 0 rows.
--   If it returns rows, stop: two sales in one store share an invoice number. Send me the output.
--
--   SELECT store_id, invoice_number, count(*) FROM sales
--   GROUP BY store_id, invoice_number HAVING count(*) > 1;
--
-- STEP 2: run everything below. It is one transaction: on any error nothing changes.

BEGIN;

-- ===== 0026_unique_sales_invoice_number =====
-- One invoice number per store. store_id is a global serial and NOT NULL, so (store_id, invoice_number)
-- is as strict as (organization_id, store_id, invoice_number) and also covers rows where organization_id is NULL.
-- Check first, on production, that this returns no rows:
--   SELECT store_id, invoice_number, count(*) FROM sales GROUP BY 1, 2 HAVING count(*) > 1;
-- The unique index replaces the old non-unique one on the same columns, so each sale writes one index entry, not two.
CREATE UNIQUE INDEX IF NOT EXISTS "idx_sales_store_invoice_unique" ON "sales" ("store_id", "invoice_number");
-- Drop the old index only once the unique one exists (safe if pasted into an editor that does not stop on error).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_sales_store_invoice_unique') THEN
    DROP INDEX IF EXISTS "idx_sales_invoice_number";
  END IF;
END $$;


-- ===== 0027_loyalty_and_customer_credit =====
-- Loyalty points and udhaar (customer credit). All money in integer paise.
-- customers.credit_balance = what the customer still owes the store (sum of unpaid bill balances minus payments).
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "loyalty_points" integer DEFAULT 0 NOT NULL;
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "credit_balance" integer DEFAULT 0 NOT NULL;
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "loyalty_points_earned" integer DEFAULT 0 NOT NULL;
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "loyalty_points_redeemed" integer DEFAULT 0 NOT NULL;
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "loyalty_discount" integer DEFAULT 0 NOT NULL;
CREATE TABLE IF NOT EXISTS "customer_payments" (
  "id" serial PRIMARY KEY,
  "organization_id" integer NOT NULL REFERENCES "organizations"("id"),
  "store_id" integer NOT NULL REFERENCES "stores"("id"),
  "customer_id" integer NOT NULL REFERENCES "customers"("id"),
  "amount" integer NOT NULL,
  "payment_method" text DEFAULT 'Cash' NOT NULL,
  "notes" text,
  "balance_after" integer NOT NULL,
  "created_by" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_customer_payments_customer" ON "customer_payments" ("customer_id", "created_at");
-- Dues list reads only customers who owe money; the partial index keeps it small.
CREATE INDEX IF NOT EXISTS "idx_customers_store_due" ON "customers" ("store_id", "credit_balance") WHERE "credit_balance" > 0;
-- Carry over unpaid balances already recorded on completed bills (not the shared walk-in record).
UPDATE "customers" c SET "credit_balance" = d.due
  FROM (SELECT customer_id, sum(balance) AS due FROM sales WHERE status = 'COMPLETED' AND balance > 0 GROUP BY customer_id) d
  WHERE d.customer_id = c.id AND coalesce(c.is_system, 0) = 0 AND coalesce(c.phone, '') <> '0000000000' AND c.credit_balance = 0;


-- ===== 0028_admin_pin =====
-- 4-digit admin PIN for "Switch to admin" on a cashier's device, plus two security questions to
-- reset a forgotten PIN. Only bcrypt hashes are stored (answers are lower-cased and trimmed first).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "admin_pin_hash" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "security_questions" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "pin_updated_at" timestamp;

-- Lockout after wrong PINs counts recent failures; this partial index holds only those rows, not every sale's audit row.
CREATE INDEX IF NOT EXISTS "idx_audit_pin_failures" ON "audit_logs" ("store_id", "created_at") WHERE "action" IN ('ELEVATE_FAILED', 'PIN_RESET_FAILED');

COMMIT;
