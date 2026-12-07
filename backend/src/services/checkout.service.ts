import { db } from "../db";
import { sales, sale_items, customers, audit_logs, sync_jobs } from "../db/schema";
import { eq, and, desc, like, sql } from "drizzle-orm";
import { CheckoutRequest, CheckoutResponse } from "../types/checkout.types";
import { ValidationError, NotFoundError } from "../utils/errors";
import { getStoreId, getOrganizationId, getUserId } from "../db/context";
import { getKolkataDateString } from "../utils/datetime";
import { formatInTimeZone } from "date-fns-tz";
import { settingsRepository, customerRepository, kotRepository } from "../repositories";
import { InventoryMovementService } from "./inventory-movement.service";
import { logger } from "../logger/logger";

const idempotencyCache = new Map<string, { timestamp: number; response: any }>();

function cleanStaleIdempotencyKeys() {
  const now = Date.now();
  for (const [key, val] of idempotencyCache.entries()) {
    const ttlMs = key.includes("-offline-") ? 300000 : 10000;
    if (now - val.timestamp > ttlMs) {
      idempotencyCache.delete(key);
    }
  }
}

const CHECKOUT_SETTING_KEYS = [
  "require_customer_before_checkout",
  "require_customer",
  "inv_prefix",
  "invoicePrefix",
  "google_sync_enabled",
  "shop_name",
  "storeName",
  "store_name",
  "shop_phone",
  "phone",
  "storePhone",
  "loyalty_enabled",
  "loyalty_points_per_100",
  "loyalty_point_value",
];

/** One round trip for the store row, org row and the settings checkout reads. */
async function loadCheckoutContext(storeId: number, orgId: number) {
  const res: any = await db.execute(sql`
    select st.name as store_name, st.phone as store_phone, o.invoice_prefix as org_prefix, o.phone as org_phone,
      (select json_object_agg(s.key, s.value) from settings s
        where s.store_id = st.id and s.key in (${sql.join(CHECKOUT_SETTING_KEYS.map((k) => sql`${k}`), sql`, `)})) as settings
    from stores st left join organizations o on o.id = st.organization_id
    where st.id = ${storeId} and st.organization_id = ${orgId}
  `);
  const row = res.rows?.[0];
  if (!row) throw new ValidationError(`Store ${storeId} not found for this organization`);
  const raw = row.settings;
  const kv: Record<string, string | null> = (typeof raw === "string" ? JSON.parse(raw) : raw) || {};
  // Same precedence as settingsRepository.get: first alias whose row exists (even ""), else fallback.
  const setting = (keys: string[], fallback: string): string => {
    for (const k of keys) if (kv[k] !== undefined && kv[k] !== null) return kv[k] as string;
    return fallback;
  };
  const prefixSetting = setting(["inv_prefix", "invoicePrefix"], "");
  const hasPrefixSetting = kv.inv_prefix != null || kv.invoicePrefix != null;
  return {
    setting,
    invoicePrefix: hasPrefixSetting ? prefixSetting : row.org_prefix || "INV-",
    googleSyncEnabled: setting(["google_sync_enabled"], "0") === "1",
    shopName: setting(["shop_name", "storeName", "store_name"], "") || row.store_name || "",
    shopPhone: setting(["shop_phone", "phone", "storePhone"], "") || row.store_phone || row.org_phone || "",
  };
}

export class CheckoutService {
  private movementService = new InventoryMovementService();

  async generateNextInvoiceNumber(storeId: number, txClient?: any, knownPrefix?: string): Promise<string> {
    const client = txClient || db;
    const todayStr = getKolkataDateString();
    
    // Load configured prefix setting dynamically from DB (checkout passes it in, already loaded)
    const rawPrefix = knownPrefix ?? (await settingsRepository.get("inv_prefix", "INV-"));
    const basePrefix = rawPrefix && rawPrefix.trim() !== "" ? rawPrefix.trim() : "INV-";
    
    const prefix = basePrefix.endsWith("-") || basePrefix.endsWith("/")
      ? `${basePrefix}${todayStr}-`
      : `${basePrefix}-${todayStr}-`;

    const rows = await client
      .select({ invoice_number: sales.invoice_number })
      .from(sales)
      .where(and(eq(sales.store_id, storeId), like(sales.invoice_number, `${prefix}%`)))
      .orderBy(desc(sales.id))
      .limit(1);

    let nextSeq = 1;
    if (rows[0]) {
      const parts = rows[0].invoice_number.split("-");
      if (parts.length >= 3) {
        const lastPart = parts[parts.length - 1];
        const seqNum = parseInt(lastPart, 10);
        if (!isNaN(seqNum)) {
          nextSeq = seqNum + 1;
        }
      }
    }

    const seqStr = String(nextSeq).padStart(6, "0");
    return `${prefix}${seqStr}`;
  }

  async executeCheckout(request: CheckoutRequest & { paymentDetails?: any; paidAmount?: number; amountPaid?: number; balance?: number; offlineIdentifier?: string }): Promise<CheckoutResponse> {
    const storeId = getStoreId() || 1;
    const orgId = getOrganizationId() || 1;

    cleanStaleIdempotencyKeys();
    const rawOfflineId = request.offlineIdentifier || (request as any).offline_identifier;
    const offlineId = rawOfflineId ? String(rawOfflineId).trim() : "";
    const offlineInvoice = (request as any).offlineInvoiceNumber || (request as any).offline_invoice_number;
    const scopedOfflineKey = offlineId ? `${orgId}-${storeId}-offline-${offlineId}` : "";

    if (scopedOfflineKey && idempotencyCache.has(scopedOfflineKey)) {
      console.log(`[Checkout Service] Idempotent retry hit for offline sale: ${offlineId}`);
      return idempotencyCache.get(scopedOfflineKey)!.response;
    }

    if (offlineId) {
      const [existingLog] = await db
        .select({ details: audit_logs.details })
        .from(audit_logs)
        .where(
          and(
            eq(audit_logs.organization_id, orgId),
            eq(audit_logs.store_id, storeId),
            eq(audit_logs.action, "INVOICE_CREATE"),
            like(audit_logs.details, `%[offlineId:${offlineId}]%`)
          )
        )
        .limit(1);

      if (existingLog?.details) {
        const invMatch = existingLog.details.match(/created Invoice ([^\s\[]+)/);
        const matchedInv = invMatch?.[1];
        if (matchedInv) {
          const [existingSale] = await db
            .select()
            .from(sales)
            .where(and(eq(sales.organization_id, orgId), eq(sales.store_id, storeId), eq(sales.invoice_number, matchedInv)))
            .limit(1);

          if (existingSale) {
            console.log(`[Checkout Service] DB idempotency hit via offlineId ${offlineId} -> ${matchedInv}`);
            const resp: CheckoutResponse = {
              success: true,
              saleId: existingSale.id,
              invoice: existingSale.invoice_number,
              grandTotal: existingSale.grand_total / 100,
              subtotal: existingSale.subtotal / 100,
              gst: existingSale.gst / 100,
              discount: existingSale.discount / 100,
              items: [],
            };
            if (scopedOfflineKey) idempotencyCache.set(scopedOfflineKey, { timestamp: Date.now(), response: resp });
            return resp;
          }
        }
      }
    }

    if (offlineInvoice) {
      const [existingSale] = await db
        .select()
        .from(sales)
        .where(and(eq(sales.organization_id, orgId), eq(sales.store_id, storeId), eq(sales.invoice_number, offlineInvoice)))
        .limit(1);
      if (existingSale) {
        console.log(`[Checkout Service] Database idempotency hit for existing invoice: ${offlineInvoice}`);
        const resp: CheckoutResponse = {
          success: true,
          saleId: existingSale.id,
          invoice: existingSale.invoice_number,
          grandTotal: existingSale.grand_total / 100,
          subtotal: existingSale.subtotal / 100,
          gst: existingSale.gst / 100,
          discount: existingSale.discount / 100,
          items: [],
        };
        if (scopedOfflineKey) idempotencyCache.set(scopedOfflineKey, { timestamp: Date.now(), response: resp });
        return resp;
      }
    }

    const tPreCheckStart = performance.now();
    // 1. Load every setting checkout needs in one query (was 4-15 separate reads).
    const ctx = await loadCheckoutContext(storeId, orgId);
    const reqSetting1 = ctx.setting(["require_customer_before_checkout"], "0");
    const reqSetting2 = ctx.setting(["require_customer"], "0");
    const requireCustomer = reqSetting1 === "1" || reqSetting1 === "true" || reqSetting2 === "1" || reqSetting2 === "true";
    const walkInEnabled = !requireCustomer;

    let phone = request.customerPhone;
    let name = request.customerName;
    let customerId = request.customerId;

    // Sanitize phone number (strip non-digits, leading zeros, +91 prefix)
    let sanitizedPhone = (phone || "").replace(/\D/g, "");
    if (sanitizedPhone.length === 12 && sanitizedPhone.startsWith("91")) {
      sanitizedPhone = sanitizedPhone.slice(2);
    }
    if (sanitizedPhone.length === 11 && sanitizedPhone.startsWith("0")) {
      sanitizedPhone = sanitizedPhone.slice(1);
    }

    const isExplicitCustomer = Boolean(
      customerId ||
      (sanitizedPhone && sanitizedPhone !== "0000000000" && sanitizedPhone.length >= 10) ||
      (name && name.trim() !== "" && name.trim() !== "Walk-in Customer")
    );

    console.log("[Checkout Customer Validation]", {
      customerId,
      customerName: name,
      customerPhone: phone,
      requireCustomer,
      walkInEnabled,
      isExplicitCustomer
    });

    // 2. Validate mandatory customer selection if require_customer_before_checkout is enabled
    if (requireCustomer && !isExplicitCustomer) {
      throw new ValidationError("Please select a customer before completing checkout.");
    }

    const idempotencyKey = offlineId
      ? `offline-${offlineId}`
      : `${storeId}-${isExplicitCustomer ? (sanitizedPhone || customerId) : "walkin"}-${request.paymentMethod}-${request.items
          .map((i) => `${i.productId}:${i.quantity}`)
          .join(",")}-${request.paidAmount ?? request.amountPaid ?? ""}-${request.balance ?? ""}-${(request as any).redeemPoints ?? ""}`;

    const now = Date.now();
    const cached = idempotencyCache.get(idempotencyKey);
    if (cached && now - cached.timestamp < 3000) {
      console.log("[Checkout Flow] Returning cached response for duplicate request:", idempotencyKey);
      return cached.response;
    }
    const tPreCheckTime = performance.now() - tPreCheckStart;

    const t0 = performance.now();

    const result = await db.transaction(async (tx) => {
      // Serialize checkouts per store until commit. Invoice numbers are "last + 1", so concurrent
      // checkouts otherwise get the same number. Taken first so no row lock is held while waiting.
      await tx.execute(sql`select pg_advisory_xact_lock(${storeId}, hashtext('invoice-seq'))`);
      // 3. Resolve customer
      const tCustomerStart = performance.now();
      let customer: any = null;

      if (isExplicitCustomer) {
        // Priority 1: Match by exact 10-digit phone number if provided (Phone is unique per customer per store)
        if (sanitizedPhone && sanitizedPhone.length >= 10) {
          customer = await customerRepository.getByPhone(sanitizedPhone, true, tx);
          if (customer) {
            // Update customer name if provided and existing is generic
            if (
              name &&
              name.trim() !== "" &&
              name.trim() !== "Walk-in Customer" &&
              (customer.name.startsWith("Customer - ") || customer.name === "Walk-in Customer" || customer.name === "Customer")
            ) {
              const [updatedCust] = await tx
                .update(customers)
                .set({ name: name.trim(), updated_at: new Date() })
                .where(and(eq(customers.id, customer.id), eq(customers.organization_id, orgId), eq(customers.store_id, storeId)))
                .returning();
              customer = updatedCust;
            }
          } else {
            // Customer does not exist with this phone -> create new customer with THIS EXACT PHONE
            const [newCust] = await tx
              .insert(customers)
              .values({
                organization_id: orgId,
                store_id: storeId,
                name:
                  (name || "").trim() && (name || "").trim() !== "Walk-in Customer"
                    ? (name || "").trim()
                    : `Customer - ${sanitizedPhone}`,
                phone: sanitizedPhone,
                email: null,
                address: null,
                notes: "Auto-created during checkout",
                total_orders: 0,
                lifetime_value: 0,
                is_active: 1,
              })
              .returning();
            customer = newCust;
          }
        } else if (customerId) {
          // Priority 2: Customer ID provided without phone
          customer = await customerRepository.getById(Number(customerId), tx);
        } else if (name && name.trim() !== "" && name.trim() !== "Walk-in Customer") {
          // Priority 3: Name provided without phone
          const [found] = await tx
            .select()
            .from(customers)
            .where(and(eq(customers.name, name.trim()), eq(customers.store_id, storeId), eq(customers.organization_id, orgId)))
            .limit(1);
          customer = found;
          if (!customer) {
            const [newCust] = await tx
              .insert(customers)
              .values({
                organization_id: orgId,
                store_id: storeId,
                name: name.trim(),
                phone: null,
                email: null,
                address: null,
                notes: "Auto-created during checkout",
                total_orders: 0,
                lifetime_value: 0,
                is_active: 1,
              })
              .returning();
            customer = newCust;
          }
        }
      }

      if (!customer) {
        customer = await customerRepository.ensureSystemWalkInCustomer(orgId, storeId, tx);
      }
      const tCustomerTime = performance.now() - tCustomerStart;

      // 2. Generate next sequential invoice number
      const tInvStart = performance.now();
      const invoiceNumber = await this.generateNextInvoiceNumber(storeId, tx, ctx.invoicePrefix);
      const tInvTime = performance.now() - tInvStart;
      console.log("[Checkout Flow] Invoice Created:", invoiceNumber);

      // 3. Process items, validate stock, and calculate totals
      const tStockStart = performance.now();
      let subtotal = 0;
      let totalGst = 0;
      const processedItems: any[] = [];
      const syncProductsList: any[] = [];

      const toISOStringSafe = (val: any): string | null => {
        if (!val) return null;
        if (val instanceof Date) return val.toISOString();
        if (typeof val === "string") {
          const d = new Date(val);
          return isNaN(d.getTime()) ? val : d.toISOString();
        }
        return null;
      };

      const batch = await this.movementService.recordSalesBatch(
        request.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
        storeId,
        orgId,
        invoiceNumber,
        request.cashierName || "System",
        "POS Sale Checkout",
        tx
      );
      for (const p of batch.updatedProducts) {
        syncProductsList.push({
          ...p,
          created_at: toISOStringSafe(p.created_at),
          updated_at: toISOStringSafe(p.updated_at)
        });
      }

      for (let lineIdx = 0; lineIdx < request.items.length; lineIdx++) {
        const item = request.items[lineIdx];
        const product = batch.lines[lineIdx].product;

        // Calculations
        let unitPricePaise = product.selling_price;
        if (item.unitPrice !== undefined && item.unitPrice !== null && (item.unitPrice as any) !== "") {
          const p = Number(item.unitPrice);
          if (!isNaN(p) && p >= 0) {
            unitPricePaise = Math.round(p * 100);
          }
        } else if (item.price !== undefined && item.price !== null && (item.price as any) !== "") {
          const p = Number(item.price);
          if (!isNaN(p) && p >= 0) {
            unitPricePaise = Math.round(p * 100);
          }
        }

        const lineGrossPaise = item.quantity * unitPricePaise;

        let lineDiscountPaise = 0;
        if (item.discountPercent !== undefined && item.discountPercent !== null) {
          lineDiscountPaise = Math.round((lineGrossPaise * Number(item.discountPercent)) / 100);
        } else if (item.discount !== undefined && item.discount !== null && (item.discount as any) !== "") {
          const rawDisc = Number(item.discount);
          if (!isNaN(rawDisc) && rawDisc >= 0) {
            if (rawDisc > 0 && rawDisc <= 100 && (item as any).isDiscountPercent) {
              lineDiscountPaise = Math.round((lineGrossPaise * rawDisc) / 100);
            } else {
              lineDiscountPaise = Math.round(rawDisc * 100);
            }
          }
        }
        lineDiscountPaise = Math.min(lineGrossPaise, lineDiscountPaise);

        const lineTaxablePaise = Math.max(0, lineGrossPaise - lineDiscountPaise);
        const gstRate = product.gst !== undefined && product.gst !== null ? Number(product.gst) : 18;
        const lineGstPaise = Math.round((lineTaxablePaise * gstRate) / 100);

        subtotal += lineGrossPaise;
        totalGst += lineGstPaise;

        processedItems.push({
          productId: product.id,
          name: product.name,
          quantity: item.quantity,
          sellingPrice: unitPricePaise,
          discount: lineDiscountPaise,
          lineTotal: lineTaxablePaise + lineGstPaise,
          lineGst: lineGstPaise,
          isKitchenItem: Boolean(product.is_kitchen_item && product.is_kitchen_item === 1),
          notes: item.notes || null,
        });
      }
      const tStockTime = performance.now() - tStockStart;
      console.log("[Checkout Flow] Stock Updated");

      let cartDiscountPaise = 0;
      if (request.discount !== undefined && request.discount !== null && (request.discount as any) !== "") {
        const rawDisc = Number(request.discount);
        if (!isNaN(rawDisc) && rawDisc >= 0) {
          cartDiscountPaise = Math.round(rawDisc * 100);
        }
      }
      const discount = Math.min(subtotal, cartDiscountPaise);
      const billTotal = Math.max(0, subtotal - discount + totalGst);

      // Loyalty: points pay part of the bill (after GST, like a payment); points are earned on what is left.
      const loyaltyOn = ctx.setting(["loyalty_enabled"], "0") === "1";
      // Older stores have a walk-in row with is_system = 0, so the shared phone also marks it.
      const isSavedCustomer = isExplicitCustomer && !customer.is_system && customer.phone !== "0000000000";
      const pointValuePaise = Math.max(1, Math.round(Number(ctx.setting(["loyalty_point_value"], "1")) * 100) || 100);
      const requestedRedeem = Math.floor(Number((request as any).redeemPoints || 0));
      let pointsRedeemed = 0;
      let loyaltyDiscount = 0;
      if (requestedRedeem > 0) {
        if (!loyaltyOn) throw new ValidationError("Loyalty points are turned off for this store.");
        if (!isSavedCustomer) throw new ValidationError("Select the customer to redeem loyalty points.");
        if (requestedRedeem > (customer.loyalty_points ?? 0)) {
          throw new ValidationError(`Customer has only ${customer.loyalty_points ?? 0} loyalty points.`);
        }
        pointsRedeemed = Math.min(requestedRedeem, Math.ceil(billTotal / pointValuePaise));
        loyaltyDiscount = Math.min(billTotal, pointsRedeemed * pointValuePaise);
      }
      const grandTotal = billTotal - loyaltyDiscount;
      const perHundred = Math.max(0, Number(ctx.setting(["loyalty_points_per_100"], "1")) || 0);
      const pointsEarned = loyaltyOn && isSavedCustomer ? Math.floor((grandTotal / 10000) * perHundred) : 0;
      const rawPaid =
        request.paidAmount !== undefined && request.paidAmount !== null && (request.paidAmount as any) !== ""
          ? request.paidAmount
          : request.amountPaid;
      const paidAmount =
        rawPaid !== undefined && rawPaid !== null && (rawPaid as any) !== ""
          ? Math.round(Number(rawPaid) * 100)
          : grandTotal;
      const balance = request.balance !== undefined && request.balance !== null && (request.balance as any) !== ""
        ? Math.round(Number(request.balance) * 100)
        : Math.max(0, grandTotal - paidAmount);
      if (!Number.isFinite(balance) || balance < 0 || balance > grandTotal) {
        throw new ValidationError("Balance due must be between 0 and the bill total.");
      }
      // Udhaar is tracked only on a saved customer. A walk-in balance stays on the bill as before
      // (older apps send their own rounded total as paidAmount, leaving a few paise) but owes nobody.
      const creditAdded = isSavedCustomer ? balance : 0;

      const paymentDetailsJson = request.paymentDetails ? JSON.stringify(request.paymentDetails) : null;

      // 4. Create Sale entry
      const tSaleStart = performance.now();
      const crypto = require("crypto");
      const publicToken = crypto.randomBytes(9).toString("base64url").substring(0, 12);
      const [sale] = await tx
        .insert(sales)
        .values({
          organization_id: orgId,
          store_id: storeId,
          invoice_number: invoiceNumber,
          customer_id: customer.id,
          cashier_name: request.cashierName,
          payment_method: request.paymentMethod,
          payment_details: paymentDetailsJson,
          subtotal,
          discount,
          gst: totalGst,
          grand_total: grandTotal,
          paid_amount: paidAmount,
          balance: balance,
          loyalty_points_earned: pointsEarned,
          loyalty_points_redeemed: pointsRedeemed,
          loyalty_discount: loyaltyDiscount,
          credit_added: creditAdded,
          public_token: publicToken,
          pdf_url: "",
        })
        .returning();
      const tSaleTime = performance.now() - tSaleStart;

      console.log("[Checkout Flow] Sale Saved:", sale.id);

      // Add creation details to audit logs (including offlineId marker for persistent idempotency)
      const tAuditStart = performance.now();
      const offlineTag = offlineId ? ` [offlineId:${offlineId}]` : "";
      await tx.insert(audit_logs).values({
        organization_id: orgId,
        store_id: storeId,
        user_id: getUserId(),
        action: "INVOICE_CREATE",
        details: `${request.cashierName || "Admin"} created Invoice ${invoiceNumber}${offlineTag}`,
      });
      const tAuditTime = performance.now() - tAuditStart;

      logger.audit({
        organizationId: orgId,
        storeId,
        userId: getUserId(),
        action: "SALE_CREATED",
        entity: "sale",
        entityId: sale.id,
        summary: `Created Invoice ${invoiceNumber} for Total ₹${(grandTotal / 100).toFixed(2)}`,
      });

      // 5. Create Sale Item records via atomic multi-row batch insert
      const tItemsStart = performance.now();
      if (processedItems.length > 0) {
        await tx.insert(sale_items).values(
          processedItems.map((item) => ({
            organization_id: orgId,
            store_id: storeId,
            sale_id: sale.id,
            product_id: item.productId,
            quantity: item.quantity,
            selling_price: item.sellingPrice,
            discount: item.discount,
            line_total: item.lineTotal,
          }))
        );
      }
      const tItemsTime = performance.now() - tItemsStart;

      // 6. Update Customer profile metrics
      const tCustUpdateStart = performance.now();
      const [updatedCustomer] = await tx
        .update(customers)
        .set({
          total_orders: sql`coalesce(${customers.total_orders}, 0) + 1`,
          lifetime_value: sql`coalesce(${customers.lifetime_value}, 0) + ${grandTotal}`,
          loyalty_points: sql`${customers.loyalty_points} + ${pointsEarned - pointsRedeemed}`,
          credit_balance: sql`${customers.credit_balance} + ${creditAdded}`,
          last_visit: new Date(),
          updated_at: new Date(),
        })
        .where(and(eq(customers.id, customer.id), eq(customers.organization_id, orgId)))
        .returning();
      const tCustUpdateTime = performance.now() - tCustUpdateStart;

      // Google Sheets sync jobs: written in the same transaction (a rolled-back sale leaves none)
      // and only when the store has Sheets sync on. Disabled stores used to write 2+2N jobs per sale
      // that the queue then failed one by one.
      if (ctx.googleSyncEnabled) {
        const nowIso = new Date().toISOString();
        const jobs: { job_type: string; payload: any }[] = batch.lines.map((l) => ({
          job_type: "inventory_movement",
          payload: {
            created_at: nowIso,
            product_id: l.product.id,
            product_name: l.product.name,
            movement_type: "SALE",
            reference_id: invoiceNumber,
            quantity: l.quantity,
            previous_stock: l.previousStock,
            new_stock: l.newStock,
            reason: "POS Sale Checkout",
          },
        }));
        jobs.push({
          job_type: "sale",
          payload: {
            invoiceNumber,
            date: formatInTimeZone(new Date(), "Asia/Kolkata", "yyyy-MM-dd"),
            time: formatInTimeZone(new Date(), "Asia/Kolkata", "hh:mm a"),
            cashier: request.cashierName || "System",
            paymentMethod: request.paymentMethod,
            subtotal: subtotal / 100,
            discount: discount / 100,
            gst: totalGst / 100,
            grandTotal: grandTotal / 100,
            publicToken,
          },
        });
        jobs.push({ job_type: "customer", payload: updatedCustomer });
        for (const p of syncProductsList) jobs.push({ job_type: "product", payload: p });
        await tx.insert(sync_jobs).values(
          jobs.map((j) => ({
            organization_id: orgId,
            store_id: storeId,
            job_type: j.job_type,
            payload: JSON.stringify(j.payload),
            status: "pending",
            retry_count: 0,
          }))
        );
      }

      // 7. Atomic KOT Generation for Kitchen Items
      const kitchenItems = processedItems
        .filter((it) => it.isKitchenItem)
        .map((it) => ({
          productId: it.productId,
          productName: it.name,
          quantity: it.quantity,
          notes: it.notes || undefined,
        }));

      let generatedKot: any = null;
      if (kitchenItems.length > 0) {
        generatedKot = await kotRepository.createKot(
          orgId,
          storeId,
          {
            saleId: sale.id,
            tableNo: request.tableNo,
            orderType: (request.orderType as any) || "DINE_IN",
            notes: request.notes,
            items: kitchenItems,
          },
          tx
        );
        console.log(`[Checkout Flow] KOT #${generatedKot.kotNumber} Generated for Sale #${sale.id}`);
      }

      console.log("[Checkout Flow] Receipt Generated");
      console.log("[Checkout Flow] Cloudinary Uploaded (N/A)");

      return {
        success: true,
        invoice: invoiceNumber,
        saleId: sale.id,
        subtotal: subtotal / 100,
        discount: discount / 100,
        gst: totalGst / 100,
        grandTotal: grandTotal / 100,
        paidAmount: paidAmount / 100,
        balance: balance / 100,
        total: grandTotal / 100,
        loyaltyPointsEarned: pointsEarned,
        loyaltyPointsRedeemed: pointsRedeemed,
        loyaltyDiscount: loyaltyDiscount / 100,
        customerLoyaltyPoints: updatedCustomer.loyalty_points,
        customerCreditBalance: updatedCustomer.credit_balance / 100,
        publicToken,
        kot: generatedKot,
        items: processedItems.map((item) => ({
          productId: item.productId,
          name: item.name,
          quantity: item.quantity,
          sellingPrice: item.sellingPrice,
          lineTotal: item.lineTotal,
        })),
        syncCustomer: {
          ...updatedCustomer,
          created_at: toISOStringSafe(updatedCustomer.created_at),
          updated_at: toISOStringSafe(updatedCustomer.updated_at),
          last_visit: toISOStringSafe(updatedCustomer.last_visit)
        },
        syncProducts: syncProductsList,
        timings: {
          preCheck: tPreCheckTime.toFixed(2),
          customerLookup: tCustomerTime.toFixed(2),
          invoiceGen: tInvTime.toFixed(2),
          inventoryDeduction: tStockTime.toFixed(2),
          saleInsert: tSaleTime.toFixed(2),
          auditInsert: tAuditTime.toFixed(2),
          itemsInsert: tItemsTime.toFixed(2),
          customerUpdate: tCustUpdateTime.toFixed(2),
          dbTransactionTotal: (performance.now() - t0).toFixed(2)
        }
      };
    });

    // Step 5 & 6: Immediate WhatsApp message preparation (failsafe - never rolls back or blocks checkout)
    const tReceiptPrepStart = performance.now();
    let whatsappUrl: string | undefined = undefined;
    let whatsappPrepared = false;
    let whatsappError: string | undefined = undefined;

    try {
      // A walk-in with a typed phone is still shareable; the shared walk-in record (0000000000) fails normalization below.
      const isSystemWalkIn = !isExplicitCustomer;
      const { normalizeWhatsAppPhone, ShareService } = require("./share.service");
      const normalizedPhone = normalizeWhatsAppPhone(result.syncCustomer?.phone);

      if (!isSystemWalkIn && normalizedPhone) {
        // Built from data already in memory: no receipt re-read (was ~8 queries per sale).
        const nowDate = new Date();
        whatsappUrl = new ShareService().generateWhatsAppLink({
          invoiceNumber: result.invoice,
          date: formatInTimeZone(nowDate, "Asia/Kolkata", "dd MMM yyyy"),
          time: formatInTimeZone(nowDate, "Asia/Kolkata", "hh:mm a"),
          grandTotal: result.grandTotal,
          paidAmount: result.paidAmount,
          balance: result.balance,
          customer: { name: result.syncCustomer?.name, phone: result.syncCustomer?.phone },
          branding: { shopName: ctx.shopName, phone: ctx.shopPhone },
        });
        whatsappPrepared = true;
      } else if (!isSystemWalkIn && !normalizedPhone) {
        whatsappPrepared = false;
        whatsappError = "Sale completed successfully. Customer phone number is required to share on WhatsApp.";
      }
    } catch (err: any) {
      console.error("[Checkout Flow] WhatsApp message preparation notice (checkout succeeded):", err.message || err);
      whatsappPrepared = false;
    }
    const tReceiptPrepTime = performance.now() - tReceiptPrepStart;

    const finalResult: CheckoutResponse = {
      ...result,
      whatsappUrl,
      whatsappPrepared,
      ...(whatsappError ? { whatsappError } : {}),
      timings: {
        ...(result.timings || {}),
        receiptPrep: tReceiptPrepTime.toFixed(2),
      },
    };

    if (scopedOfflineKey) {
      idempotencyCache.set(scopedOfflineKey, { timestamp: Date.now(), response: finalResult });
    }

    if (ctx.googleSyncEnabled) {
      setImmediate(() => {
        try {
          const { SyncQueueManager } = require("./sync.service");
          SyncQueueManager.getInstance().processQueue().catch(() => {});
        } catch (e) {
          // safe ignore if manager is uninitialized
        }
      });
    }

    idempotencyCache.set(idempotencyKey, { timestamp: Date.now(), response: finalResult });
    return finalResult;
  }
}
