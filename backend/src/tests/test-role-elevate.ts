// Local-only: "Switch to admin" on a cashier's device. Only an owner/admin of the same org (or this
// store's manager) unlocks, with their own password; the token is scoped to the cashier's store.
// Run: DATABASE_URL=postgresql://postgres:postgres@localhost:5433/orion bun src/tests/test-role-elevate.ts
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { Pool } from "pg";

const url = process.env.DATABASE_URL || "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) { console.error("REFUSING non-local DB"); process.exit(1); }
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "elevate-" + crypto.randomBytes(24).toString("hex");
process.env.ALLOWED_ORIGINS = "http://elevate.local";
process.env.SUPER_ADMIN_PASSWORD = "sa-" + crypto.randomBytes(12).toString("hex");

const pool = new Pool({ connectionString: url });
const tag = "elev" + Date.now();

async function main() {
  const { app } = await import("../app");
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Fresh client IP per request: this test makes more /api/auth calls than the 30-per-15-min IP limit.
  // The PIN lockout under test is counted in the database, not per IP.
  let ipSeq = 0;
  const ip = () => ({ "cf-connecting-ip": `10.0.${Math.floor(ipSeq / 250)}.${ipSeq++ % 250}` });
  const call = (method: string, p: string, token?: string, body?: any) =>
    fetch(base + p, { method, headers: { "Content-Type": "application/json", ...ip(), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });

  const ids = { orgs: [] as number[], stores: [] as number[], users: [] as number[] };
  try {
    const mkOrg = async (n: string) => (await pool.query("insert into organizations (name, slug, status) values ($1,$2,'active') returning id", [n, n])).rows[0].id as number;
    const mkStore = async (org: number, n: string) => (await pool.query("insert into stores (organization_id, name, code) values ($1,$2,$3) returning id", [org, n, n.toUpperCase()])).rows[0].id as number;
    const mkUser = async (org: number, store: number, role: string, pw: string) => {
      const email = `${role.toLowerCase()}.${crypto.randomBytes(3).toString("hex")}.${tag}@test.local`;
      ids.users.push((await pool.query("insert into users (organization_id, store_id, name, email, password_hash, role, is_active, status) values ($1,$2,$3,$4,$5,$6,1,'active') returning id",
        [org, store, role, email, await bcrypt.hash(pw, 4), role])).rows[0].id);
      return email;
    };
    const orgA = await mkOrg(`${tag}-a`), orgB = await mkOrg(`${tag}-b`); ids.orgs.push(orgA, orgB);
    const storeA1 = await mkStore(orgA, `${tag}-a1`), storeA2 = await mkStore(orgA, `${tag}-a2`), storeB = await mkStore(orgB, `${tag}-b1`);
    ids.stores.push(storeA1, storeA2, storeB);
    const cashier = await mkUser(orgA, storeA1, "Cashier", "cash-pw");
    const owner = await mkUser(orgA, storeA2, "owner", "owner-pw");
    await mkUser(orgA, storeA2, "Manager", "other-store-manager-pw");
    const orgBOwnerEmail = await mkUser(orgB, storeB, "owner", "org-b-pw");

    const login = await (await call("POST", "/api/auth/login", undefined, { email: cashier, password: "cash-pw" })).json() as any;
    const cashierToken = login.data.token;
    assert.equal((await call("GET", "/api/users", cashierToken)).status, 403, "cashier cannot list users");

    for (const [pw, why] of [["nope", "wrong password"], ["cash-pw", "cashier's own password"], ["org-b-pw", "other org's owner"], ["other-store-manager-pw", "manager of another store"]]) {
      assert.equal((await call("POST", "/api/auth/elevate", cashierToken, { password: pw })).status, 401, why);
      console.log(`PASS rejected: ${why}`);
    }
    assert.equal((await call("POST", "/api/auth/elevate", undefined, { password: "owner-pw" })).status, 401, "needs a signed-in session");

    const res = await call("POST", "/api/auth/elevate", cashierToken, { password: "owner-pw" });
    assert.equal(res.status, 200);
    const data = (await res.json() as any).data;
    const claims: any = jwt.decode(data.token);
    assert.equal(claims.role, "owner");
    assert.equal(claims.store_id, storeA1, "admin token stays on the cashier's store");
    assert.ok(claims.exp - claims.iat <= 2 * 60 * 60, "short-lived");
    assert.equal((await call("GET", "/api/users", data.token)).status, 200, "unlocked token reaches admin routes");
    console.log("PASS owner password unlocks admin on the cashier's store for 2 hours");

    // ---- 4-digit admin PIN ----
    const clearFailures = () => pool.query("delete from audit_logs where store_id = any($1) and action in ('ELEVATE_FAILED','PIN_RESET_FAILED')", [ids.stores]);
    await clearFailures();
    const ownerToken = ((await (await call("POST", "/api/auth/login", undefined, { email: owner, password: "owner-pw" })).json()) as any).data.token;
    const me = async (t: string) => ((await (await call("GET", "/api/auth/me", t)).json()) as any).data.user;
    assert.equal((await me(ownerToken)).has_admin_pin, false);
    const qs = [{ question: "Your first school?", answer: "  Kendriya  Vidyalaya " }, { question: "Mother's village?", answer: "Rampur" }];
    for (const weak of ["1111", "1234", "9876", "12a4", "123"]) {
      assert.equal((await call("POST", "/api/auth/pin", ownerToken, { pin: weak, questions: qs })).status, 400, `weak PIN ${weak}`);
    }
    assert.equal((await call("POST", "/api/auth/pin", cashierToken, { pin: "4826", questions: qs })).status, 403, "cashier has no admin PIN");
    assert.equal((await call("POST", "/api/auth/pin", ownerToken, { pin: "4826", questions: [qs[0]] })).status, 400, "needs two questions");
    assert.equal((await call("POST", "/api/auth/pin", ownerToken, { pin: "4826", questions: qs })).status, 200);
    assert.equal((await me(ownerToken)).has_admin_pin, true);
    console.log("PASS PIN setup: weak PINs and cashiers refused, two questions required");

    assert.equal((await call("POST", "/api/auth/pin", ownerToken, { pin: "7391", questions: qs })).status, 403, "change needs current PIN");
    assert.equal((await call("POST", "/api/auth/pin", ownerToken, { pin: "7391", currentPin: "4826", questions: qs })).status, 200);
    console.log("PASS PIN change needs the current PIN");

    const pinUnlock = await call("POST", "/api/auth/elevate", cashierToken, { pin: "7391" });
    assert.equal(pinUnlock.status, 200, "PIN unlocks");
    assert.equal((jwt.decode(((await pinUnlock.json()) as any).data.token) as any).store_id, storeA1);
    console.log("PASS PIN unlocks admin on the cashier's store");

    for (let i = 0; i < 5; i++) assert.equal((await call("POST", "/api/auth/elevate", cashierToken, { pin: "0420" })).status, 401);
    assert.equal((await call("POST", "/api/auth/elevate", cashierToken, { pin: "7391" })).status, 429, "locked after 5 wrong PINs, even with the right one");
    console.log("PASS 5 wrong PINs lock unlocking for 15 minutes");
    await clearFailures();

    const ownerOnA1 = { "X-Store-Id": String(storeA1) };
    const reset = (body: any) => fetch(base + "/api/auth/pin/reset", { method: "POST", headers: { "Content-Type": "application/json", ...ip(), Authorization: `Bearer ${ownerToken}`, ...ownerOnA1 }, body: JSON.stringify(body) });
    assert.equal((await reset({ answers: ["kendriya vidyalaya", "Delhi"], newPin: "5082" })).status, 403, "wrong answer");
    assert.equal((await reset({ answers: ["KENDRIYA VIDYALAYA", " rampur "], newPin: "5082" })).status, 200, "answers ignore case and spaces");
    assert.equal((await call("POST", "/api/auth/elevate", cashierToken, { pin: "5082" })).status, 200);
    console.log("PASS forgot PIN: security answers (any case/spacing) set a new PIN");

    const sa = ((await (await call("POST", "/api/auth/login", undefined, { email: "superadmin@orion.com", password: process.env.SUPER_ADMIN_PASSWORD })).json()) as any).data.token;
    const ownerId = (await me(ownerToken)).id;
    assert.equal((await call("POST", `/api/super-admin/users/${ownerId}/reset-pin`, ownerToken)).status === 200, false, "org owner cannot use super-admin reset");
    assert.equal((await call("POST", `/api/super-admin/users/${ownerId}/reset-pin`, sa)).status, 200);
    assert.equal((await me(ownerToken)).has_admin_pin, false);
    assert.equal((await call("POST", `/api/super-admin/users/${ownerId}/reset-password`, sa, { newPassword: "new-owner-pw" })).status, 200);
    assert.equal((await call("POST", "/api/auth/login", undefined, { email: owner, password: "new-owner-pw" })).status, 200);
    console.log("PASS super admin clears a PIN and resets a password");

    // ---- Owner hands the device to a cashier; manager PIN ----
    const asStore = (store: number) => ({ "X-Store-Id": String(store) });
    const callOn = (store: number, method: string, p: string, token: string, body?: any) =>
      fetch(base + p, { method, headers: { "Content-Type": "application/json", ...ip(), Authorization: `Bearer ${token}`, ...asStore(store) }, body: body ? JSON.stringify(body) : undefined });
    const owner2 = ((await (await call("POST", "/api/auth/login", undefined, { email: owner, password: "new-owner-pw" })).json()) as any).data.token;
    const targets = ((await (await callOn(storeA1, "GET", "/api/auth/switch-targets", owner2)).json()) as any).data.cashiers;
    assert.equal(targets.length, 1, "one cashier listed for store A1");
    const sw = await callOn(storeA1, "POST", "/api/auth/switch-to-cashier", owner2, { userId: targets[0].id });
    assert.equal(sw.status, 200);
    const swClaims: any = jwt.decode(((await sw.json()) as any).data.token);
    assert.equal(swClaims.role, "Cashier");
    assert.equal(swClaims.store_id, storeA1);
    assert.equal((await call("POST", "/api/auth/switch-to-cashier", cashierToken, { userId: targets[0].id })).status, 403, "cashier cannot switch users");
    const orgBOwner = ((await (await call("POST", "/api/auth/login", undefined, { email: orgBOwnerEmail, password: "org-b-pw" })).json()) as any).data.token;
    assert.equal((await call("POST", "/api/auth/switch-to-cashier", orgBOwner, { userId: targets[0].id })).status, 404, "other org cannot take our cashier");
    console.log("PASS owner switches device to a cashier; cashiers and other orgs refused");

    const mgrEmail = await mkUser(orgA, storeA1, "Manager", "mgr-pw");
    const mgrToken = ((await (await call("POST", "/api/auth/login", undefined, { email: mgrEmail, password: "mgr-pw" })).json()) as any).data.token;
    assert.equal((await me(mgrToken)).has_admin_pin, false, "manager is asked to set a PIN");
    assert.equal((await call("POST", "/api/auth/pin", mgrToken, { pin: "3719", questions: qs })).status, 200);
    const mgrUnlock = await call("POST", "/api/auth/elevate", cashierToken, { pin: "3719" });
    assert.equal(mgrUnlock.status, 200, "manager PIN unlocks on own store");
    assert.equal((jwt.decode(((await mgrUnlock.json()) as any).data.token) as any).role, "Manager");
    console.log("PASS manager sets a PIN and unlocks manager mode on the cashier's device");
    server.close();
  } finally {
    if (ids.users.length) await pool.query("delete from audit_logs where user_id = any($1) or store_id = any($2)", [ids.users, ids.stores]);
    if (ids.users.length) await pool.query("delete from users where id = any($1)", [ids.users]);
    if (ids.stores.length) await pool.query("delete from customers where store_id = any($1)", [ids.stores]);
    if (ids.stores.length) await pool.query("delete from stores where id = any($1)", [ids.stores]);
    if (ids.orgs.length) await pool.query("delete from organizations where id = any($1)", [ids.orgs]);
  }
  console.log("ALL PASSED");
}

main().catch((e) => { console.error("FAILED:", e.message); process.exitCode = 1; }).finally(async () => { await pool.end(); setTimeout(() => process.exit(), 200); });
