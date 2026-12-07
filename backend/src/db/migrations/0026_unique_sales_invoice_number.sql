-- One invoice number per store. store_id is a global serial and NOT NULL, so (store_id, invoice_number)
-- is as strict as (organization_id, store_id, invoice_number) and also covers rows where organization_id is NULL.
-- Check first, on production, that this returns no rows:
--   SELECT store_id, invoice_number, count(*) FROM sales GROUP BY 1, 2 HAVING count(*) > 1;
-- The unique index replaces the old non-unique one on the same columns, so each sale writes one index entry, not two.
CREATE UNIQUE INDEX IF NOT EXISTS "idx_sales_store_invoice_unique" ON "sales" ("store_id", "invoice_number");--> statement-breakpoint
-- Drop the old index only once the unique one exists (safe if pasted into an editor that does not stop on error).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_sales_store_invoice_unique') THEN
    DROP INDEX IF EXISTS "idx_sales_invoice_number";
  END IF;
END $$;
