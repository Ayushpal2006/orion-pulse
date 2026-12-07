import { Router } from "express";
import { z } from "zod";
import { CustomerCreditService } from "../services/customer-credit.service";

const router = Router();
const service = new CustomerCreditService();

const PaymentSchema = z.object({
  amount: z.number().positive(),
  paymentMethod: z.string().trim().max(30).optional().default("Cash"),
  notes: z.string().trim().max(300).optional().nullable(),
});

const idParam = (raw: unknown) => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

router.get("/dues", async (_req, res, next) => {
  try { res.json({ success: true, data: await service.listDues() }); } catch (e) { next(e); }
});

router.get("/:customerId/ledger", async (req, res, next) => {
  try {
    const id = idParam(req.params.customerId);
    if (!id) { res.status(400).json({ success: false, error: "Invalid customer id" }); return; }
    res.json({ success: true, data: await service.getLedger(id) });
  } catch (e) { next(e); }
});

router.post("/:customerId/payments", async (req, res, next) => {
  try {
    const id = idParam(req.params.customerId);
    const body = PaymentSchema.safeParse(req.body);
    if (!id || !body.success) { res.status(400).json({ success: false, error: body.success ? "Invalid customer id" : body.error.issues[0]?.message }); return; }
    const user: any = (req as any).user || {};
    const data = await service.recordPayment(id, body.data.amount, body.data.paymentMethod, body.data.notes ?? null, user.name || user.email || "Staff");
    res.status(201).json({ success: true, data });
  } catch (e) { next(e); }
});

export default router;
