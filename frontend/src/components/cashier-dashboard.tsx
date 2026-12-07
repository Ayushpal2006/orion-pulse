import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { IndianRupee, Loader2, Receipt, ShieldCheck, ShoppingCart, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { inr } from "@/lib/format";
import { API_BASE_URL, apiFetch } from "@/lib/api";
import { formatToKolkataDateTime } from "@/lib/datetime";
import { AdminUnlockDialog } from "@/components/admin-unlock";

type SaleRow = {
  id: number;
  invoice_number: string;
  cashier_name: string | null;
  payment_method: string;
  grand_total: number; // paise
  balance: number; // paise
  status: string;
  created_at: string;
};

function myName(): string {
  try {
    return JSON.parse(localStorage.getItem("apka_cached_session") || "{}")?.user?.name || "";
  } catch {
    return "";
  }
}

/** Cashier home: only this cashier's sales today, cash in drawer, udhaar given. No profit or stock value. */
export function CashierDashboard() {
  const [unlockOpen, setUnlockOpen] = useState(false);
  const name = myName();
  const { data: sales = [], isLoading } = useQuery<SaleRow[]>({
    queryKey: ["sales-today"],
    staleTime: 60_000,
    queryFn: async () => {
      const json = await (await apiFetch(`${API_BASE_URL}/sales/today`)).json();
      return Array.isArray(json?.data) ? json.data : [];
    },
  });

  const mine = useMemo(
    () => sales.filter((s) => s.status === "COMPLETED" && (!name || s.cashier_name === name)).sort((a, b) => b.id - a.id),
    [sales, name],
  );
  const stats = useMemo(() => {
    const byMethod: Record<string, number> = {};
    let total = 0, udhaar = 0;
    for (const s of mine) {
      const paid = s.grand_total - s.balance;
      total += s.grand_total;
      udhaar += s.balance;
      byMethod[s.payment_method] = (byMethod[s.payment_method] || 0) + paid;
    }
    return { total: total / 100, udhaar: udhaar / 100, count: mine.length, cash: (byMethod.Cash || 0) / 100, upi: (byMethod.UPI || 0) / 100 };
  }, [mine]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Namaste{name ? `, ${name}` : ""}</h1>
          <p className="text-sm text-muted-foreground">Your sales today</p>
        </div>
        <Button variant="outline" className="rounded-xl" onClick={() => setUnlockOpen(true)}>
          <ShieldCheck className="mr-2 size-4" /> Switch to admin
        </Button>
      </div>

      <Link to="/billing" className="flex items-center justify-center gap-3 rounded-2xl bg-primary p-5 text-lg font-bold text-primary-foreground shadow-sm">
        <ShoppingCart className="size-6" /> New bill
      </Link>

      {isLoading ? (
        <div className="flex h-24 items-center justify-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { label: "Bills", value: String(stats.count) },
            { label: "Total sales", value: inr(stats.total) },
            { label: "Cash in drawer", value: inr(stats.cash) },
            { label: "UPI received", value: inr(stats.upi) },
          ].map((k) => (
            <div key={k.label} className="card-soft p-4">
              <div className="text-xs text-muted-foreground">{k.label}</div>
              <div className="tabular text-xl font-bold">{k.value}</div>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Link to="/customers" className="card-soft flex items-center gap-3 p-4">
          <IndianRupee className="size-5 text-rose-600" />
          <div>
            <div className="text-sm font-semibold">Udhaar</div>
            <div className="text-xs text-muted-foreground">Given today: {inr(stats.udhaar)}</div>
          </div>
        </Link>
        <Link to="/customers" className="card-soft flex items-center gap-3 p-4">
          <Users className="size-5 text-primary" />
          <div className="text-sm font-semibold">Customers</div>
        </Link>
      </div>

      <div className="card-soft p-4">
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><Receipt className="size-4" /> Recent bills</div>
        {mine.length === 0 ? (
          <p className="text-sm text-muted-foreground">No bills yet today.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {mine.slice(0, 10).map((s) => (
              <li key={s.id} className="flex justify-between gap-2 py-2">
                <span>
                  <span className="font-medium">{s.invoice_number}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{formatToKolkataDateTime(s.created_at)} · {s.payment_method}</span>
                </span>
                <span className="tabular font-semibold">{inr(s.grand_total / 100)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <AdminUnlockDialog open={unlockOpen} onOpenChange={setUnlockOpen} />
    </div>
  );
}
