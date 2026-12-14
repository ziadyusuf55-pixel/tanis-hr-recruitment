import { canDo, whoCan } from "@/lib/access";
import { useState } from "react";
import { QueryError } from "@/components/QueryError";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { toast } from "sonner";
import { CalendarDays, Plus, Check, X } from "lucide-react";
import { useLang } from "@/lib/i18n";

const BRAND = "#FF6A13";

type LeaveReq = { id: number; traineeCode: string; startDate: string; endDate: string; days: number; reason: string | null; leaveType: "casual" | "annual" | null; status: string; createdAt: number };
type Bal = { id: number; traineeCode: string; year?: number; casualTotal: number; annualTotal: number; casualUsed: number; annualUsed: number };
type Agent = { traineeCode: string; fullName: string | null; alias: string | null; agentStatus: string | null };

export default function LeaveManagement() {
  const utils = trpc.useUtils();
  const { data: requests = [], error: requestsError, refetch: refetchRequests } = trpc.leave.listRequests.useQuery({});
  const { data: balances = [] } = trpc.leave.listBalances.useQuery({});
  const { data: agents = [] } = trpc.workforce.list.useQuery({});
  const { data: allAgentsDisplay = [] } = trpc.workforce.listForDisplay.useQuery();
  const reqs = requests as LeaveReq[];
  const bals = balances as Bal[];
  const ags = agents as Agent[];
  type DisplayAgent = { traineeCode: string; crdts: string | null; fullName: string | null; alias: string | null; agentStatus: string | null };
  const agentForCode = (code: string) => (allAgentsDisplay as DisplayAgent[]).find(x => x.traineeCode === code) || (ags as Agent[]).find(x => x.traineeCode === code) || null;
  const agentName = (code: string, requesterName?: string | null) => {
    if (code.startsWith("STAFF-")) return requesterName || "Staff / Admin";
    const a = agentForCode(code);
    return a ? ((a as Record<string,unknown>).alias as string || (a as Record<string,unknown>).fullName as string || code) : code;
  };
  const statusBadge = (status: string | null | undefined) => {
    if (!status || status === "active") return null;
    const cfg: Record<string, { label: string; color: string; bg: string }> = {
      resigned: { label: "Resigned", color: "#f97316", bg: "#fff7ed" },
      terminated: { label: "Terminated", color: "#ef4444", bg: "#fef2f2" },
      blacklisted: { label: "Blacklisted", color: "#374151", bg: "#f3f4f6" },
      frozen: { label: "Frozen", color: "#0ea5e9", bg: "#f0f9ff" },
      inactive: { label: "Inactive", color: "#6b7280", bg: "#f9fafb" },
    };
    const c = cfg[status] ?? { label: status, color: "#6b7280", bg: "#f9fafb" };
    return <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium ml-1" style={{ color: c.color, background: c.bg }}>{c.label}</span>;
  };

  const [tab, setTab] = useState<"requests" | "balances" | "staff" | "policy" | "carry">("requests");
  // Batch 11 (LEAVE-01): hide former agents by default
  const [showFormer, setShowFormer] = useState(false);
  const FORMER_STATUSES = new Set(["resigned", "terminated", "blacklisted"]);
  const isFormer = (code: string) => { const a = agentForCode(code); return a?.agentStatus ? FORMER_STATUSES.has(a.agentStatus) : false; };
  const visibleReqs = showFormer ? reqs : reqs.filter(r => !isFormer(r.traineeCode));
  const visibleBals = showFormer ? bals : bals.filter(b => !isFormer(b.traineeCode));
  const pending = visibleReqs.filter(r => r.status === "pending");
  const decided = visibleReqs.filter(r => r.status !== "pending").slice(0, 30);

  // Per-request chosen type before approving
  const [types, setTypes] = useState<Record<number, "casual" | "annual" | "unpaid">>({});
  // Batch 10 (HR-10): HR can cancel an approved leave here (re-credits the days); it was server-only before.
  const cancelLeave = trpc.leave.cancel.useMutation({
    onSuccess: () => { toast.success("Leave cancelled — days returned to the balance"); utils.leave.listRequests.invalidate(); utils.leave.listBalances.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const decide = trpc.leave.decide.useMutation({
    onSuccess: (out) => { utils.leave.listRequests.invalidate(); utils.leave.listBalances.invalidate(); toast.success("Decision saved"); for (const w of out?.warnings ?? []) toast.warning(w, { duration: Infinity, closeButton: true }); },
    onError: (e) => toast.error(e.message),
  });

  // Mass add
  const [massOpen, setMassOpen] = useState(false);
  const [mass, setMass] = useState({ casual: "", annual: "" });
  const [editRow, setEditRow] = useState<number | null>(null);   // which balance id is being edited
  const [draft, setDraft] = useState<{ casualTotal: string; casualUsed: string; annualTotal: string; annualUsed: string }>({ casualTotal: "", casualUsed: "", annualTotal: "", annualUsed: "" });
  const setBalance = trpc.hr.setBalance.useMutation({
    onSuccess: (res) => {
      toast.success("تم تحديث الرصيد"); setEditRow(null); utils.leave.listBalances.invalidate();
      // Batch 56: anything unusual about the saved balance stays on screen until closed.
      for (const w of res?.warnings ?? []) toast.warning(w, { duration: Infinity, closeButton: true });
    },
    onError: (e) => toast.error(e.message),
  });
  const startEdit = (b: Bal) => {
    setEditRow(b.id);
    setDraft({ casualTotal: String(b.casualTotal), casualUsed: String(b.casualUsed), annualTotal: String(b.annualTotal), annualUsed: String(b.annualUsed) });
  };
  const saveEdit = (b: Bal & { year?: number }) => {
    setBalance.mutate({
      traineeCode: b.traineeCode,
      year: (b as { year?: number }).year ?? new Date().getFullYear(),
      casualTotal: Number(draft.casualTotal || 0), casualUsed: Number(draft.casualUsed || 0),
      annualTotal: Number(draft.annualTotal || 0), annualUsed: Number(draft.annualUsed || 0),
    });
  };

  const massAdd = trpc.leave.massAdd.useMutation({
    onSuccess: (r) => { toast.success(`Balances added — ${r.created} created, ${r.updated} updated`); setMassOpen(false); utils.leave.listBalances.invalidate(); },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <QueryError error={requestsError} onRetry={() => refetchRequests()} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2"><CalendarDays className="w-5 h-5" style={{ color: BRAND }} /> Leave Management</h1>
          <p className="text-xs text-muted-foreground">إجازة عارضة (casual) &amp; إجازة اعتيادية (annual) — agents request, HR classifies &amp; approves. Agents never see balances.</p>
        </div>
        <div className="flex gap-2 items-center">
          <button onClick={() => setTab("requests")} className={`text-sm px-3 py-1.5 rounded-lg border ${tab === "requests" ? "bg-foreground text-background" : "bg-background"}`}>Requests {pending.length > 0 && `(${pending.length})`}</button>
          <button onClick={() => setTab("balances")} className={`text-sm px-3 py-1.5 rounded-lg border ${tab === "balances" ? "bg-foreground text-background" : "bg-background"}`}>Balances</button>
          <button onClick={() => setTab("staff")} className={`text-sm px-3 py-1.5 rounded-lg border ${tab === "staff" ? "bg-foreground text-background" : "bg-background"}`}>Staff Leave</button>
          <button onClick={() => setTab("policy")} className={`text-sm px-3 py-1.5 rounded-lg border ${tab === "policy" ? "bg-foreground text-background" : "bg-background"}`}>Policy</button>
          <button onClick={() => setTab("carry")} className={`text-sm px-3 py-1.5 rounded-lg border ${tab === "carry" ? "bg-foreground text-background" : "bg-background"}`}>Carry-over</button>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground ml-2 cursor-pointer select-none">
            <input type="checkbox" checked={showFormer} onChange={e => setShowFormer(e.target.checked)} className="rounded" />
            Show former agents
          </label>
        </div>
      </div>

      {tab === "requests" && (
        <div className="space-y-4">
          <Card><CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground">
                <th className="px-3 py-2 font-medium">Agent</th><th className="px-3 py-2 font-medium">Dates</th>
                <th className="px-3 py-2 font-medium">Days</th><th className="px-3 py-2 font-medium">Reason</th>
                <th className="px-3 py-2 font-medium">Type (HR sets)</th><th className="px-3 py-2 font-medium text-right">Decision</th>
              </tr></thead>
              <tbody>
                {pending.map(r => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="px-3 py-2 font-medium">{agentName(r.traineeCode, (r as Record<string,unknown>).requesterName as string | null)}{statusBadge(agentForCode(r.traineeCode)?.agentStatus as string | null)} <span className="text-xs text-muted-foreground">({r.traineeCode})</span></td>
                    <td className="px-3 py-2">{r.startDate} → {r.endDate}</td>
                    <td className="px-3 py-2">{r.days}</td>
                    <td className="px-3 py-2 text-muted-foreground max-w-[220px] truncate">{r.reason || "—"}</td>
                    <td className="px-3 py-2">
                      <select className="border rounded px-1.5 py-1 text-xs bg-background" value={types[r.id] ?? ""} onChange={e => setTypes({ ...types, [r.id]: e.target.value as "casual" | "annual" | "unpaid" })}>
                        <option value="">Pick…</option>
                        <option value="casual">عارضة (Casual)</option>
                        <option value="annual">اعتيادية (Annual)</option>
                        <option value="unpaid">بدون أجر (Unpaid — no balance used)</option>
                      </select>
                    </td>
                    <td className="px-3 py-2 text-right space-x-1.5 whitespace-nowrap">
                      <Button title={whoCan("leave.decide")} size="sm" className="text-white h-7" style={{ background: "#059669" }}
                        onClick={() => { const t = types[r.id]; if (!t) return toast.error("Pick the leave type first"); decide.mutate({ id: r.id, status: "approved", leaveType: t }); }}
                        disabled={!canDo("leave.decide") || decide.isPending}><Check className="w-3.5 h-3.5" /></Button>
                      <Button title={whoCan("leave.decide")} size="sm" variant="outline" className="h-7 text-red-600 border-red-200"
                        onClick={() => decide.mutate({ id: r.id, status: "rejected" })} disabled={!canDo("leave.decide") || decide.isPending}><X className="w-3.5 h-3.5" /></Button>
                    </td>
                  </tr>
                ))}
                {pending.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">No pending requests. 🎉</td></tr>}
              </tbody>
            </table>
          </CardContent></Card>

          {decided.length > 0 && (
            <Card><CardContent className="p-4">
              <p className="text-sm font-semibold mb-2">Recent decisions</p>
              <div className="space-y-1">
                {decided.map(r => (
                  <p key={r.id} className="text-xs flex items-center gap-2">
                    <Badge variant={r.status === "approved" ? "outline" : "destructive"} className="capitalize text-[10px]">{r.status}</Badge>
                    <span className="font-medium">{agentName(r.traineeCode, (r as Record<string,unknown>).requesterName as string | null)}</span> {r.startDate} → {r.endDate} ({r.days}d)
                    {r.leaveType && <span className="text-muted-foreground">· {r.leaveType === "casual" ? "عارضة" : r.leaveType === "annual" ? "اعتيادية" : "بدون أجر"}</span>}
                    {r.status === "approved" && (
                      <button title={whoCan("leave.cancel")} type="button" className="ml-auto text-[11px] text-red-600 hover:underline disabled:opacity-50" disabled={!canDo("leave.cancel") || cancelLeave.isPending}
                        onClick={() => { if (window.confirm(`Cancel this approved leave (${r.startDate} → ${r.endDate})? Casual/annual days go back to the balance.`)) cancelLeave.mutate({ id: r.id }); }}>
                        Cancel leave
                      </button>
                    )}
                  </p>
                ))}
              </div>
            </CardContent></Card>
          )}
        </div>
      )}

      {tab === "balances" && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button onClick={() => setMassOpen(true)} style={{ background: BRAND }} className="text-white"><Plus className="w-4 h-4 mr-1" /> Mass add balances</Button>
          </div>
          <Card><CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted-foreground">
                <th className="px-3 py-2 font-medium">Agent</th>
                <th className="px-3 py-2 font-medium">عارضة — الرصيد (Casual — Total)</th><th className="px-3 py-2 font-medium">المستخدم (Used)</th>
                <th className="px-3 py-2 font-medium">اعتيادية — الرصيد (Annual — Total)</th><th className="px-3 py-2 font-medium">المستخدم (Used)</th>
                <th className="px-3 py-2 font-medium">المتبقي (Remaining)</th>
                <th className="px-3 py-2 font-medium text-right">تعديل</th>
              </tr></thead>
              <tbody>
                {visibleBals.map(b => {
                  const editing = editRow === b.id;
                  const nInput = (k: keyof typeof draft) => (
                    <Input type="number" min={0} value={draft[k]} onChange={e => setDraft({ ...draft, [k]: e.target.value })} className="h-8 w-16 text-sm" />
                  );
                  const casRemain = editing ? Math.max(0, Number(draft.casualTotal || 0) - Number(draft.casualUsed || 0)) : Math.max(0, b.casualTotal - b.casualUsed);
                  const annRemain = editing ? Math.max(0, Number(draft.annualTotal || 0) - Number(draft.annualUsed || 0)) : Math.max(0, b.annualTotal - b.annualUsed);
                  const totalRemain = casRemain + annRemain;
                  return (
                    <tr key={b.id} className="border-b last:border-0 hover:bg-muted/30">
                      <td className="px-3 py-2 font-medium">{agentName(b.traineeCode)}{statusBadge(agentForCode(b.traineeCode)?.agentStatus as string | null)} <span className="text-xs text-muted-foreground">({b.traineeCode})</span></td>
                      <td className="px-3 py-2">{editing ? nInput("casualTotal") : b.casualTotal}</td>
                      <td className="px-3 py-2">{editing ? nInput("casualUsed") : b.casualUsed}</td>
                      <td className="px-3 py-2">{editing ? nInput("annualTotal") : b.annualTotal}</td>
                      <td className="px-3 py-2">{editing ? nInput("annualUsed") : b.annualUsed}</td>
                      <td className="px-3 py-2 font-semibold text-emerald-700">{totalRemain}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {editing ? (
                          <span className="space-x-1.5">
                            <Button size="sm" className="h-7 text-white" style={{ background: "#059669" }} disabled={setBalance.isPending} onClick={() => saveEdit(b)}><Check className="w-3.5 h-3.5" /></Button>
                            <Button size="sm" variant="outline" className="h-7" onClick={() => setEditRow(null)}><X className="w-3.5 h-3.5" /></Button>
                          </span>
                        ) : (
                          <Button size="sm" variant="outline" className="h-7" onClick={() => startEdit(b)}>تعديل</Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {bals.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">No balances yet — use "Mass add balances" to set the year's allowance for all agents.</td></tr>}
              </tbody>
            </table>
          </CardContent></Card>
        </div>
      )}

      {tab === "staff" && <StaffLeaveSection />}
      {tab === "policy" && <LeavePolicySection />}
      {tab === "carry" && <CarryOverSection />}

      <Dialog open={massOpen} onOpenChange={setMassOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Mass add leave balances ({new Date().getFullYear()})</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Adds days on top of every active agent's current totals (former agents excluded).</p>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="text-xs font-medium block mb-1">عارضة (Casual) days</label><Input type="number" min={0} value={mass.casual} onChange={e => setMass({ ...mass, casual: e.target.value })} /></div>
            <div><label className="text-xs font-medium block mb-1">اعتيادية (Annual) days</label><Input type="number" min={0} value={mass.annual} onChange={e => setMass({ ...mass, annual: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMassOpen(false)}>Cancel</Button>
            <Button title={whoCan("leave.massAdd")} onClick={() => { const c = Number(mass.casual || 0), a = Number(mass.annual || 0); if (c <= 0 && a <= 0) return toast.error("Enter at least one number"); massAdd.mutate({ casual: c, annual: a }); }} disabled={!canDo("leave.massAdd") || massAdd.isPending} style={{ background: BRAND }} className="text-white">{massAdd.isPending ? "Adding…" : "Add to all agents"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Batch 57 (re-audit N05, second half): leave still recorded under the old "STAFF-" code. HR checks each line and
 * moves the used days onto the employee record — one person, one year, with the numbers in front of them.
 */
type OldStaffRow = {
  staffCode: string; year: number; name: string | null; link: "one" | "none" | "many"; employeeCode: string | null; linkedCodes: string[];
  old: { casualTotal: number; casualUsed: number; annualTotal: number; annualUsed: number } | null;
  target: { casualTotal: number; casualUsed: number; annualTotal: number; annualUsed: number } | null;
  requests: number; pendingRequests: number;
};
function OldStaffBalances() {
  const { t } = useLang();
  const utils = trpc.useUtils();
  const { data: rows = [], isError } = trpc.leave.staffBalances.useQuery(undefined, { retry: false });
  const [days, setDays] = useState<Record<string, { casual: string; annual: string }>>({});
  const merge = trpc.leave.mergeStaffBalance.useMutation({
    onSuccess: (res) => {
      toast.success(`Moved to ${res.employeeCode}`);
      for (const w of res.warnings) toast.warning(w, { duration: Infinity, closeButton: true });
      utils.leave.staffBalances.invalidate(); utils.leave.listBalances.invalidate(); utils.leave.listRequests.invalidate();
    },
    onError: (e: { message?: string }) => toast.error(e.message ?? "Error", { duration: Infinity, closeButton: true }),
  });
  if (isError) return null;
  const list = rows as OldStaffRow[];
  return (
    <div className="rounded-xl border p-4 space-y-3" data-testid="old-staff-balances">
      <div>
        <p className="text-sm font-semibold">{t("Old staff balances")}</p>
        <p className="text-xs text-muted-foreground">{t("Leave that staff took before their requests were moved onto their employee record. Check each line, then move the used days across.")}</p>
      </div>
      {list.length === 0 && <p className="text-xs text-muted-foreground">{t("Nothing to move.")}</p>}
      {list.map(r => {
        const key = `${r.staffCode}|${r.year}`;
        const typed = days[key] ?? { casual: String(r.old?.casualUsed ?? 0), annual: String(r.old?.annualUsed ?? 0) };
        const needsTarget = Number(typed.casual) + Number(typed.annual) > 0 && !r.target;
        return (
          <div key={key} className="rounded-lg border p-3 space-y-2 text-xs">
            <p className="text-sm font-medium">{r.name ?? r.staffCode} · {r.year}{r.employeeCode ? <span className="font-normal text-muted-foreground"> → {r.employeeCode}</span> : null}</p>
            <div className="grid sm:grid-cols-2 gap-2">
              <p><span className="text-muted-foreground">{t("Old balance")}:</span> {r.old ? `${r.old.casualUsed}/${r.old.casualTotal} ${t("Casual used")} · ${r.old.annualUsed}/${r.old.annualTotal} ${t("Annual used")}` : "—"}</p>
              <p><span className="text-muted-foreground">{t("Employee record")}:</span> {r.target ? `${r.target.casualUsed}/${r.target.casualTotal} ${t("Casual used")} · ${r.target.annualUsed}/${r.target.annualTotal} ${t("Annual used")}` : "—"}</p>
            </div>
            {r.requests > 0 && <p className="text-muted-foreground">{r.requests} {t("requests filed under the old code")}{r.pendingRequests ? ` (${r.pendingRequests} pending)` : ""}</p>}
            {r.link === "none" && <p role="alert" className="text-amber-800">{t("No employee record is linked to this login — nothing to move it to.")}</p>}
            {r.link === "many" && <p role="alert" className="text-amber-800">{t("This login is linked to more than one employee record. Fix the link first.")} ({r.linkedCodes.join(", ")})</p>}
            {r.link === "one" && needsTarget && <p role="alert" className="text-amber-800">{t("The employee has no balance for this year yet. Seed it first on the Balances tab.")}</p>}
            {r.link === "one" && (
              <div className="flex items-end gap-2 flex-wrap">
                <label className="space-y-1"><span className="block text-muted-foreground">{t("Casual used")}</span>
                  <Input type="number" min={0} max={r.old?.casualUsed ?? 0} className="h-8 w-24" value={typed.casual} onChange={e => setDays(d => ({ ...d, [key]: { ...typed, casual: e.target.value } }))} /></label>
                <label className="space-y-1"><span className="block text-muted-foreground">{t("Annual used")}</span>
                  <Input type="number" min={0} max={r.old?.annualUsed ?? 0} className="h-8 w-24" value={typed.annual} onChange={e => setDays(d => ({ ...d, [key]: { ...typed, annual: e.target.value } }))} /></label>
                <Button title={whoCan("leave.mergeStaffBalance")} size="sm" disabled={!canDo("leave.mergeStaffBalance") || merge.isPending || needsTarget} onClick={() => {
                  const casual = Math.max(0, Math.floor(Number(typed.casual) || 0)), annual = Math.max(0, Math.floor(Number(typed.annual) || 0));
                  if (!window.confirm(`Add ${casual} casual and ${annual} annual used day(s) to ${r.employeeCode} for ${r.year}, clear the old balance, and move ${r.requests} request(s)?`)) return;
                  merge.mutate({ staffCode: r.staffCode, year: r.year, addCasualUsed: casual, addAnnualUsed: annual });
                }}>{t("Move to employee record")}</Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function StaffLeaveSection() {
  const utils = trpc.useUtils();
  const { data: allReqs = [] } = trpc.leave.listRequests.useQuery({});
  const staffReqs = (allReqs as Array<Record<string,unknown>>).filter(r => String(r.traineeCode ?? "").startsWith("STAFF-"));
  const pending = staffReqs.filter(r => r.status === "pending");
  const decided = staffReqs.filter(r => r.status !== "pending");
  const [types, setTypes] = useState<Record<number, "casual" | "annual">>({});
  const decide = trpc.leave.decide.useMutation({
    onSuccess: (out) => { utils.leave.listRequests.invalidate(); toast.success("Decision saved"); for (const w of out?.warnings ?? []) toast.warning(w, { duration: Infinity, closeButton: true }); },
    onError: (e: { message?: string }) => toast.error(e.message ?? "Error"),
  });
  const fmtDate = (d: unknown) => d ? new Date(String(d)).toLocaleDateString("en-EG") : "—";
  return (
    <div className="space-y-4">
      <OldStaffBalances />
      <p className="text-sm text-muted-foreground">{staffReqs.length} staff leave request(s) — {pending.length} pending</p>
      {pending.length === 0 && <p className="text-center py-8 text-sm text-muted-foreground">No pending staff leave requests</p>}
      {pending.map(r => (
        <div key={String(r.id)} className="rounded-xl border p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold text-sm">{(r as Record<string,unknown>).requesterName ? String((r as Record<string,unknown>).requesterName) : "Staff / Admin"}</p>
              <p className="text-xs text-muted-foreground">{fmtDate(r.startDate)} → {fmtDate(r.endDate)} · {String(r.days ?? 1)} day(s)</p>
              {r.reason ? <p className="text-xs text-muted-foreground mt-0.5">"{String(r.reason)}"</p> : null}
            </div>
            <Badge variant="outline" className="text-amber-600 bg-amber-50 border-amber-200">Pending</Badge>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select value={types[Number(r.id)] ?? ""} onChange={e => setTypes(t => ({ ...t, [Number(r.id)]: e.target.value as "casual" | "annual" }))}
              className="text-xs border rounded px-2 py-1.5 bg-background">
              <option value="">Select type</option>
              <option value="casual">Casual</option>
              <option value="annual">Annual</option>
            </select>
            <button title={whoCan("leave.decide")} disabled={!canDo("leave.decide")} onClick={() => { if (!types[Number(r.id)]) return toast.error("Select leave type first"); decide.mutate({ id: Number(r.id), status: "approved", leaveType: types[Number(r.id)] }); }}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-100 text-emerald-700 hover:bg-emerald-200">
              <Check className="w-3 h-3" /> Approve
            </button>
            <button title={whoCan("leave.decide")} disabled={!canDo("leave.decide")} onClick={() => decide.mutate({ id: Number(r.id), status: "rejected" })}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-red-100 text-red-700 hover:bg-red-200">
              <X className="w-3 h-3" /> Reject
            </button>
          </div>
        </div>
      ))}
      {decided.length > 0 && (
        <div>
          <p className="text-xs font-medium text-muted-foreground mb-2">Decided ({decided.length})</p>
          {decided.slice(0, 10).map(r => (
            <div key={String(r.id)} className="flex items-center justify-between py-2 border-b last:border-0 text-sm">
              <span className="text-muted-foreground">{fmtDate(r.startDate)} ({String(r.days ?? 1)}d)</span>
              <Badge variant="outline" className={String(r.status) === "approved" ? "text-emerald-600 bg-emerald-50 border-emerald-200" : "text-red-600 bg-red-50 border-red-200"}>{String(r.status)}</Badge>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LeavePolicySection() {
  const utils = trpc.useUtils();
  const { data: clients = [] } = trpc.clients.list.useQuery();
  const [selectedClient, setSelectedClient] = useState<number | null>(null);
  const { data: policy, isLoading: policyLoading } = trpc.leave.getPolicy.useQuery(
    { clientId: selectedClient ?? undefined },
    { enabled: true }
  );
  const [form, setForm] = useState({
    annualDays: 21, casualDays: 6, probationMonths: 0,
    prorateEnabled: true, carryOverEnabled: false, carryOverMaxDays: 0,
  });
  const [formLoaded, setFormLoaded] = useState(false);

  // Sync form with loaded policy
  if (policy && !formLoaded) {
    setForm({
      annualDays: policy.annualDays, casualDays: policy.casualDays,
      probationMonths: policy.probationMonths, prorateEnabled: policy.prorateEnabled,
      carryOverEnabled: policy.carryOverEnabled, carryOverMaxDays: policy.carryOverMaxDays,
    });
    setFormLoaded(true);
  }

  const savePolicy = trpc.leave.setPolicy.useMutation({
    onSuccess: () => { toast.success("Leave policy saved"); utils.leave.getPolicy.invalidate(); },
    onError: (e: { message?: string }) => toast.error(e.message ?? "Error"),
  });
  const seedBals = trpc.leave.seedBalances.useMutation({
    onSuccess: (r: { created: number; updated: number; skipped: number; blocked?: Array<{ traineeCode: string; why: string }> }) => {
      toast.success(`Balances seeded — ${r.created} created, ${r.updated} updated, ${r.skipped} skipped`); utils.leave.listBalances.invalidate();
      // Batch 63 (audit F01): balances that were left alone because the change would break carried days, said out loud.
      const blocked = r.blocked ?? [];
      if (blocked.length) toast.warning(`${blocked.length} balance(s) were NOT changed: ${blocked.slice(0, 8).map(b => `${b.traineeCode} — ${b.why}`).join(" | ")}${blocked.length > 8 ? " …" : ""}`, { duration: Infinity, closeButton: true });
    },
    onError: (e: { message?: string }) => toast.error(e.message ?? "Error"),
  });
  const [seedYear, setSeedYear] = useState(String(new Date().getFullYear()));
  const [overwrite, setOverwrite] = useState(false);

  return (
    <div className="space-y-4">
      <Card><CardContent className="p-4 space-y-4">
        <div className="flex items-center justify-between">
          <p className="font-semibold text-sm">Leave Policy Configuration</p>
          <select className="border rounded px-2 py-1.5 text-xs bg-background" value={selectedClient ?? ""} onChange={e => { setSelectedClient(e.target.value ? Number(e.target.value) : null); setFormLoaded(false); }}>
            <option value="">Global Default</option>
            {(clients as Array<{ id: number; name: string }>).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        {policyLoading ? <p className="text-xs text-muted-foreground">Loading…</p> : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div><label className="text-xs font-medium block mb-1">اعتيادية (Annual days)</label>
              <Input type="number" min={0} max={365} value={form.annualDays} onChange={e => setForm({ ...form, annualDays: Number(e.target.value) })} /></div>
            <div><label className="text-xs font-medium block mb-1">عارضة (Casual days)</label>
              <Input type="number" min={0} max={365} value={form.casualDays} onChange={e => setForm({ ...form, casualDays: Number(e.target.value) })} /></div>
            <div><label className="text-xs font-medium block mb-1">Probation (months)</label>
              <Input type="number" min={0} max={24} value={form.probationMonths} onChange={e => setForm({ ...form, probationMonths: Number(e.target.value) })} /></div>
            <label className="flex items-center gap-2 text-xs cursor-pointer col-span-1">
              <input type="checkbox" checked={form.prorateEnabled} onChange={e => setForm({ ...form, prorateEnabled: e.target.checked })} className="rounded" />
              Prorate for mid-year hires
            </label>
            <label className="flex items-center gap-2 text-xs cursor-pointer col-span-1">
              <input type="checkbox" checked={form.carryOverEnabled} onChange={e => setForm({ ...form, carryOverEnabled: e.target.checked })} className="rounded" />
              Allow carry-over
            </label>
            {form.carryOverEnabled && (
              <div><label className="text-xs font-medium block mb-1">Max carry-over days (0=unlimited)</label>
                <Input type="number" min={0} max={365} value={form.carryOverMaxDays} onChange={e => setForm({ ...form, carryOverMaxDays: Number(e.target.value) })} /></div>
            )}
          </div>
        )}
        <div className="flex justify-end">
          <Button title={whoCan("leave.setPolicy")} onClick={() => savePolicy.mutate({ clientId: selectedClient, ...form })} disabled={!canDo("leave.setPolicy") || savePolicy.isPending}
            style={{ background: "#FF6A13" }} className="text-white">{savePolicy.isPending ? "Saving…" : "Save Policy"}</Button>
        </div>
      </CardContent></Card>

      <Card><CardContent className="p-4 space-y-3">
        <p className="font-semibold text-sm">Seed Year Balances</p>
        <p className="text-xs text-muted-foreground">Auto-creates leave balances for {selectedClient ? "this client's" : "all"} active agents using the policy above, with proration for mid-year joiners.</p>
        <div className="flex items-center gap-3 flex-wrap">
          <div><label className="text-xs font-medium block mb-1">Year</label>
            <Input type="number" min={2020} max={2099} value={seedYear} onChange={e => setSeedYear(e.target.value)} className="w-24" /></div>
          <label className="flex items-center gap-2 text-xs cursor-pointer mt-4">
            <input type="checkbox" checked={overwrite} onChange={e => setOverwrite(e.target.checked)} className="rounded" />
            Overwrite existing balances
          </label>
          <Button title={whoCan("leave.seedBalances")} className="mt-4" variant="outline" disabled={!canDo("leave.seedBalances") || seedBals.isPending}
            onClick={() => seedBals.mutate({ clientId: selectedClient ?? undefined, year: Number(seedYear), overwriteExisting: overwrite })}>
            {seedBals.isPending ? "Seeding…" : "Seed Balances"}
          </Button>
        </div>
      </CardContent></Card>
    </div>
  );
}

/** Batch 47 (owner decision 25 Nov 2026): leave carries into the next year with HR approval only. HR sees each
 *  person's unused annual days and types how many to carry — never more than the leave policy allows. */
function CarryOverSection() {
  const utils = trpc.useUtils();
  const thisYear = new Date().getFullYear();
  // Batch 49: only a finished year can be carried, so the list starts at last year.
  const [fromYear, setFromYear] = useState(thisYear - 1);
  const { data, isLoading, isError, error, refetch } = trpc.leave.carryOverList.useQuery({ fromYear });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const approve = trpc.leave.approveCarryOver.useMutation({
    onSuccess: (res, vars) => {
      utils.leave.carryOverList.invalidate(); utils.leave.listBalances.invalidate();
      setDraft(d => { const next = { ...d }; delete next[vars.traineeCode]; return next; });
      toast.success(vars.days === 0 ? "Carry-over removed" : res.nextYearReady
        ? `Approved — ${vars.days} day${vars.days === 1 ? "" : "s"} added to their ${vars.fromYear + 1} annual leave`
        : `Approved — ${vars.days} day${vars.days === 1 ? "" : "s"} will be added when the ${vars.fromYear + 1} balances are set up`);
    },
    onError: (e) => toast.error(e.message),
  });
  const rows = (data?.rows ?? []).filter(r => { const q = search.trim().toLowerCase(); return !q || String(r.fullName ?? "").toLowerCase().includes(q) || r.traineeCode.toLowerCase().includes(q); });
  const waiting = (data?.rows ?? []).filter(r => r.approved == null && r.limit > 0).length;
  return (
    <div className="space-y-3">
      <Card><CardContent className="p-4 space-y-1">
        <p className="text-sm font-semibold">Carry unused annual leave into the next year</p>
        <p className="text-xs text-muted-foreground">Nothing carries by itself. For each person, type how many of their unused annual days to carry and press Approve. The most you can carry is their unused days, capped by the leave policy. Casual leave never carries. Approving again replaces the number; 0 removes it. A year can be carried only after it has ended — {thisYear} opens on 1 January {thisYear + 1}.</p>
      </CardContent></Card>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm">From year{" "}
          <select aria-label="From year" className="h-9 rounded-md border border-input bg-background px-2 text-sm ml-1" value={fromYear} onChange={(e) => { setFromYear(Number(e.target.value)); setDraft({}); }}>
            {[thisYear - 1, thisYear - 2].map(y => <option key={y} value={y}>{y} → {y + 1}</option>)}
          </select></label>
        <Input aria-label="Search people" className="max-w-xs" placeholder="Search by name or ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        {data && <span className="text-sm text-muted-foreground">{waiting} waiting for a decision</span>}
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {isError && <div role="alert" className="space-y-2"><p className="text-sm text-red-600">{error?.message || "The carry-over list could not be loaded."}</p><Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button></div>}
      {data && rows.length === 0 && <p className="text-sm text-muted-foreground">{data.rows.length === 0 ? `Nobody has unused annual leave recorded for ${fromYear}.` : "Nobody matches."}</p>}
      {data && rows.length > 0 && (
        <Card><CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted-foreground border-b">
              <th className="px-4 py-2 font-medium">Employee</th><th className="px-3 py-2 font-medium">Unused in {fromYear}</th>
              <th className="px-3 py-2 font-medium">Most you can carry</th><th className="px-3 py-2 font-medium">Approved</th><th className="px-3 py-2 font-medium">Days to carry</th>
            </tr></thead>
            <tbody>
              {rows.map(r => {
                const value = draft[r.traineeCode] ?? (r.approved != null ? String(r.approved) : "");
                const days = value.trim() === "" ? NaN : Number(value);
                const valid = Number.isInteger(days) && days >= 0 && days <= r.limit && days !== (r.approved ?? -1) && !(days === 0 && r.approved == null);
                return (
                  <tr key={r.traineeCode} className="border-b last:border-0">
                    <td className="px-4 py-2"><span className="font-medium">{r.fullName || r.traineeCode}</span> <span className="text-xs text-muted-foreground">{r.traineeCode}</span></td>
                    <td className="px-3 py-2 tabular-nums">{r.unused}</td>
                    <td className="px-3 py-2 tabular-nums">{r.policyAllows ? r.limit : <span className="text-xs text-amber-700">Policy has carry-over off</span>}</td>
                    <td className="px-3 py-2">{r.approved != null ? <Badge variant="secondary">{r.approved} day{r.approved === 1 ? "" : "s"}</Badge> : <span className="text-xs text-muted-foreground">Not yet</span>}</td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <Input aria-label={`Days to carry for ${r.fullName || r.traineeCode}`} type="number" min={0} max={r.limit} step={1} className="w-20 h-8" disabled={!r.policyAllows && r.approved == null}
                          value={value} onChange={(e) => setDraft(d => ({ ...d, [r.traineeCode]: e.target.value }))} />
                        <Button title={whoCan("leave.approveCarryOver")} size="sm" disabled={!canDo("leave.approveCarryOver") || !valid || approve.isPending} onClick={() => approve.mutate({ traineeCode: r.traineeCode, fromYear, days })}>
                          {r.approved != null ? "Change" : "Approve"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent></Card>
      )}
    </div>
  );
}
