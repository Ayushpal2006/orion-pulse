import { db } from "../db";
import { products, inventory_adjustments, inventory_logs, suppliers } from "../db/schema";
import { eq, and, sql } from "drizzle-orm";
import { getTenantContext } from "../db/context";
import { NotFoundError, ValidationError } from "../utils/errors";
import { InventoryMovementService } from "./inventory-movement.service";

export class InventoryService {
  private movementService = new InventoryMovementService();

  async adjustStock(productId: number, quantity: number, type: "ADD" | "REMOVE", reason: string): Promise<any> {
    const { organizationId, currentStoreId } = getTenantContext();
    const storeId = currentStoreId;
    if (!currentStoreId || !organizationId) {
      throw new ValidationError("Store and Organization context are required");
    }

    if (quantity <= 0) {
      throw new ValidationError("Quantity must be greater than zero");
    }

    const result = await db.transaction(async (tx) => {
      const [product] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.organization_id, organizationId), eq(products.store_id, currentStoreId)))
        .for("update");

      if (!product) {
        throw new NotFoundError(`Product with ID ${productId} not found`);
      }

      const beforeStock = product.stock;
      let afterStock = beforeStock;

      if (type === "ADD") {
        afterStock = beforeStock + quantity;
      } else if (type === "REMOVE") {
        afterStock = beforeStock - quantity;
        if (afterStock < 0) {
          throw new ValidationError(`Cannot adjust stock below zero. Current stock: ${beforeStock}`);
        }
      } else {
        throw new ValidationError("Adjustment type must be ADD or REMOVE");
      }

      // 1. Update product stock using unified service
      const adjQty = type === "ADD" ? quantity : -quantity;
      const movementResult = await this.movementService.recordStockAdjustment(
        productId,
        storeId,
        adjQty,
        reason,
        "System",
        tx
      );
      const updatedProduct = movementResult.product;

      // 2. Insert into adjustments
      const [adjustment] = await tx
        .insert(inventory_adjustments)
        .values({
          store_id: storeId,
          product_id: productId,
          type,
          quantity,
          reason,
          before_stock: beforeStock,
          after_stock: afterStock,
        })
        .returning();

      return { adjustment, updatedProduct };
    });

    if (result.updatedProduct) {
      try {
        const { SyncQueueManager } = require("./sync.service");
        SyncQueueManager.getInstance().enqueue("product", {
          ...result.updatedProduct,
          created_at: result.updatedProduct.created_at.toISOString(),
          updated_at: result.updatedProduct.updated_at.toISOString()
        });
      } catch (e) {}
    }

    return result.adjustment;
  }

  async getReorderSuggestions(): Promise<any[]> {
    const { organizationId, currentStoreId } = getTenantContext();
    if (!currentStoreId || !organizationId) {
      throw new ValidationError("Store and Organization context are required");
    }

    // One query: low-stock products, a suggested order quantity, and the supplier to order from
    // (preferred supplier, else whoever this product was last bought from) with the last buying price.
    const res: any = await db.execute(sql`
      select p.id, p.name, p.sku, p.barcode, p.gst, p.selling_price, p.stock, p.minimum_stock, p.reorder_quantity,
             greatest(1, case when p.reorder_quantity > 0 then p.reorder_quantity else p.minimum_stock * 2 - p.stock end) as suggested_qty,
             coalesce(ps.id, lp.supplier_id) as supplier_id,
             coalesce(ps.company_name, lp.company_name) as preferred_supplier,
             coalesce(ps.phone, lp.phone) as supplier_phone,
             coalesce(lp.purchase_price, p.purchase_price) as last_purchase_price
      from products p
      left join suppliers ps on ps.id = p.preferred_supplier_id and ps.store_id = p.store_id
      left join lateral (
        select po.supplier_id, s.company_name, s.phone, pi.purchase_price
        from purchase_items pi
        join purchase_orders po on po.id = pi.purchase_order_id
        join suppliers s on s.id = po.supplier_id
        where pi.product_id = p.id and po.store_id = p.store_id and po.status = 'COMPLETED'
        order by po.id desc limit 1
      ) lp on true
      where p.is_active = 1 and p.organization_id = ${organizationId} and p.store_id = ${currentStoreId}
        and p.stock <= p.minimum_stock
      order by (p.stock - p.minimum_stock), p.name
      limit 500
    `);
    const rows = (res.rows || []).map((r: any) => ({
      ...r,
      suggested_qty: Number(r.suggested_qty),
      last_purchase_price: Number(r.last_purchase_price || 0) / 100, // paise -> rupees
      selling_price: Number(r.selling_price || 0) / 100,
    }));
    return rows;
  }

  async getInventoryValuation(): Promise<any> {
    const { organizationId, currentStoreId } = getTenantContext();
    if (!currentStoreId || !organizationId) {
      throw new ValidationError("Store and Organization context are required");
    }

    const [summary] = await db
      .select({
        totalProducts: sql<string>`COUNT(*)`,
        totalStock: sql<string>`COALESCE(SUM(${products.stock}), 0)`,
        costValue: sql<string>`COALESCE(SUM(${products.stock} * ${products.average_cost}), 0)`,
        sellingValue: sql<string>`COALESCE(SUM(${products.stock} * ${products.selling_price}), 0)`,
      })
      .from(products)
      .where(and(eq(products.is_active, 1), eq(products.organization_id, organizationId), eq(products.store_id, currentStoreId)));

    const costVal = Number(summary?.costValue || 0);
    const sellVal = Number(summary?.sellingValue || 0);
    const potentialProfit = Math.max(0, sellVal - costVal);

    return {
      totalProducts: Number(summary?.totalProducts || 0),
      totalStock: Number(summary?.totalStock || 0),
      inventoryCostValue_INR: costVal / 100.0,
      inventorySellingValue_INR: sellVal / 100.0,
      potentialProfit_INR: potentialProfit / 100.0,
      margin_percent: sellVal > 0 ? Math.round((potentialProfit / sellVal) * 100) : 0,
    };
  }
}
