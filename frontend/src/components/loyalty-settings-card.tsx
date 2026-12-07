import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getSettingsApi, updateSettingsApi } from "@/lib/api";

/** Store loyalty rules. Saved straight to settings; billing reads them from the ["store-settings"] query. */
export function LoyaltySettingsCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["store-settings"], queryFn: getSettingsApi, staleTime: 5 * 60_000 });
  const [enabled, setEnabled] = useState(false);
  const [perHundred, setPerHundred] = useState("1");
  const [pointValue, setPointValue] = useState("1");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!data) return;
    setEnabled(data.loyalty_enabled === "1");
    setPerHundred(data.loyalty_points_per_100 || "1");
    setPointValue(data.loyalty_point_value || "1");
  }, [data]);

  const save = async () => {
    const per = Number(perHundred), val = Number(pointValue);
    if (!(per >= 0) || !(val > 0)) return toast.error("Enter valid numbers");
    setSaving(true);
    try {
      await updateSettingsApi({ loyalty_enabled: enabled ? "1" : "0", loyalty_points_per_100: String(per), loyalty_point_value: String(val) });
      await qc.invalidateQueries({ queryKey: ["store-settings"] });
      toast.success("Loyalty settings saved");
    } catch (e: any) {
      toast.error(e.message || "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-border p-4">
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="size-4" />
        Loyalty points
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold" htmlFor="loyalty-per-100">Points earned per ₹100 spent</Label>
          <Input id="loyalty-per-100" type="number" min={0} step="0.5" value={perHundred} onChange={(e) => setPerHundred(e.target.value)} className="h-9 rounded-xl text-xs" disabled={!enabled} />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold" htmlFor="loyalty-value">Value of 1 point (₹)</Label>
          <Input id="loyalty-value" type="number" min={0.01} step="0.01" value={pointValue} onChange={(e) => setPointValue(e.target.value)} className="h-9 rounded-xl text-xs" disabled={!enabled} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Example: a ₹1,000 bill earns {Math.floor(10 * (Number(perHundred) || 0))} points, worth {"₹"}{(Math.floor(10 * (Number(perHundred) || 0)) * (Number(pointValue) || 0)).toFixed(2)} on a later bill.
      </p>
      <Button size="sm" className="rounded-xl" onClick={save} disabled={saving}>Save loyalty settings</Button>
    </div>
  );
}
