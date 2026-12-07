import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, IndianRupee, Loader2, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { API_BASE_URL, apiFetch, getSettingsApi } from "@/lib/api";
import { apiErrorMessage } from "@/components/admin-pin";
import { buildWhatsAppDirectUrl, normalizeWhatsAppPhoneNumber } from "@/lib/invoice-share-format";
import { formatToKolkataDate } from "@/lib/datetime";

type Due = { id: number; name: string; phone: string | null; credit_balance: number; loyalty_points: number };
type Entry =
  | { type: "BILL"; id: number; date: string; invoice: string; amount: number; total: number }
  | { type: "PAYMENT"; id: number; date: string; amount: number; method: string; notes: string | null; balanceAfter: number };

async function getJson(url: string, init?: RequestInit) {
  const res = await apiFetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) throw new Error(apiErrorMessage(json, `HTTP ${res.status}`));
  return json.data;
}

const REMINDER_KEY = "orion_wa_template_payment_reminder";
const DEFAULT_REMINDER =
  "Namaste {customer_name} 🙏\n\n{shop_name} par aapka ₹{balance_due} baaki hai.\nKripya suvidha anusaar payment kar dein.{upi_line}\n\nDhanyavaad!";

function reminderText(d: Due, shopName: string, upiId: string) {
  const saved = typeof window !== "undefined" ? localStorage.getItem(REMINDER_KEY) : null;
  return (saved || DEFAULT_REMINDER)
    .replaceAll("{customer_name}", d.name.startsWith("Customer - ") ? "" : d.name)
    .replaceAll("{shop_name}", shopName || "hamari dukaan")
    .replaceAll("{balance_due}", d.credit_balance.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
    .replaceAll("{upi_line}", upiId ? `\nUPI: ${upiId}` : "")
    .replaceAll(/\{(invoice_number|invoice_link|payment_link|date|amount)\}/g, "");
}

/** Udhaar list: who owes money, their bills and payments, collect a payment, send a WhatsApp reminder. */
export function UdhaarPanel() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("Cash");
  const [saving, setSaving] = useState(false);

  const { data: dues = [], isLoading } = useQuery<Due[]>({
    queryKey: ["udhaar-dues"],
    queryFn: () => getJson(`${API_BASE_URL}/customer-credit/dues`),
    staleTime: 60_000,
  });
  const { data: settings } = useQuery({ queryKey: ["store-settings"], queryFn: getSettingsApi, staleTime: 5 * 60_000 });
  const { data: ledger, isLoading: ledgerLoading } = useQuery<{ entries: Entry[] }>({
    queryKey: ["udhaar-ledger", expanded],
    enabled: expanded !== null,
    queryFn: () => getJson(`${API_BASE_URL}/customer-credit/${expanded}/ledger`),
  });

  const total = dues.reduce((s, d) => s + d.credit_balance, 0);
  const shopName = settings?.shop_name ?? settings?.storeName ?? "";
  const upiId = settings?.shop_upi_id ?? settings?.upiId ?? "";

  const collect = async (d: Due) => {
    const value = Number(amount);
    if (!(value > 0)) return toast.error("Enter the amount received");
    setSaving(true);
    try {
      const res = await getJson(`${API_BASE_URL}/customer-credit/${d.id}/payments`, {
        method: "POST",
        body: JSON.stringify({ amount: value, paymentMethod: method }),
      });
      toast.success(`${inr(value)} received from ${d.name}. Due now ${inr(res.balanceAfter)}`);
      setAmount("");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["udhaar-dues"] }),
        qc.invalidateQueries({ queryKey: ["udhaar-ledger", d.id] }),
        qc.invalidateQueries({ queryKey: ["customer-account", d.id] }),
      ]);
    } catch (e: any) {
      toast.error(e.message || "Could not save payment");
    } finally {
      setSaving(false);
    }
  };

  const remind = (d: Due) => {
    if (!normalizeWhatsAppPhoneNumber(d.phone)) return toast.error("This customer has no valid mobile number");
    window.open(buildWhatsAppDirectUrl(reminderText(d, shopName, upiId), d.phone), "_blank");
  };

  return (
    <div className="card-soft p-3">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-3 text-left" aria-expanded={open}>
        <div className="flex items-center gap-3">
          <div className="size-10 rounded-xl bg-rose-500/10 text-rose-600 grid place-items-center">
            <IndianRupee className="size-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-foreground">Udhaar (credit)</div>
            <div className="text-xs text-muted-foreground">
              {isLoading ? "Loading…" : dues.length === 0 ? "Nobody owes money" : `${dues.length} customers owe ${inr(total)}`}
            </div>
          </div>
        </div>
        <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>

      {open && dues.length > 0 && (
        <div className="mt-3 divide-y divide-border rounded-xl border border-border">
          {dues.map((d) => (
            <div key={d.id} className="p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" className="text-left" onClick={() => { setExpanded(expanded === d.id ? null : d.id); setAmount(""); }}>
                  <div className="text-sm font-semibold">{d.name}</div>
                  <div className="text-xs text-muted-foreground">{d.phone || "No phone"}</div>
                </button>
                <div className="flex items-center gap-2">
                  <span className="tabular text-sm font-bold text-rose-600">{inr(d.credit_balance)}</span>
                  <Button size="sm" variant="outline" className="h-8 rounded-lg text-xs" onClick={() => remind(d)}>
                    <MessageCircle className="mr-1 size-3.5 text-emerald-600" /> Remind
                  </Button>
                  <Button size="sm" className="h-8 rounded-lg text-xs" onClick={() => { setExpanded(d.id); setAmount(""); }}>
                    Collect
                  </Button>
                </div>
              </div>

              {expanded === d.id && (
                <div className="mt-2 space-y-2 rounded-lg bg-muted/40 p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={d.credit_balance}
                      placeholder={`Amount (max ${d.credit_balance})`}
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      aria-label="Amount received"
                      className="h-9 w-40 rounded-lg border border-border bg-elevated px-2 text-sm font-semibold tabular"
                    />
                    <select
                      value={method}
                      onChange={(e) => setMethod(e.target.value)}
                      aria-label="Payment method"
                      className="h-9 rounded-lg border border-border bg-elevated px-2 text-sm"
                    >
                      {["Cash", "UPI", "Card"].map((m) => <option key={m}>{m}</option>)}
                    </select>
                    <Button size="sm" className="h-9 rounded-lg" disabled={saving} onClick={() => collect(d)}>
                      {saving ? <Loader2 className="size-4 animate-spin" /> : "Save payment"}
                    </Button>
                    <Button size="sm" variant="ghost" className="h-9 rounded-lg text-xs" onClick={() => setAmount(String(d.credit_balance))}>
                      Full amount
                    </Button>
                  </div>
                  {ledgerLoading ? (
                    <Loader2 className="size-4 animate-spin text-muted-foreground" />
                  ) : (
                    <ul className="space-y-1 text-xs">
                      {(ledger?.entries || []).map((e) => (
                        <li key={`${e.type}-${e.id}`} className="flex justify-between gap-2">
                          <span className="text-muted-foreground">
                            {formatToKolkataDate(e.date)} · {e.type === "BILL" ? `Bill ${e.invoice}` : `Paid (${e.method})`}
                          </span>
                          <span className={cn("tabular font-semibold", e.type === "BILL" ? "text-rose-600" : "text-emerald-600")}>
                            {e.type === "BILL" ? "+" : "−"}{inr(e.amount)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
