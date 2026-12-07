import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, MessageCircle, ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { API_BASE_URL, apiFetch } from "@/lib/api";
import { buildWhatsAppDirectUrl, normalizeWhatsAppPhoneNumber } from "@/lib/invoice-share-format";

export type ReorderRow = {
  id: number;
  name: string;
  sku: string;
  barcode: string | null;
  gst: number;
  selling_price: number; // rupees
  stock: number;
  minimum_stock: number;
  suggested_qty: number;
  supplier_id: number | null;
  preferred_supplier: string | null;
  supplier_phone: string | null;
  last_purchase_price: number; // rupees
};

export function useLowStock() {
  return useQuery<ReorderRow[]>({
    queryKey: ["reorder-suggestions"],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const json = await (await apiFetch(`${API_BASE_URL}/inventory/reorder-suggestions`)).json();
      return Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
    },
  });
}

/**
 * Low-stock products grouped by supplier, with a ready order per supplier. Nothing is written until
 * the goods arrive: "Send order" opens WhatsApp, "Receive stock" pre-fills the purchase form.
 */
export function ReorderPanel({ onReceive }: { onReceive: (supplierId: number | null, rows: ReorderRow[], qty: Record<number, number>) => void }) {
  const { data: rows = [] } = useLowStock();
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState<Record<number, number>>({});

  const groups = useMemo(() => {
    const map = new Map<string, { supplierId: number | null; name: string; phone: string | null; rows: ReorderRow[] }>();
    for (const r of rows) {
      const key = String(r.supplier_id ?? "none");
      if (!map.has(key)) map.set(key, { supplierId: r.supplier_id, name: r.preferred_supplier || "No supplier yet", phone: r.supplier_phone, rows: [] });
      map.get(key)!.rows.push(r);
    }
    return [...map.values()];
  }, [rows]);

  if (rows.length === 0) return null;
  const q = (r: ReorderRow) => qty[r.id] ?? r.suggested_qty;

  const sendOrder = (g: (typeof groups)[number]) => {
    if (!normalizeWhatsAppPhoneNumber(g.phone)) return toast.error("Add the supplier's mobile number first (Suppliers page)");
    const lines = g.rows.map((r, i) => `${i + 1}. ${r.name}${r.sku ? ` (${r.sku})` : ""} — ${q(r)} pcs`);
    const text = `Namaste ${g.name} 🙏\n\nKripya yeh maal bhej dein:\n${lines.join("\n")}\n\nDhanyavaad!`;
    window.open(buildWhatsAppDirectUrl(text, g.phone), "_blank");
  };

  return (
    <div className="card-soft border-amber-500/30 p-3">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-3 text-left" aria-expanded={open}>
        <div className="flex items-center gap-3">
          <div className="size-10 rounded-xl bg-amber-500/10 text-amber-600 grid place-items-center">
            <AlertTriangle className="size-5" />
          </div>
          <div>
            <div className="text-sm font-bold">Low stock: {rows.length} {rows.length === 1 ? "item needs" : "items need"} reorder</div>
            <div className="text-xs text-muted-foreground">Orders ready for {groups.length} supplier{groups.length > 1 ? "s" : ""}</div>
          </div>
        </div>
        <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          {groups.map((g) => (
            <div key={String(g.supplierId)} className="rounded-xl border border-border p-2.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold">{g.name}</div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" className="h-8 rounded-lg text-xs" onClick={() => sendOrder(g)}>
                    <MessageCircle className="mr-1 size-3.5 text-emerald-600" /> Send order
                  </Button>
                  <Button size="sm" className="h-8 rounded-lg text-xs" onClick={() => onReceive(g.supplierId, g.rows, Object.fromEntries(g.rows.map((r) => [r.id, q(r)])))}>
                    <ShoppingCart className="mr-1 size-3.5" /> Receive stock
                  </Button>
                </div>
              </div>
              <ul className="space-y-1 text-xs">
                {g.rows.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2">
                    <span>
                      {r.name} <span className={r.stock <= 0 ? "text-rose-600" : "text-amber-600"}>({r.stock} left, min {r.minimum_stock})</span>
                    </span>
                    <input
                      type="number"
                      min={1}
                      value={q(r)}
                      onChange={(e) => setQty({ ...qty, [r.id]: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                      aria-label={`Order quantity for ${r.name}`}
                      className="h-7 w-16 rounded-md border border-border bg-elevated px-1.5 text-right tabular"
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Top-bar alert: how many products are at or below their minimum stock. One cached request per 5 minutes. */
export function LowStockBell() {
  const { data: rows = [] } = useLowStock();
  if (rows.length === 0) return null;
  return (
    <Link
      to="/purchases"
      className="relative grid size-10 place-items-center rounded-full bg-amber-500/10 text-amber-600"
      aria-label={`${rows.length} products low on stock`}
      title={`${rows.length} products low on stock`}
    >
      <AlertTriangle className="size-4" />
      <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-4 text-white">
        {rows.length > 99 ? "99+" : rows.length}
      </span>
    </Link>
  );
}
