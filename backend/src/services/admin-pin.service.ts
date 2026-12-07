import bcrypt from "bcryptjs";
import { and, count, eq, gt } from "drizzle-orm";
import { db } from "../db";
import { audit_logs, users } from "../db/schema";
import { ForbiddenError, NotFoundError, ValidationError } from "../utils/errors";

export const ADMIN_ROLES = ["owner", "admin", "manager"];
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

/** 4 digits, not all the same, not a straight run (1234, 9876). */
export function checkPinStrength(pin: unknown): string {
  const p = String(pin ?? "");
  if (!/^\d{4}$/.test(p)) throw new ValidationError("PIN must be exactly 4 digits");
  const d = p.split("").map(Number);
  const steps = new Set(d.slice(1).map((x, i) => x - d[i]));
  if (steps.size === 1 && [0, 1, -1].includes([...steps][0])) throw new ValidationError("PIN is too easy to guess. Avoid 1111, 1234 or 9876.");
  return p;
}

export const normalizeAnswer = (a: unknown) => String(a ?? "").trim().toLowerCase().replace(/\s+/g, " ");

type StoredQuestion = { q: string; a: string };

/** Counts recent failures for a store (or a user) so a cashier cannot try all 10,000 PINs. */
export async function assertNotLocked(action: "ELEVATE_FAILED" | "PIN_RESET_FAILED", storeId: number, userId?: number) {
  const conds = [eq(audit_logs.action, action), eq(audit_logs.store_id, storeId), gt(audit_logs.created_at, new Date(Date.now() - LOCK_MS))];
  if (userId) conds.push(eq(audit_logs.user_id, userId));
  const [row] = await db.select({ n: count() }).from(audit_logs).where(and(...conds));
  if ((row?.n ?? 0) >= MAX_FAILURES) {
    const err: any = new ValidationError("Too many wrong tries. Wait 15 minutes and try again.");
    err.statusCode = 429;
    throw err;
  }
}

export class AdminPinService {
  private async adminUser(userId: number) {
    const [u] = await db
      .select({ id: users.id, role: users.role, admin_pin_hash: users.admin_pin_hash, security_questions: users.security_questions })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!u) throw new NotFoundError("User not found");
    if (!ADMIN_ROLES.includes(u.role.toLowerCase())) throw new ForbiddenError("Only owners, admins and managers have an admin PIN");
    return u;
  }

  async status(userId: number) {
    const u = await this.adminUser(userId);
    const qs: StoredQuestion[] = u.security_questions ? JSON.parse(u.security_questions) : [];
    return { hasPin: !!u.admin_pin_hash, questions: qs.map((x) => x.q) };
  }

  /** First setup, or change with the current PIN. Always sets two security questions. */
  async setup(userId: number, body: { pin: unknown; currentPin?: unknown; questions: unknown }) {
    const u = await this.adminUser(userId);
    if (u.admin_pin_hash) {
      const ok = await bcrypt.compare(String(body.currentPin ?? ""), u.admin_pin_hash).catch(() => false);
      if (!ok) throw new ForbiddenError("Current PIN is wrong. Use 'Forgot PIN' if you do not remember it.");
    }
    const pin = checkPinStrength(body.pin);
    const qs = Array.isArray(body.questions) ? body.questions : [];
    if (qs.length !== 2) throw new ValidationError("Answer two security questions");
    const cleaned = qs.map((x: any) => ({ q: String(x?.question ?? "").trim().slice(0, 120), a: normalizeAnswer(x?.answer) }));
    if (cleaned.some((x) => !x.q || x.a.length < 2)) throw new ValidationError("Each answer needs at least 2 letters");
    if (cleaned[0].q === cleaned[1].q) throw new ValidationError("Pick two different questions");

    const stored: StoredQuestion[] = await Promise.all(cleaned.map(async (x) => ({ q: x.q, a: await bcrypt.hash(x.a, 10) })));
    await db
      .update(users)
      .set({ admin_pin_hash: await bcrypt.hash(pin, 10), security_questions: JSON.stringify(stored), pin_updated_at: new Date(), updated_at: new Date() })
      .where(eq(users.id, u.id));
  }

  /** Forgot PIN: both answers must match. */
  async resetWithAnswers(userId: number, storeId: number, body: { answers: unknown; newPin: unknown }) {
    const u = await this.adminUser(userId);
    const stored: StoredQuestion[] = u.security_questions ? JSON.parse(u.security_questions) : [];
    if (stored.length !== 2) throw new ValidationError("No security questions set. Ask Apka Bill support to reset your PIN.");
    await assertNotLocked("PIN_RESET_FAILED", storeId, u.id);
    const pin = checkPinStrength(body.newPin);
    const answers = Array.isArray(body.answers) ? body.answers : [];
    const results = await Promise.all(stored.map((s, i) => bcrypt.compare(normalizeAnswer(answers[i]), s.a).catch(() => false)));
    if (!results.every(Boolean)) {
      await db.insert(audit_logs).values({ store_id: storeId, user_id: u.id, action: "PIN_RESET_FAILED", details: "wrong security answers", created_at: new Date() });
      throw new ForbiddenError("Answers do not match");
    }
    await db.update(users).set({ admin_pin_hash: await bcrypt.hash(pin, 10), pin_updated_at: new Date(), updated_at: new Date() }).where(eq(users.id, u.id));
  }
}
