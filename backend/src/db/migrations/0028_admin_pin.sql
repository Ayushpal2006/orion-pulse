-- 4-digit admin PIN for "Switch to admin" on a cashier's device, plus two security questions to
-- reset a forgotten PIN. Only bcrypt hashes are stored (answers are lower-cased and trimmed first).
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "admin_pin_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "security_questions" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "pin_updated_at" timestamp;
--> statement-breakpoint
-- Lockout after wrong PINs counts recent failures; this partial index holds only those rows, not every sale's audit row.
CREATE INDEX IF NOT EXISTS "idx_audit_pin_failures" ON "audit_logs" ("store_id", "created_at") WHERE "action" IN ('ELEVATE_FAILED', 'PIN_RESET_FAILED');
