import { useEffect, useState } from "react";
import { toast } from "sonner";
import { KeyRound, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { API_BASE_URL, apiFetch } from "@/lib/api";

export const SECURITY_QUESTIONS = [
  "Aapke pehle school ka naam? (Your first school's name?)",
  "Aapki maa ka gaon / shehar? (Your mother's village or town?)",
  "Bachpan ka nickname? (Your childhood nickname?)",
  "Aapki pehli dukaan / kaam ka naam? (Name of your first shop or job?)",
  "Sabse pasandida teacher ka naam? (Your favourite teacher's name?)",
  "Papa ka janm-sthan (shehar)? (City where your father was born?)",
];

export function apiErrorMessage(json: any, fallback: string): string {
  if (typeof json?.error === "string") return json.error;
  return json?.message || json?.error?.message || fallback;
}

export async function postJson(path: string, body: unknown) {
  const res = await apiFetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.success === false) throw new Error(apiErrorMessage(json, `Request failed (${res.status})`));
  return json?.data;
}

/** 4 boxes in one input: digits only, numeric keypad on phones. */
export function PinInput({ value, onChange, label, autoFocus }: { value: string; onChange: (v: string) => void; label: string; autoFocus?: boolean }) {
  return (
    <Input
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={4}
      pattern="\d{4}"
      aria-label={label}
      placeholder="••••"
      autoFocus={autoFocus}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 4))}
      className="h-12 rounded-xl text-center text-2xl tracking-[0.6em] tabular"
    />
  );
}

function QuestionPicker({ index, value, onChange, exclude }: { index: number; value: { question: string; answer: string }; onChange: (v: { question: string; answer: string }) => void; exclude: string }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-semibold" htmlFor={`sq-${index}`}>Security question {index + 1}</Label>
      <select
        id={`sq-${index}`}
        value={value.question}
        onChange={(e) => onChange({ ...value, question: e.target.value })}
        className="h-10 w-full rounded-xl border border-border bg-elevated px-2 text-sm"
      >
        {SECURITY_QUESTIONS.filter((q) => q !== exclude).map((q) => <option key={q} value={q}>{q}</option>)}
      </select>
      <Input
        aria-label={`Answer ${index + 1}`}
        placeholder="Your answer (only you know it)"
        value={value.answer}
        onChange={(e) => onChange({ ...value, answer: e.target.value })}
        className="h-10 rounded-xl"
      />
    </div>
  );
}

/** Set a new PIN (first time, or change with the current PIN) plus two security questions. */
export function PinSetupForm({ needsCurrent, onDone }: { needsCurrent: boolean; onDone: () => void }) {
  const [currentPin, setCurrentPin] = useState("");
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [q1, setQ1] = useState({ question: SECURITY_QUESTIONS[0], answer: "" });
  const [q2, setQ2] = useState({ question: SECURITY_QUESTIONS[2], answer: "" });
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pin.length !== 4) return toast.error("PIN must be 4 digits");
    if (pin !== confirm) return toast.error("The two PINs do not match");
    if (q1.answer.trim().length < 2 || q2.answer.trim().length < 2) return toast.error("Answer both questions");
    setBusy(true);
    try {
      await postJson("/auth/pin", { pin, currentPin: needsCurrent ? currentPin : undefined, questions: [q1, q2] });
      toast.success("Admin PIN saved. Use it to switch to admin on any cashier device.");
      onDone();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      {needsCurrent && (
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Current PIN</Label>
          <PinInput value={currentPin} onChange={setCurrentPin} label="Current PIN" />
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">New 4-digit PIN</Label>
          <PinInput value={pin} onChange={setPin} label="New PIN" autoFocus={!needsCurrent} />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Type it again</Label>
          <PinInput value={confirm} onChange={setConfirm} label="Confirm PIN" />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Answers help you reset the PIN if you forget it. Case and spaces do not matter.</p>
      <QuestionPicker index={0} value={q1} onChange={setQ1} exclude={q2.question} />
      <QuestionPicker index={1} value={q2} onChange={setQ2} exclude={q1.question} />
      <Button type="submit" className="w-full rounded-xl" disabled={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : "Save PIN"}
      </Button>
    </form>
  );
}

/** Forgot PIN: answer the two saved questions, then choose a new PIN. */
export function PinResetForm({ onDone }: { onDone: () => void }) {
  const [questions, setQuestions] = useState<string[] | null>(null);
  const [answers, setAnswers] = useState(["", ""]);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch(`${API_BASE_URL}/auth/pin`)
      .then((r) => r.json())
      .then((j) => setQuestions(j?.data?.questions || []))
      .catch(() => setQuestions([]));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pin.length !== 4) return toast.error("PIN must be 4 digits");
    setBusy(true);
    try {
      await postJson("/auth/pin/reset", { answers, newPin: pin });
      toast.success("New PIN saved");
      onDone();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (questions === null) return <Loader2 className="size-5 animate-spin text-muted-foreground" />;
  if (questions.length !== 2) return <p className="text-sm text-muted-foreground">No security questions were saved. Ask Apka Bill support to reset your PIN.</p>;

  return (
    <form onSubmit={submit} className="space-y-4">
      {questions.map((q, i) => (
        <div key={q} className="space-y-1.5">
          <Label className="text-xs font-semibold">{q}</Label>
          <Input aria-label={`Answer ${i + 1}`} value={answers[i]} onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))} className="h-10 rounded-xl" />
        </div>
      ))}
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">New 4-digit PIN</Label>
        <PinInput value={pin} onChange={setPin} label="New PIN" />
      </div>
      <Button type="submit" className="w-full rounded-xl" disabled={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : "Reset PIN"}
      </Button>
    </form>
  );
}

/** Shown once per session to an owner/admin/manager who has no PIN yet. "Later" hides it until next sign-in. */
export function PinSetupPrompt({ user }: { user: any }) {
  const role = String(user?.role || "").toLowerCase();
  const needs = ["owner", "admin", "manager"].includes(role) && user?.has_admin_pin === false;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (needs && !sessionStorage.getItem("orion_pin_prompt_later")) setOpen(true);
  }, [needs]);
  if (!needs) return null;
  const later = () => {
    sessionStorage.setItem("orion_pin_prompt_later", "1");
    setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={(v) => (v ? setOpen(true) : later())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><KeyRound className="size-5 text-primary" /> Set your admin PIN</DialogTitle>
          <DialogDescription>
            A 4-digit PIN opens your full dashboard on a cashier's phone or counter. Set it once.
          </DialogDescription>
        </DialogHeader>
        <PinSetupForm needsCurrent={false} onDone={() => { setOpen(false); window.location.reload(); }} />
        <Button variant="ghost" className="w-full rounded-xl" onClick={later}>Later</Button>
      </DialogContent>
    </Dialog>
  );
}

/** Settings card: change PIN, forgot PIN, or first setup. */
export function AdminPinCard() {
  const [status, setStatus] = useState<{ hasPin: boolean } | null>(null);
  const [mode, setMode] = useState<"none" | "change" | "forgot">("none");
  const load = () =>
    apiFetch(`${API_BASE_URL}/auth/pin`).then((r) => r.json()).then((j) => setStatus(j?.data || null)).catch(() => setStatus(null));
  useEffect(() => { load(); }, []);
  if (!status) return null;
  const done = () => { setMode("none"); load(); };

  return (
    <div className="card-soft space-y-4 p-5">
      <div className="flex items-center gap-2 text-base font-bold"><KeyRound className="size-5 text-primary" /> Admin PIN</div>
      <p className="text-xs text-muted-foreground">
        {status.hasPin ? "Your PIN is set. Use it on a cashier device: menu → Switch to admin." : "No PIN yet. Set one to switch to admin on cashier devices."}
      </p>
      {mode === "none" && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="rounded-xl" onClick={() => setMode("change")}>{status.hasPin ? "Change PIN" : "Set PIN"}</Button>
          {status.hasPin && <Button size="sm" variant="outline" className="rounded-xl" onClick={() => setMode("forgot")}>Forgot PIN</Button>}
        </div>
      )}
      {mode === "change" && <PinSetupForm needsCurrent={status.hasPin} onDone={done} />}
      {mode === "forgot" && <PinResetForm onDone={done} />}
      {mode !== "none" && <Button size="sm" variant="ghost" className="rounded-xl" onClick={() => setMode("none")}>Cancel</Button>}
    </div>
  );
}
