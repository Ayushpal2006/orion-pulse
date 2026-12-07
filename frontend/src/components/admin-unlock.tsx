import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, ShieldCheck } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { API_BASE_URL, apiFetch } from "@/lib/api";
import { PinInput, apiErrorMessage } from "@/components/admin-pin";

// The cashier's own session is parked here while an admin is unlocked on the same device.
const CASHIER_SESSION = "orion_cashier_session";
const ELEVATED_UNTIL = "orion_elevated_until";

export function isElevated(): boolean {
  return typeof window !== "undefined" && !!localStorage.getItem(CASHIER_SESSION);
}

/** Drop the admin token and bring the cashier's session back. */
export function returnToCashier(reason?: string) {
  const parked = localStorage.getItem(CASHIER_SESSION);
  if (!parked) return;
  const { token, cachedSession } = JSON.parse(parked);
  localStorage.setItem("token", token);
  if (cachedSession) localStorage.setItem("apka_cached_session", cachedSession);
  else localStorage.removeItem("apka_cached_session");
  localStorage.removeItem(CASHIER_SESSION);
  localStorage.removeItem(ELEVATED_UNTIL);
  if (reason) sessionStorage.setItem("orion_role_notice", reason);
  window.location.href = "/";
}

/** Admin access ends on its own after 2 hours, or when the app is opened after that. */
export function useElevationExpiry() {
  useEffect(() => {
    const check = () => {
      const until = Number(localStorage.getItem(ELEVATED_UNTIL) || 0);
      if (isElevated() && until && Date.now() > until) returnToCashier("Admin access ended. Back in cashier mode.");
    };
    check();
    const notice = sessionStorage.getItem("orion_role_notice");
    if (notice) {
      sessionStorage.removeItem("orion_role_notice");
      toast.info(notice);
    }
    const t = setInterval(check, 60_000);
    return () => clearInterval(t);
  }, []);
}

/** Cashier device: the owner/admin types their password to open the full dashboard. */
export function AdminUnlockDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [password, setPassword] = useState("");
  const [usePassword, setUsePassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const ready = usePassword ? !!password : password.length === 4;

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/auth/elevate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(usePassword ? { password } : { pin: password }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.data?.token) throw new Error(apiErrorMessage(json, "Could not unlock"));
      if (!isElevated()) {
        localStorage.setItem(
          CASHIER_SESSION,
          JSON.stringify({ token: localStorage.getItem("token"), cachedSession: localStorage.getItem("apka_cached_session") }),
        );
      }
      localStorage.setItem("token", json.data.token);
      localStorage.setItem(ELEVATED_UNTIL, String(json.data.expiresAt));
      localStorage.removeItem("apka_cached_session");
      sessionStorage.setItem("orion_role_notice", `Admin mode on (${json.data.user.name}). It ends in 2 hours.`);
      window.location.href = "/";
    } catch (err: any) {
      toast.error(err.message || "Could not unlock");
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) setPassword(""); }}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={unlock}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><ShieldCheck className="size-5 text-primary" /> Switch to admin</DialogTitle>
            <DialogDescription>
              Owner or admin: enter your {usePassword ? "account password" : "4-digit admin PIN"} to open the full dashboard on this device.
            </DialogDescription>
          </DialogHeader>
          <div className="my-4">
            {usePassword ? (
              <Input
                type="password"
                autoFocus
                autoComplete="current-password"
                aria-label="Admin password"
                placeholder="Admin password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-11 rounded-xl"
              />
            ) : (
              <PinInput value={password} onChange={setPassword} label="Admin PIN" autoFocus />
            )}
            <button
              type="button"
              className="mt-2 text-xs text-primary underline-offset-2 hover:underline"
              onClick={() => { setUsePassword(!usePassword); setPassword(""); }}
            >
              {usePassword ? "Use PIN instead" : "No PIN yet? Use password"}
            </button>
          </div>
          <DialogFooter>
            <Button type="submit" className="w-full rounded-xl" disabled={busy || !ready}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : "Unlock"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
