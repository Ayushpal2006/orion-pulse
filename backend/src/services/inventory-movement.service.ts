import { db } from "../db";
import { products, inventory_movements, inventory_logs } from "../db/schema";
import { eq, and, inArray, asc, sql } from "drizzle-orm";
import { ValidationError } from "../utils/errors";
import { getTenantContext } from "../db/context";

export class InventoryMovementService {
  async recordMovement(
    dto: {
      productId: number;
      storeId: number;
      movementType: "PURCHASE" | "SALE" | "VOID_INVOICE" | "PURCHASE_CANCEL" | "CUSTOMER_RETURN" | "DAMAGE" | "STOCK_ADJUSTMENT" | "OPENING_STOCK" | "TRANSFER";
      quantity: number;
      referenceType: "INVOICE" | "PURCHASE_ORDER" | "ADJUSTMENT" | "RETURN";
      referenceId: string;
      createdBy: string;
      reason?: string;
      costDetails?: {
        averageCost: number;
        lastPurchaseCost: number;
        margin: number;
        markup: number;
      };
    },
    tx?: any
  ): Promise<{ product: any; movement: any }> {
    const execute = async (dbClient: any) => {
      const { organizationId } = getTenantContext();
      // 1. Fetch the product with update lock to avoid concurrent race conditions
      const productConditions = [eq(products.id, dto.productId), eq(products.store_id, dto.storeId)];
      if (organizationId) {
        productConditions.push(eq(products.organization_id, organizationId));
      }

      const [product] = await dbClient
        .select()
        .from(products)
        .where(and(...productConditions))
        .for("update");

      if (!product) {
        throw new ValidationError(`Product with ID ${dto.productId} not found in store ${dto.storeId}`);
      }

      const previousStock = product.stock;
      let newStock = previousStock;

      // Unify math operations for movement types
      switch (dto.movementType) {
        case "PURCHASE":
        case "VOID_INVOICE":
        case "CUSTOMER_RETURN":
        case "OPENING_STOCK":
          newStock = previousStock + dto.quantity;
          break;
        case "SALE":
        case "PURCHASE_CANCEL":
        case "DAMAGE":
        case "TRANSFER":
          newStock = previousStock - dto.quantity;
          break;
        case "STOCK_ADJUSTMENT":
          // For stock adjustment, the quantity passed can be positive or negative
          newStock = previousStock + dto.quantity;
          break;
        default:
          throw new ValidationError(`Unknown movement type: ${dto.movementType}`);
      }

      if (newStock < 0) {
        throw new ValidationError(
          `Cannot adjust stock below zero for "${product.name}". Current stock: ${previousStock}, requested quantity change: ${dto.quantity}`
        );
      }

      // 2. Prepare product update attributes
      const updateFields: any = {
        stock: newStock,
        updated_at: new Date(),
      };

      if (dto.costDetails) {
        const rawAvgCost = dto.costDetails.averageCost;
        const rawLastCost = dto.costDetails.lastPurchaseCost;
        const rawMargin = dto.costDetails.margin;
        const rawMarkup = dto.costDetails.markup;

        const roundedAvgCost = Math.round(rawAvgCost || 0);
        const roundedLastCost = Math.round(rawLastCost || 0);
        const roundedMargin = Math.round(rawMargin || 0);
        const roundedMarkup = Math.round(rawMarkup || 0);

        console.log("📊 [InventoryMovementService] Updating Product Cost & Margin Fields:");
        console.log(`   - Raw costDetails: avgCost=${rawAvgCost}, lastCost=${rawLastCost}, margin=${rawMargin}, markup=${rawMarkup}`);
        console.log(`   - Integer updateFields: avgCost=${roundedAvgCost}, lastCost=${roundedLastCost}, margin=${roundedMargin}, markup=${roundedMarkup}`);

        updateFields.average_cost = roundedAvgCost;
        updateFields.last_purchase_cost = roundedLastCost;
        updateFields.margin_percent = roundedMargin;
        updateFields.markup_percent = roundedMarkup;
      }

      console.log("🔍 [UPDATE EXECUTING] File: backend/src/services/inventory-movement.service.ts:98");
      console.log("   Target Product ID:", dto.productId);
      console.log("   Update Object:", JSON.stringify(updateFields, null, 2));
      console.log("   typeof margin_percent:", typeof updateFields.margin_percent, "val:", updateFields.margin_percent);
      console.log("   typeof markup_percent:", typeof updateFields.markup_percent, "val:", updateFields.markup_percent);
      console.log("   typeof average_cost:", typeof updateFields.average_cost, "val:", updateFields.average_cost);
      console.log("   typeof last_purchase_cost:", typeof updateFields.last_purchase_cost, "val:", updateFields.last_purchase_cost);

      // Update the product record
      let updatedProduct: any;
      try {
        [updatedProduct] = await dbClient
          .update(products)
          .set(updateFields)
          .where(eq(products.id, dto.productId))
          .returning();
      } catch (error: any) {
        console.error("💥 [InventoryMovementService] STEP 3 DATABASE EXCEPTION:");
        console.error("FULL ERROR OBJECT:", error);
        console.error("message:", error?.message);
        console.error("detail:", error?.detail);
        console.error("hint:", error?.hint);
        console.error("constraint:", error?.constraint);
        console.error("table:", error?.table);
        console.error("column:", error?.column);
        console.error("code:", error?.code);
        console.error("query:", error?.query);
        console.error("parameters:", error?.parameters);
        throw error;
      }

      // 3. Log to the new inventory_movements table
      const [movement] = await dbClient
        .insert(inventory_movements)
        .values({
          organization_id: product.organization_id || organizationId || 1,
          store_id: dto.storeId,
          movement_type: dto.movementType,
          product_id: dto.productId,
          quantity: dto.quantity,
          previous_stock: previousStock,
          new_stock: newStock,
          reference_type: dto.referenceType,
          reference_id: dto.referenceId,
          reason: dto.reason || null,
          created_by: dto.createdBy,
        })
        .returning();

      // 4. ALSO insert into legacy inventory_logs for full backward compatibility
      let legacyType: string = dto.movementType;
      if (dto.movementType === "VOID_INVOICE") legacyType = "VOID";
      if (dto.movementType === "CUSTOMER_RETURN") legacyType = "RETURN";
      if (dto.movementType === "STOCK_ADJUSTMENT") legacyType = "ADJUSTMENT";

      await dbClient.insert(inventory_logs).values({
        product_id: dto.productId,
        store_id: dto.storeId,
        type: legacyType,
        quantity: dto.quantity,
        before_stock: previousStock,
        after_stock: newStock,
        reference: dto.referenceId,
      });

      // 5. Enqueue Google Sheets sync job for append-only movements log sheet
      try {
        const { SyncQueueManager } = require("./sync.service");
        SyncQueueManager.getInstance().enqueue("inventory_movement", {
          created_at: movement.created_at.toISOString(),
          product_id: dto.productId,
          product_name: product.name,
          movement_type: dto.movementType,
          reference_id: dto.referenceId,
          quantity: dto.quantity,
          previous_stock: previousStock,
          new_stock: newStock,
          reason: dto.reason || "",
        });
      } catch (e) {
        console.error("❌ Failed to enqueue Inventory Movement sheets sync job:", e);
      }

      return { product: updatedProduct, movement };
    };

    if (tx) {
      return execute(tx);
    } else {
      return db.transaction(async (newTx) => {
        return execute(newTx);
      });
    }
  }

  // Wrapper helper methods
  async recordPurchase(
    productId: number,
    storeId: number,
    quantity: number,
    referenceId: string,
    createdBy: string,
    reason?: string,
    costDetails?: {
      averageCost: number;
      lastPurchaseCost: number;
      margin: number;
      markup: number;
    },
    tx?: any
  ) {
    return this.recordMovement(
      {
        productId,
        storeId,
        movementType: "PURCHASE",
        quantity,
        referenceType: "PURCHASE_ORDER",
        referenceId,
        createdBy,
        reason,
        costDetails,
      },
      tx
    );
  }

  /**
   * Checkout path: deducts stock for a whole cart in 4 queries (lock, update, movements, logs)
   * instead of 4 per line. Must run inside the caller's transaction.
   * Returns one entry per cart line, in cart order, with that line's previous/new stock.
   */
  async recordSalesBatch(
    lines: { productId: number; quantity: number }[],
    storeId: number,
    organizationId: number,
    referenceId: string,
    createdBy: string,
    reason: string,
    tx: any
  ): Promise<{
    lines: { product: any; previousStock: number; newStock: number; quantity: number }[];
    updatedProducts: any[];
  }> {
    if (lines.length === 0) return { lines: [], updatedProducts: [] };
    for (const l of lines) {
      if (!Number.isInteger(l.quantity) || l.quantity <= 0) {
        throw new ValidationError(`Invalid quantity ${l.quantity} for product ${l.productId}`);
      }
    }

    const totals = new Map<number, number>();
    for (const l of lines) totals.set(l.productId, (totals.get(l.productId) ?? 0) + l.quantity);
    const ids = [...totals.keys()].sort((a, b) => a - b);

    // Lock in id order so two checkouts sharing products cannot deadlock.
    const locked = await tx
      .select()
      .from(products)
      .where(and(inArray(products.id, ids), eq(products.store_id, storeId), eq(products.organization_id, organizationId)))
      .orderBy(asc(products.id))
      .for("update");
    const byId = new Map<number, any>(locked.map((p: any) => [p.id, p]));

    for (const id of ids) {
      const p = byId.get(id);
      if (!p) throw new ValidationError(`Product with ID ${id} not found in store ${storeId}`);
      const qty = totals.get(id)!;
      if (p.stock - qty < 0) {
        throw new ValidationError(
          `Cannot adjust stock below zero for "${p.name}". Current stock: ${p.stock}, requested quantity change: ${qty}`
        );
      }
    }

    const stockCase = sql.join(
      ids.map((id) => sql`when ${id} then ${byId.get(id).stock - totals.get(id)!}`),
      sql` `
    );
    const updatedProducts = await tx
      .update(products)
      .set({ stock: sql`(case ${products.id} ${stockCase} else ${products.stock} end)`, updated_at: new Date() })
      .where(and(inArray(products.id, ids), eq(products.store_id, storeId), eq(products.organization_id, organizationId)))
      .returning();
    const updatedById = new Map<number, any>(updatedProducts.map((p: any) => [p.id, p]));

    // Previous/new stock stays sequential per line, as when lines were recorded one by one.
    const running = new Map<number, number>(ids.map((id) => [id, byId.get(id).stock]));
    const out = lines.map((l) => {
      const previousStock = running.get(l.productId)!;
      const newStock = previousStock - l.quantity;
      running.set(l.productId, newStock);
      return { product: updatedById.get(l.productId), previousStock, newStock, quantity: l.quantity };
    });

    await tx.insert(inventory_movements).values(
      out.map((o) => ({
        organization_id: organizationId,
        store_id: storeId,
        movement_type: "SALE",
        product_id: o.product.id,
        quantity: o.quantity,
        previous_stock: o.previousStock,
        new_stock: o.newStock,
        reference_type: "INVOICE",
        reference_id: referenceId,
        reason,
        created_by: createdBy,
      }))
    );
    await tx.insert(inventory_logs).values(
      out.map((o) => ({
        product_id: o.product.id,
        store_id: storeId,
        type: "SALE",
        quantity: o.quantity,
        before_stock: o.previousStock,
        after_stock: o.newStock,
        reference: referenceId,
      }))
    );

    return { lines: out, updatedProducts };
  }

  async recordSale(
    productId: number,
    storeId: number,
    quantity: number,
    referenceId: string,
    createdBy: string,
    reason?: string,
    tx?: any
  ) {
    return this.recordMovement(
      {
        productId,
        storeId,
        movementType: "SALE",
        quantity,
        referenceType: "INVOICE",
        referenceId,
        createdBy,
        reason,
      },
      tx
    );
  }

  async recordVoidInvoice(
    productId: number,
    storeId: number,
    quantity: number,
    referenceId: string,
    createdBy: string,
    reason?: string,
    tx?: any
  ) {
    return this.recordMovement(
      {
        productId,
        storeId,
        movementType: "VOID_INVOICE",
        quantity,
        referenceType: "INVOICE",
        referenceId,
        createdBy,
        reason,
      },
      tx
    );
  }

  async recordPurchaseCancel(
    productId: number,
    storeId: number,
    quantity: number,
    referenceId: string,
    createdBy: string,
    reason?: string,
    tx?: any
  ) {
    return this.recordMovement(
      {
        productId,
        storeId,
        movementType: "PURCHASE_CANCEL",
        quantity,
        referenceType: "PURCHASE_ORDER",
        referenceId,
        createdBy,
        reason,
      },
      tx
    );
  }

  async recordCustomerReturn(
    productId: number,
    storeId: number,
    quantity: number,
    referenceId: string,
    createdBy: string,
    reason?: string,
    tx?: any
  ) {
    return this.recordMovement(
      {
        productId,
        storeId,
        movementType: "CUSTOMER_RETURN",
        quantity,
        referenceType: "RETURN",
        referenceId,
        createdBy,
        reason,
      },
      tx
    );
  }

  async recordStockAdjustment(
    productId: number,
    storeId: number,
    quantity: number,
    reason: string,
    createdBy: string,
    tx?: any
  ) {
    return this.recordMovement(
      {
        productId,
        storeId,
        movementType: "STOCK_ADJUSTMENT",
        quantity,
        referenceType: "ADJUSTMENT",
        referenceId: `ADJ-${new Date().getTime()}`,
        createdBy,
        reason,
      },
      tx
    );
  }

  // Future V2 placeholders
  async recordDamage(productId: number, storeId: number, quantity: number, reason: string, createdBy: string, tx?: any) {
    return this.recordMovement(
      {
        productId,
        storeId,
        movementType: "DAMAGE",
        quantity,
        referenceType: "ADJUSTMENT",
        referenceId: `DMG-${new Date().getTime()}`,
        createdBy,
        reason,
      },
      tx
    );
  }
}
