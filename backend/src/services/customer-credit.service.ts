import { db } from "../db";
import { customers, customer_payments, sales } from "../db/schema";
import { and, eq, gt, desc, ne, sql } from "drizzle-orm";
import { getTenantContext } from "../db/context";
import { NotFoundError, ValidationError } from "../utils/errors";

/** Udhaar (customer credit): who owes what, their bill/payment history, and recording a payment. Money in DB is paise. */
export class CustomerCreditService {
  private scope() {
    const { organizationId, currentStoreId } = getTenantContext();
    if (!organizationId || !currentStoreId) throw new ValidationError("Store context is required");
    return { orgId: organizationId, storeId: currentStoreId };
  }

  async listDues() {
    const { orgId, storeId } = this.scope();
    const rows = await db
      .select({
        id: customers.id,
        name: customers.name,
        phone: customers.phone,
        credit_balance: customers.credit_balance,
        loyalty_points: customers.loyalty_points,
        last_visit: customers.last_visit,
      })
      .from(customers)
      .where(and(eq(customers.organization_id, orgId), eq(customers.store_id, storeId), gt(customers.credit_balance, 0), sql`coalesce(${customers.phone}, '') <> '0000000000'`, eq(customers.is_system, 0)))
      .orderBy(desc(customers.credit_balance))
      .limit(500);
    return rows.map((r) => ({ ...r, credit_balance: r.credit_balance / 100 }));
  }

  async getLedger(customerId: number) {
    const { orgId, storeId } = this.scope();
    const [customer] = await db
      .select({ id: customers.id, name: customers.name, phone: customers.phone, credit_balance: customers.credit_balance, loyalty_points: customers.loyalty_points })
      .from(customers)
      .where(and(eq(customers.id, customerId), eq(customers.organization_id, orgId), eq(customers.store_id, storeId)))
      .limit(1);
    if (!customer) throw new NotFoundError("Customer not found");

    const [bills, payments] = await Promise.all([
      db
        .select({ id: sales.id, invoice: sales.invoice_number, date: sales.created_at, total: sales.grand_total, paid: sales.paid_amount, due: sales.credit_added })
        .from(sales)
        .where(and(eq(sales.customer_id, customerId), eq(sales.organization_id, orgId), eq(sales.store_id, storeId), gt(sales.credit_added, 0), ne(sales.status, "VOID"), ne(sales.status, "DELETED")))
        .orderBy(desc(sales.created_at))
        .limit(200),
      db
        .select()
        .from(customer_payments)
        .where(and(eq(customer_payments.customer_id, customerId), eq(customer_payments.organization_id, orgId), eq(customer_payments.store_id, storeId)))
        .orderBy(desc(customer_payments.created_at))
        .limit(200),
    ]);

    const entries = [
      ...bills.map((b) => ({ type: "BILL" as const, id: b.id, date: b.date, invoice: b.invoice, amount: b.due / 100, total: b.total / 100, paid: b.paid / 100 })),
      ...payments.map((p) => ({ type: "PAYMENT" as const, id: p.id, date: p.created_at, amount: p.amount / 100, method: p.payment_method, notes: p.notes, balanceAfter: p.balance_after / 100 })),
    ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    return { customer: { ...customer, credit_balance: customer.credit_balance / 100 }, entries };
  }

  /** amountRupees is converted to paise once here. */
  async recordPayment(customerId: number, amountRupees: number, paymentMethod: string, notes: string | null, createdBy: string) {
    const { orgId, storeId } = this.scope();
    const amount = Math.round(Number(amountRupees) * 100);
    if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError("Enter an amount greater than 0");

    return db.transaction(async (tx) => {
      const [customer] = await tx
        .select({ id: customers.id, credit_balance: customers.credit_balance })
        .from(customers)
        .where(and(eq(customers.id, customerId), eq(customers.organization_id, orgId), eq(customers.store_id, storeId)))
        .for("update");
      if (!customer) throw new NotFoundError("Customer not found");
      if (amount > customer.credit_balance) {
        throw new ValidationError(`Amount is more than the due of ₹${(customer.credit_balance / 100).toFixed(2)}`);
      }
      const balanceAfter = customer.credit_balance - amount;
      await tx.update(customers).set({ credit_balance: balanceAfter, updated_at: new Date() }).where(eq(customers.id, customer.id));
      const [payment] = await tx
        .insert(customer_payments)
        .values({ organization_id: orgId, store_id: storeId, customer_id: customer.id, amount, payment_method: paymentMethod || "Cash", notes, balance_after: balanceAfter, created_by: createdBy })
        .returning();
      return { paymentId: payment.id, amount: amount / 100, balanceAfter: balanceAfter / 100 };
    });
  }
}
