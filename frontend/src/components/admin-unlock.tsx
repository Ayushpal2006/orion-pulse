import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Loader2, ShieldCheck, UserRound } from "lucide-react";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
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
              Owner, admin or manager: enter your {usePassword ? "account password" : "4-digit admin PIN"} to open the full dashboard on this device.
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

/** Owner/admin/manager hands this device to a cashier. Their own session is not kept: going back needs the PIN. */
export async function switchToCashier(userId: number, name: string) {
  const res = await apiFetch(`${API_BASE_URL}/auth/switch-to-cashier`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.data?.token) throw new Error(apiErrorMessage(json, "Could not switch to cashier"));
  localStorage.removeItem(CASHIER_SESSION);
  localStorage.removeItem(ELEVATED_UNTIL);
  localStorage.setItem("token", json.data.token);
  localStorage.removeItem("apka_cached_session");
  sessionStorage.setItem("orion_role_notice", `Cashier mode on (${name}). Use your PIN to switch back.`);
  window.location.href = "/";
}

/** "Switch role" block for the account menu: shows the current role and the roles this device can move to. */
export function RoleSwitchItems({ role, elevated, onUnlock }: { role: string; elevated: boolean; onUnlock: () => void }) {
  const isCashier = role.toLowerCase() === "cashier";
  const [cashiers, setCashiers] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    if (isCashier || elevated) return;
    apiFetch(`${API_BASE_URL}/auth/switch-targets`)
      .then((r) => r.json())
      .then((j) => setCashiers(j?.data?.cashiers || []))
      .catch(() => setCashiers([]));
  }, [isCashier, elevated]);

  const current = (label: string) => (
    <DropdownMenuItem disabled>
      <Check className="mr-2 size-4" /> {label} (now)
    </DropdownMenuItem>
  );

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-xs text-muted-foreground">Switch role</DropdownMenuLabel>
      {isCashier ? (
        <>
          {current("Cashier")}
          <DropdownMenuItem onClick={onUnlock}>
            <ShieldCheck className="mr-2 size-4" /> Manager (PIN)
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onUnlock}>
            <ShieldCheck className="mr-2 size-4" /> Admin / Owner (PIN)
          </DropdownMenuItem>
        </>
      ) : (
        <>
          {current(role)}
          {elevated ? (
            <DropdownMenuItem onClick={() => returnToCashier("Back in cashier mode.")}>
              <UserRound className="mr-2 size-4" /> Cashier (back)
            </DropdownMenuItem>
          ) : cashiers.length === 0 ? (
            <DropdownMenuItem disabled>
              <UserRound className="mr-2 size-4" /> No cashier in this store
            </DropdownMenuItem>
          ) : (
            cashiers.map((c) => (
              <DropdownMenuItem
                key={c.id}
                onClick={() => switchToCashier(c.id, c.name).catch((e) => toast.error(e.message))}
              >
                <UserRound className="mr-2 size-4" /> Cashier: {c.name}
              </DropdownMenuItem>
            ))
          )}
        </>
      )}
    </>
  );
}
