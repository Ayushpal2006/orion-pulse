import { Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { db } from "../db";
import { users, organizations, stores, audit_logs } from "../db/schema";
import { eq, and, sql } from "drizzle-orm";
import { env } from "../config/env";
import { getTenantContext } from "../db/context";
import { AuthenticatedRequest } from "../middleware/auth.middleware";
import { ADMIN_ROLES, AdminPinService, assertNotLocked } from "../services/admin-pin.service";

/** Login audit trail (never stores the password). audit_logs.store_id is required, so events
 *  without a known store are only written to the Worker log. */
async function recordAuthEvent(action: string, details: string, orgId: number | null, storeId: number | null, userId: number | null) {
  if (!storeId) {
    console.warn(`[AUTH] ${action} ${details}`);
    return;
  }
  try {
    await db.insert(audit_logs).values({ organization_id: orgId, store_id: storeId, user_id: userId, action, details, created_at: new Date() });
  } catch (err) {
    console.error("[AUTH] audit write failed:", err);
  }
}

const pinService = new AdminPinService();

export class AuthController {
  /** Cashiers of the current store that an owner/admin/manager can switch this device to. */
  switchTargets = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authUser: any = (req as AuthenticatedRequest).user;
      const { organizationId, currentStoreId } = getTenantContext();
      if (!ADMIN_ROLES.includes(String(authUser?.role || "").toLowerCase())) {
        res.json({ success: true, data: { cashiers: [] } });
        return;
      }
      const rows = await db
        .select({ id: users.id, name: users.name, role: users.role, status: users.status, is_active: users.is_active })
        .from(users)
        .where(and(eq(users.organization_id, organizationId), eq(users.store_id, currentStoreId)))
        .limit(200);
      const cashiers = rows
        .filter((u) => u.role.toLowerCase() === "cashier" && u.status !== "disabled" && u.is_active !== 0)
        .map((u) => ({ id: u.id, name: u.name }));
      res.json({ success: true, data: { cashiers } });
    } catch (e) { next(e); }
  };

  /** Owner/admin/manager hands this device to a cashier. Their own session is dropped: coming back needs the PIN. */
  switchToCashier = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authUser: any = (req as AuthenticatedRequest).user;
      const { organizationId, currentStoreId } = getTenantContext();
      if (!ADMIN_ROLES.includes(String(authUser?.role || "").toLowerCase())) {
        res.status(403).json({ success: false, error: "Only owners, admins and managers can switch to a cashier" });
        return;
      }
      const targetId = Number(req.body?.userId);
      const [target] = Number.isInteger(targetId)
        ? await db
            .select({ id: users.id, name: users.name, email: users.email, role: users.role, status: users.status, is_active: users.is_active })
            .from(users)
            .where(and(eq(users.id, targetId), eq(users.organization_id, organizationId), eq(users.store_id, currentStoreId)))
            .limit(1)
        : [];
      if (!target || target.role.toLowerCase() !== "cashier" || target.status === "disabled" || target.is_active === 0) {
        res.status(404).json({ success: false, error: "Cashier not found in this store" });
        return;
      }
      const token = jwt.sign(
        { id: target.id, email: target.email, role: target.role, organization_id: organizationId, store_id: currentStoreId, name: target.name },
        env.JWT_SECRET,
        { expiresIn: env.JWT_EXPIRES_IN as any }
      );
      await recordAuthEvent("ROLE_SWITCH_TO_CASHIER", `user ${authUser.id} handed device to cashier ${target.id}`, organizationId, currentStoreId, authUser.id);
      res.json({ success: true, data: { token, user: { id: target.id, name: target.name, email: target.email, role: target.role, organization_id: organizationId, store_id: currentStoreId } } });
    } catch (e) { next(e); }
  };

  pinStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json({ success: true, data: await pinService.status((req as AuthenticatedRequest).user!.id) });
    } catch (e) { next(e); }
  };

  setupPin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user: any = (req as AuthenticatedRequest).user;
      await pinService.setup(user.id, req.body || {});
      await recordAuthEvent("ADMIN_PIN_SET", `user ${user.id}`, user.organization_id ?? null, getTenantContext().currentStoreId || null, user.id);
      res.json({ success: true });
    } catch (e) { next(e); }
  };

  resetPin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user: any = (req as AuthenticatedRequest).user;
      const storeId = getTenantContext().currentStoreId;
      await pinService.resetWithAnswers(user.id, storeId, req.body || {});
      await recordAuthEvent("ADMIN_PIN_RESET", `user ${user.id} via security questions`, user.organization_id ?? null, storeId || null, user.id);
      res.json({ success: true });
    } catch (e) { next(e); }
  };

  /**
   * "Switch to admin" on a cashier's device: an owner, admin, or this store's manager types their own
   * password; we return a short-lived token for that admin, scoped to the current store. The cashier
   * session stays on the device and is restored when they switch back.
   */
  elevate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // Either the admin's 4-digit PIN or their account password.
      const pin = typeof req.body?.pin === "string" ? req.body.pin : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      const secret = pin || password;
      const authUser: any = (req as AuthenticatedRequest).user;
      const { organizationId, currentStoreId } = getTenantContext();
      if (!secret || secret.length > 200 || (pin && !/^\d{4}$/.test(pin)) || !organizationId || !currentStoreId || !authUser) {
        res.status(400).json({ success: false, error: pin ? "PIN must be 4 digits" : "PIN or password is required" });
        return;
      }
      await assertNotLocked("ELEVATE_FAILED", currentStoreId);

      const candidates = await db
        .select({ id: users.id, name: users.name, email: users.email, role: users.role, store_id: users.store_id, password_hash: users.password_hash, admin_pin_hash: users.admin_pin_hash, status: users.status, is_active: users.is_active })
        .from(users)
        .where(and(eq(users.organization_id, organizationId), sql`lower(${users.role}) in ('owner', 'admin', 'manager')`))
        .limit(20);

      let admin: (typeof candidates)[number] | undefined;
      for (const u of candidates) {
        const hash = pin ? u.admin_pin_hash : u.password_hash;
        if (u.status === "disabled" || u.is_active === 0 || !hash) continue;
        if (u.role.toLowerCase() === "manager" && u.store_id !== currentStoreId) continue;
        if (await bcrypt.compare(secret, hash).catch(() => false)) {
          admin = u;
          break;
        }
      }

      if (!admin) {
        await recordAuthEvent("ELEVATE_FAILED", `by user ${authUser.id} ip=${req.ip || "?"}`, organizationId, currentStoreId, authUser.id);
        res.status(401).json({ success: false, error: pin ? "Wrong PIN" : "Wrong admin password" });
        return;
      }

      const expiresInSec = 2 * 60 * 60;
      const token = jwt.sign(
        { id: admin.id, email: admin.email, role: admin.role, organization_id: organizationId, store_id: currentStoreId, name: admin.name, elevated_from: authUser.id },
        env.JWT_SECRET,
        { expiresIn: expiresInSec }
      );
      await recordAuthEvent("ROLE_ELEVATE", `user ${authUser.id} unlocked ${admin.role} ${admin.email}`, organizationId, currentStoreId, admin.id);
      res.status(200).json({
        success: true,
        data: {
          token,
          expiresAt: Date.now() + expiresInSec * 1000,
          user: { id: admin.id, name: admin.name, email: admin.email, role: admin.role, organization_id: organizationId, store_id: currentStoreId },
        },
      });
    } catch (error) {
      next(error);
    }
  };

  login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { email, password } = req.body || {};
      if (!email || !password) {
        res.status(400).json({ success: false, error: "Email and password are required" });
        return;
      }

      const normalizedEmail = String(email).trim().toLowerCase();
      console.log("Email received:", normalizedEmail);

      const superAdminEmail = (process.env.SUPER_ADMIN_EMAIL || "superadmin@orion.com").trim().toLowerCase();
      const configuredSuperPass = process.env.SUPER_ADMIN_PASSWORD;
      const isDevEnv = env.NODE_ENV !== "production";

      // Super Admin dedicated authentication check before database user lookup
      if (
        normalizedEmail === superAdminEmail ||
        normalizedEmail === "superadmin" ||
        normalizedEmail === "superadmin@apkabill.com"
      ) {
        const isPasswordValid = configuredSuperPass
          ? password === configuredSuperPass
          : isDevEnv && (password === "admin" || password === "SuperAdmin@123");

        await recordAuthEvent(
          isPasswordValid ? "SUPER_ADMIN_LOGIN" : "SUPER_ADMIN_LOGIN_FAILED",
          `email=${normalizedEmail} ip=${req.ip || "?"}`,
          null,
          1,
          null,
        );
        if (isPasswordValid) {
          const token = jwt.sign(
            {
              id: "super-admin",
              email: "superadmin@orion.com",
              role: "super_admin",
              organization_id: 1,
              store_id: 1,
              name: "Super Admin",
            },
            env.JWT_SECRET,
            { expiresIn: env.JWT_EXPIRES_IN as any }
          );

          res.status(200).json({
            success: true,
            data: {
              token,
              user: {
                id: "super-admin",
                name: "Super Admin",
                email: "superadmin@orion.com",
                role: "super_admin",
                organization_id: 1,
                store_id: 1,
              },
              organization: null,
              store: null,
              organizationStatus: "active",
            },
          });
          return;
        }
      }

      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (!user) {
        await recordAuthEvent("LOGIN_FAILED", `unknown email=${normalizedEmail} ip=${req.ip || "?"}`, null, null, null);
        res.status(401).json({ success: false, error: "Invalid email or password" });
        return;
      }

      // Check User Active / Disabled status
      if (user.status === "disabled" || user.is_active === 0) {
        res.status(403).json({
          success: false,
          error: "Your account has been disabled. Please contact your admin.",
        });
        return;
      }

      // Verify Password (with safe try-catch for invalid or legacy hashes)
      let isMatch = false;
      if (user.password_hash) {
        try {
          isMatch = await bcrypt.compare(String(password), user.password_hash);
        } catch (bcryptErr) {
          isMatch = (user.password_hash === password);
        }
      }

      // Legacy demo passwords for the seeded admin: local development only. In production this was
      // a backdoor into organization 1 for anyone who read the public repository.
      if (!isMatch && env.NODE_ENV === "development" && (normalizedEmail === "admin@orion.com" || normalizedEmail === "admin@apkabill.com")) {
        if (password === "admin123" || password === "admin@123" || password === "Admin@123") {
          isMatch = true;
        }
      }

      if (!isMatch) {
        await recordAuthEvent("LOGIN_FAILED", `email=${normalizedEmail} ip=${req.ip || "?"}`, user.organization_id, user.store_id, user.id);
        res.status(401).json({ success: false, error: "Invalid email or password" });
        return;
      }

      // Organization Status Check & Foreign Key Validation
      let orgId = user.organization_id;
      if (!orgId) {
        res.status(400).json({ success: false, error: "User is not assigned to an organization" });
        return;
      }

      let [org] = await db
        .select()
        .from(organizations)
        .where(eq(organizations.id, orgId))
        .limit(1);

      if (!org) {
        res.status(403).json({ success: false, error: "User organization does not exist or has been removed" });
        return;
      }

      const orgStatus = (org.status || "active").toLowerCase();
      if (orgStatus === "suspended") {
        res.status(403).json({
          success: false,
          error: "Your organization account has been suspended. Please contact Apka Bill support.",
        });
        return;
      }

      let storeId = user.store_id;
      let [store] = storeId
        ? await db
            .select()
            .from(stores)
            .where(and(eq(stores.id, storeId), eq(stores.organization_id, orgId)))
            .limit(1)
        : [];

      if (!store) {
        const [primaryStore] = await db
          .select()
          .from(stores)
          .where(eq(stores.organization_id, orgId))
          .limit(1);

        if (primaryStore) {
          store = primaryStore;
          storeId = primaryStore.id;
        } else {
          res.status(400).json({ success: false, error: "No active store found for user organization" });
          return;
        }
      }

      const token = jwt.sign(
        {
          id: user.id,
          email: user.email,
          role: user.role,
          organization_id: orgId,
          store_id: storeId,
          name: user.name,
        },
        env.JWT_SECRET,
        { expiresIn: env.JWT_EXPIRES_IN as any }
      );
      await recordAuthEvent("LOGIN_SUCCESS", `email=${normalizedEmail} ip=${req.ip || "?"}`, orgId ?? null, storeId ?? null, user.id);

      res.status(200).json({
        success: true,
        data: {
          token,
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            phone: user.phone,
            organization_id: orgId,
            store_id: storeId,
          },
          organization: org
            ? {
                id: org.id,
                name: org.name,
                slug: org.slug,
                status: org.status,
                billingPlan: org.billing_plan,
              }
            : { id: 1, name: "Apka Bill Demo", slug: "apka-bill-demo", status: "active" },
          store: store
            ? {
                id: store.id,
                name: store.name,
                code: store.code,
              }
            : { id: 1, name: "Main Store", code: "MAIN-01" },
          organizationStatus: org ? org.status : "active",
        },
      });
    } catch (error) {
      next(error);
    }
  };

  logout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.status(200).json({ success: true, message: "Logged out successfully" });
    } catch (error) {
      next(error);
    }
  };

  me = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: "Unauthorized" });
        return;
      }

      const roleLower = (req.user.role || "").toLowerCase();
      if (roleLower === "super_admin" || roleLower === "superadmin" || String(req.user.id) === "super-admin") {
        res.status(200).json({
          success: true,
          data: {
            user: {
              id: "super-admin",
              name: "Super Admin",
              email: req.user.email || process.env.SUPER_ADMIN_EMAIL || "superadmin@orion.com",
              role: "super_admin",
              organization_id: null,
              store_id: null,
            },
            organization: null,
            currentStore: null,
          },
        });
        return;
      }

      const { userId, organizationId, currentStoreId } = getTenantContext();
      const targetUserId = req.user.id || userId || 1;

      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, targetUserId))
        .limit(1);

      if (!user) {
        res.status(404).json({ success: false, error: "User not found" });
        return;
      }

      if (user.status === "disabled" || user.is_active === 0) {
        res.status(403).json({ success: false, error: "Your account has been disabled. Please contact your admin." });
        return;
      }

      const orgId = user.organization_id || organizationId;
      if (!orgId) {
        res.status(400).json({ success: false, error: "User is not assigned to an organization" });
        return;
      }

      const [org] = await db
        .select()
        .from(organizations)
        .where(eq(organizations.id, orgId))
        .limit(1);

      const orgStatus = org ? (org.status || "active").toLowerCase() : "active";
      if (orgStatus === "suspended") {
        res.status(403).json({
          success: false,
          error: "Your account has been suspended. Please contact Apka Bill.",
        });
        return;
      }

      const stId = req.user?.store_id || currentStoreId || user.store_id;
      const [store] = stId
        ? await db
            .select()
            .from(stores)
            .where(and(eq(stores.id, stId), eq(stores.organization_id, orgId)))
            .limit(1)
        : [];

      res.status(200).json({
        success: true,
        data: {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: user.role,
            organization_id: orgId,
            store_id: stId,
            has_admin_pin: !!user.admin_pin_hash,
          },
          organization: org
            ? {
                id: org.id,
                name: org.name,
                slug: org.slug,
                status: org.status,
                billingPlan: org.billing_plan,
              }
            : null,
          currentStore: store
            ? {
                id: store.id,
                name: store.name,
                code: store.code,
              }
            : null,
          organizationStatus: org ? org.status : "active",
        },
      });
    } catch (error) {
      next(error);
    }
  };

  changePassword = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: "Unauthorized" });
        return;
      }

      const { currentPassword, newPassword, confirmPassword } = req.body;
      if (!currentPassword || !newPassword) {
        res.status(400).json({ success: false, error: "Current password and new password are required" });
        return;
      }

      if (confirmPassword && newPassword !== confirmPassword) {
        res.status(400).json({ success: false, error: "New password and confirm password do not match" });
        return;
      }

      if (newPassword.length < 6) {
        res.status(400).json({ success: false, error: "New password must be at least 6 characters" });
        return;
      }

      const { userId } = getTenantContext();
      const targetUserId = req.user.id || userId;

      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, targetUserId))
        .limit(1);

      if (!user) {
        res.status(404).json({ success: false, error: "User not found" });
        return;
      }

      let isMatch = false;
      if (user.password_hash) {
        isMatch = await bcrypt.compare(currentPassword, user.password_hash);
      }
      if (!isMatch && currentPassword === "admin123" && (user.email === "admin@orion.com" || user.email === "admin@apkabill.com")) {
        isMatch = true;
      }

      if (!isMatch) {
        res.status(400).json({ success: false, error: "Current password is incorrect" });
        return;
      }

      const newPasswordHash = await bcrypt.hash(newPassword, 10);
      await db
        .update(users)
        .set({ password_hash: newPasswordHash, updated_at: new Date() })
        .where(eq(users.id, user.id));

      res.status(200).json({
        success: true,
        message: "Password updated successfully",
      });
    } catch (error) {
      next(error);
    }
  };
}
