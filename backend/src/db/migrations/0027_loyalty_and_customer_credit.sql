-- Loyalty points and udhaar (customer credit). All money in integer paise.
-- customers.credit_balance = udhaar put on by bills (sales.credit_added) minus payments. Starts at 0: old bill balances are not turned into udhaar.
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "loyalty_points" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN IF NOT EXISTS "credit_balance" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "loyalty_points_earned" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "loyalty_points_redeemed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "loyalty_discount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN IF NOT EXISTS "credit_added" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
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
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_customer_payments_customer" ON "customer_payments" ("customer_id", "created_at");--> statement-breakpoint
-- Dues list reads only customers who owe money; the partial index keeps it small.
CREATE INDEX IF NOT EXISTS "idx_customers_store_due" ON "customers" ("store_id", "credit_balance") WHERE "credit_balance" > 0;