import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";

type Form = { id?: number; type: "wallet" | "bank"; walletProvider: "vodafone_cash" | "orange_cash"; walletPhone: string; walletName: string; bankName: string; bankAccountOrPhone: string; bankFullName: string };
const EMPTY: Form = { type: "wallet", walletProvider: "vodafone_cash", walletPhone: "", walletName: "", bankName: "", bankAccountOrPhone: "", bankFullName: "" };
const PROVIDER: Record<string, string> = { vodafone_cash: "Vodafone Cash", orange_cash: "Orange Cash" };

/**
 * Batch 67 (owner request 11 Dec 2026): management set their own payment preference on My Profile — where their
 * salary should be sent. Finance reads the same list on the Payment Preferences page. Every change is logged.
 */
export function MyPaymentPreference() {
  const utils = trpc.useUtils();
  const { data } = trpc.employees.myPaymentMethods.useQuery();
  const [form, setForm] = useState<Form | null>(null);
  const refresh = () => utils.employees.myPaymentMethods.invalidate();
  const sticky = (list: string[]) => { for (const w of list) toast.warning(w, { duration: Infinity, closeButton: true }); };
  const fail = (e: { message: string }) => toast.error(e.message, { duration: Infinity, closeButton: true });
  const save = trpc.employees.saveMyPaymentMethod.useMutation({ onSuccess: (out) => { void refresh(); setForm(null); toast.success("Payment method saved"); sticky(out.warnings); }, onError: fail });
  const prefer = trpc.employees.setMyPreferredPaymentMethod.useMutation({ onSuccess: () => { void refresh(); toast.success("Preferred method changed"); }, onError: fail });
  const remove = trpc.employees.deleteMyPaymentMethod.useMutation({ onSuccess: (out) => { void refresh(); toast.success("Payment method removed"); sticky(out.warnings); }, onError: fail });
  if (!data || !data.linked) return null; // a login with no employee record is told so at the top of the page
  const methods = data.methods;
  const ready = form && (form.type === "wallet" ? !!form.walletPhone.trim() && !!form.walletName.trim() : !!form.bankName.trim() && !!form.bankAccountOrPhone.trim() && !!form.bankFullName.trim());
  const set = (patch: Partial<Form>) => setForm(f => (f ? { ...f, ...patch } : f));
  const label = "text-xs font-medium text-muted-foreground";
  return (
    <Card data-testid="my-payment-preference"><CardContent className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">My payment preference</p>
          <p className="text-xs text-muted-foreground">Where your salary should be sent. Finance pays to the one marked <b>Preferred</b>.</p>
        </div>
        {!form && <Button size="sm" onClick={() => setForm({ ...EMPTY })}>+ Add a method</Button>}
      </div>
      {methods.length === 0 && !form && <p role="alert" className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">You have no payment method on record. Add one so your salary can be paid.</p>}
      {methods.length > 0 && !methods.some(m => m.isPreferred) && <p role="alert" className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">None of your methods is marked preferred. Choose one.</p>}
      {methods.map(m => (
        <div key={m.id} className="rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm min-w-0">
            <p className="font-medium">{m.type === "wallet" ? `${PROVIDER[m.walletProvider ?? ""] ?? "Wallet"} · ${m.walletPhone ?? ""}` : `${m.bankName ?? "Bank"} · ${m.bankAccountOrPhone ?? ""}`} {m.isPreferred && <Badge className="ml-1 text-[10px] bg-emerald-100 text-emerald-900 border-emerald-300">Preferred</Badge>}</p>
            <p className="text-xs text-muted-foreground">Name: {m.type === "wallet" ? m.walletName : m.bankFullName}</p>
            {m.adminComment && <p className="text-xs text-amber-800">Note from Finance: {m.adminComment}</p>}
          </div>
          <div className="flex gap-1.5">
            {!m.isPreferred && <Button size="sm" variant="outline" className="h-7 text-xs" disabled={prefer.isPending} onClick={() => prefer.mutate({ id: m.id })}>Make preferred</Button>}
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setForm({ id: m.id, type: m.type, walletProvider: (m.walletProvider ?? "vodafone_cash") as Form["walletProvider"], walletPhone: m.walletPhone ?? "", walletName: m.walletName ?? "", bankName: m.bankName ?? "", bankAccountOrPhone: m.bankAccountOrPhone ?? "", bankFullName: m.bankFullName ?? "" })}>Edit</Button>
            <Button size="sm" variant="outline" className="h-7 text-xs text-red-600" disabled={remove.isPending} onClick={() => { if (confirm("Remove this payment method?")) remove.mutate({ id: m.id }); }}>Remove</Button>
          </div>
        </div>
      ))}
      {form && (
        <div className="rounded-lg border p-3 space-y-3 bg-muted/20">
          <div className="flex gap-2">
            {(["wallet", "bank"] as const).map(k => <Button key={k} size="sm" variant={form.type === k ? "default" : "outline"} className="h-7 text-xs" onClick={() => set({ type: k })}>{k === "wallet" ? "Mobile wallet" : "Bank account"}</Button>)}
          </div>
          {form.type === "wallet" ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div><label htmlFor="pm-provider" className={label}>Provider *</label>
                <select id="pm-provider" className="w-full h-9 rounded-md border bg-background px-2 text-sm" value={form.walletProvider} onChange={e => set({ walletProvider: e.target.value as Form["walletProvider"] })}>
                  <option value="vodafone_cash">Vodafone Cash</option><option value="orange_cash">Orange Cash</option>
                </select></div>
              <div><label htmlFor="pm-wphone" className={label}>Wallet number *</label><Input id="pm-wphone" inputMode="numeric" maxLength={20} value={form.walletPhone} onChange={e => set({ walletPhone: e.target.value })} /></div>
              <div><label htmlFor="pm-wname" className={label}>Name on the wallet *</label><Input id="pm-wname" maxLength={255} value={form.walletName} onChange={e => set({ walletName: e.target.value })} /></div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div><label htmlFor="pm-bank" className={label}>Bank name *</label><Input id="pm-bank" maxLength={255} value={form.bankName} onChange={e => set({ bankName: e.target.value })} /></div>
              <div><label htmlFor="pm-acct" className={label}>Account number *</label><Input id="pm-acct" maxLength={100} value={form.bankAccountOrPhone} onChange={e => set({ bankAccountOrPhone: e.target.value })} /></div>
              <div><label htmlFor="pm-holder" className={label}>Account holder's full name *</label><Input id="pm-holder" maxLength={255} value={form.bankFullName} onChange={e => set({ bankFullName: e.target.value })} /></div>
            </div>
          )}
          <p className="text-xs text-muted-foreground">Check the number twice — your salary is sent to exactly what is written here.</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={!ready || save.isPending} onClick={() => save.mutate(form.type === "wallet"
              ? { id: form.id, type: "wallet", walletProvider: form.walletProvider, walletPhone: form.walletPhone.trim(), walletName: form.walletName.trim() }
              : { id: form.id, type: "bank", bankName: form.bankName.trim(), bankAccountOrPhone: form.bankAccountOrPhone.trim(), bankFullName: form.bankFullName.trim() })}>{save.isPending ? "Saving…" : "Save"}</Button>
            <Button size="sm" variant="outline" onClick={() => setForm(null)}>Cancel</Button>
          </div>
        </div>
      )}
    </CardContent></Card>
  );
}
