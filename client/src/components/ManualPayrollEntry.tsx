import { canDo, whoCan } from "@/lib/access";
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { QueryError } from "@/components/QueryError";
import { calcNet, finalPay } from "@shared/pay";
import { payrollWorkingMonth } from "@/lib/cycle";
import { toast } from "sonner";

const moneyPattern = /^\d+(\.\d{1,2})?$/;

/** Module-level identity keeps unsaved drafts intact when Payroll rerenders. */
export function ManualPayrollEntry() {
  const utils = trpc.useUtils();
  const [agentCode, setAgentCode] = useState("");
  const [month, setMonth] = useState(() => payrollWorkingMonth());
  const [baseSalary, setBaseSalary] = useState("");
  const [coachingBonus, setCoachingBonus] = useState("0");
  const [commissionEgp, setCommissionEgp] = useState("0");
  const [totalDeductions, setTotalDeductions] = useState("0");
  const [notes, setNotes] = useState("");
  const { data: agents = [], isLoading, error, refetch } = trpc.auth.listManualPayrollAgents.useQuery();
  // Batch 52 (owner request 28 Nov 2026): everyone this form is for, for the chosen month — who is done, who is waiting.
  const [show, setShow] = useState<"waiting" | "entered" | "all">("waiting");
  const overview = trpc.auth.manualPayrollMonth.useQuery({ month }, { enabled: /^\d{4}-(0[1-9]|1[0-2])$/.test(month) });
  const netPay = calcNet({ baseSalary, coachingBonus, totalDeductions });
  const totalPay = finalPay({ netPay, commissionEgp });
  const eligible = agents.some(agent => agent.traineeCode === agentCode);
  const validMoney = [baseSalary, coachingBonus, commissionEgp, totalDeductions]
    .every(value => moneyPattern.test(value) && Number.isFinite(Number(value)));
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const valid = eligible && validMoney && validMonth && netPay >= 0 && notes.length <= 1000 && !error && !isLoading;

  const submit = trpc.auth.createManualPayrollRecord.useMutation({
    onSuccess: () => {
      toast.success("Payroll record saved");
      setAgentCode(""); setBaseSalary(""); setCoachingBonus("0");
      setCommissionEgp("0"); setTotalDeductions("0"); setNotes("");
      void utils.payrollV2.invalidate();
      void utils.auth.manualPayrollMonth.invalidate();
    },
    onError: error => {
      // Batch 63 (audit F03): an older salary row with this dialer number and no owner. The person must say whose it is.
      if (error.message.startsWith("UNOWNED_SALARY_ROW:")) { setUnowned(error.message.slice("UNOWNED_SALARY_ROW:".length).trim()); return; }
      toast.error(error.message);
    },
  });
  const [unowned, setUnowned] = useState<string | null>(null);
  const payload = () => ({
    agentCode, month, baseSalary: Number(baseSalary).toFixed(2),
    commissionEgp: Number(commissionEgp).toFixed(2), coachingBonus: Number(coachingBonus).toFixed(2),
    totalDeductions: Number(totalDeductions).toFixed(2), netPay: netPay.toFixed(2),
    notes: notes.trim() || undefined,
  });
  const busy = submit.isPending;
  // Batch 55 (owner request 1 Dec 2026): teams paid by hand instead of the uploaded file (first: MEM).
  const teamSwitches = trpc.auth.manualPayrollTeams.useQuery();
  const setTeam = trpc.auth.setManualPayrollTeam.useMutation({
    onSuccess: (res, vars) => {
      void utils.auth.manualPayrollTeams.invalidate(); void utils.auth.listManualPayrollAgents.invalidate(); void utils.auth.manualPayrollMonth.invalidate();
      const name = teamSwitches.data?.find(t => t.id === vars.teamId)?.name ?? "The team";
      toast.success(res.manual ? `${name} is now paid by Manual Entry` : `${name} is back on the uploaded file`);
      for (const w of res.warnings) toast.warning(w, { duration: Infinity, closeButton: true });
    },
    onError: (e) => toast.error(e.message),
  });
  const inputClass = "w-full border border-input bg-background text-foreground rounded-md px-3 py-2 text-sm mt-1";

  return (
    <div className="space-y-4">
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Manual Payroll Entry</CardTitle>
        <p className="text-xs text-muted-foreground">For every agent who is not paid from the Apello payroll file. One record per agent per month.</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <QueryError error={error} onRetry={() => refetch()} />
        {!isLoading && !error && agents.length === 0 && <p className="text-sm text-muted-foreground">No eligible agents. Apello agents are paid from the uploaded payroll file, not from here.</p>}
        <fieldset disabled={busy} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="manual-payroll-agent" className="text-xs font-medium text-muted-foreground">Agent</label>
              <select id="manual-payroll-agent" className={inputClass} value={agentCode} disabled={busy || isLoading || !!error} onChange={event => setAgentCode(event.target.value)}>
                <option value="">{isLoading ? "Loading eligible agents..." : "Select an eligible agent"}</option>
                {agents.map(agent => <option key={agent.traineeCode} value={agent.traineeCode}>{agent.fullName || agent.traineeCode} ({agent.traineeCode}) — {agent.campaignName}</option>)}
                {agentCode && !eligible && <option value={agentCode} disabled>{agentCode} — no longer eligible</option>}
              </select>
            </div>
            <div>
              <label htmlFor="manual-payroll-month" className="text-xs font-medium text-muted-foreground">Month</label>
              <input id="manual-payroll-month" type="month" className={inputClass} value={month} onChange={event => setMonth(event.target.value)} />
            </div>
            {[
              { id: "base", label: "Base Salary (EGP)", value: baseSalary, set: setBaseSalary },
              { id: "bonus", label: "Coaching Bonus (EGP)", value: coachingBonus, set: setCoachingBonus },
              { id: "commission", label: "Commission (EGP)", value: commissionEgp, set: setCommissionEgp },
              { id: "deductions", label: "Total Deductions (EGP)", value: totalDeductions, set: setTotalDeductions },
            ].map(field => <div key={field.id}>
              <label htmlFor={`manual-payroll-${field.id}`} className="text-xs font-medium text-muted-foreground">{field.label}</label>
              <input id={`manual-payroll-${field.id}`} type="number" step="0.01" min="0" className={inputClass} value={field.value} onChange={event => field.set(event.target.value)} placeholder="0.00" />
            </div>)}
          </div>
          <div className="p-3 rounded-lg bg-muted/50 space-y-2">
            <div className="flex items-center justify-between text-sm"><span>Net Pay (excluding commission)</span><strong>EGP {netPay.toFixed(2)}</strong></div>
            <div className="flex items-center justify-between text-sm"><span>Total Pay (including commission once)</span><strong>EGP {totalPay.toFixed(2)}</strong></div>
          </div>
          {validMoney && netPay < 0 && <p className="text-sm text-destructive">Deductions cannot exceed base salary plus coaching bonus for this entry.</p>}
          <div>
            <label htmlFor="manual-payroll-notes" className="text-xs font-medium text-muted-foreground">Notes</label>
            <textarea id="manual-payroll-notes" className={inputClass} rows={2} maxLength={1000} value={notes} onChange={event => setNotes(event.target.value)} placeholder="Optional notes..." />
          </div>
          <Button title={whoCan("auth.createManualPayrollRecord")} className="w-full" disabled={!canDo("auth.createManualPayrollRecord") || !valid || busy} onClick={() => {
            if (!valid || busy) return;
            setUnowned(null);
            submit.mutate(payload());
          }}>{busy ? "Saving..." : "Save Payroll Record"}</Button>
          {unowned && (
            <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-2" data-testid="unowned-salary-row">
              <p className="font-semibold">Nothing was saved.</p>
              <p>{unowned}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setUnowned(null)}>Stop — I will check the uploaded row first</Button>
                <Button title={whoCan("auth.createManualPayrollRecord")} size="sm" disabled={!canDo("auth.createManualPayrollRecord") || busy || !valid} onClick={() => { submit.mutate({ ...payload(), unownedRowIsSomeoneElse: true }); setUnowned(null); }}>That row is someone else's — save a new record</Button>
              </div>
            </div>
          )}
        </fieldset>
      </CardContent>
    </Card>
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Teams paid by Manual Entry</CardTitle>
        <p className="text-xs text-muted-foreground">Tick a team to enter its salaries by hand instead of taking them from the uploaded file. Its agents then appear on this page, and the file upload leaves their rows out and tells you so. Unticking puts the team back on the file. Existing salary rows are never changed by this switch.</p>
      </CardHeader>
      <CardContent className="space-y-2">
        <QueryError error={teamSwitches.error} onRetry={() => teamSwitches.refetch()} />
        {teamSwitches.data && teamSwitches.data.length === 0 && <p className="text-sm text-muted-foreground">No teams yet. Create them in Operations.</p>}
        {teamSwitches.data?.some(t => !t.canChange) && <p className="text-xs text-muted-foreground">Only HR and the owner can change these.</p>}
        {(teamSwitches.data ?? []).map(t => (
          <label key={t.id} className={`flex items-start gap-2 text-sm ${t.alwaysManual ? "opacity-70" : "cursor-pointer"}`}>
            <input title={whoCan("auth.setManualPayrollTeam")} type="checkbox" className="mt-1" checked={t.manual || t.alwaysManual} disabled={!canDo("auth.setManualPayrollTeam") || t.alwaysManual || !t.canChange || setTeam.isPending}
              onChange={(e) => { const on = e.target.checked; if (confirm(on ? `Pay team ${t.name} by Manual Entry? Its ${t.agents} agent${t.agents === 1 ? "" : "s"} will be left out of the uploaded file from now on.` : `Put team ${t.name} back on the uploaded file? Its agents will no longer be offered on Manual Entry.`)) setTeam.mutate({ teamId: t.id, manual: on }); }} />
            <span><span className="font-medium">{t.name}</span> <span className="text-xs text-muted-foreground">· {t.clientName ?? "no client"} · {t.agents} agent{t.agents === 1 ? "" : "s"}</span>
              {t.alwaysManual && <span className="block text-[11px] text-muted-foreground">Always entered by hand: {t.clientName ?? "this client"} has no uploaded file.</span>}</span>
          </label>
        ))}
      </CardContent>
    </Card>
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Everyone for {month}</CardTitle>
        <p className="text-xs text-muted-foreground">Every agent who is entered by hand, and whether their {month} pay is in yet. People who have left appear only if they have a row this month.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <QueryError error={overview.error} onRetry={() => overview.refetch()} />
        {overview.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {overview.data && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {([["waiting", `Waiting · ${overview.data.waiting}`], ["entered", `Entered · ${overview.data.entered}`], ["all", `All · ${overview.data.people.length}`]] as const).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={show === id} onClick={() => setShow(id)}
                  className={`px-3 py-1 rounded-full text-xs font-medium border ${show === id ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground hover:text-foreground"}`}>{label}</button>
              ))}
            </div>
            {overview.data.waiting > 0 && <p role="status" className="text-xs rounded-md border border-amber-300 bg-amber-50 text-amber-900 px-3 py-2">{overview.data.waiting} {overview.data.waiting === 1 ? "person has" : "people have"} no pay entered for {month} yet. They will not appear on Payment Status until you enter them here.</p>}
            {(() => {
              const list = overview.data.people.filter(p => show === "all" || (show === "entered" ? !!p.entry : !p.entry));
              if (list.length === 0) return <p className="text-sm text-muted-foreground">{show === "waiting" ? `Everyone has been entered for ${month}.` : "Nobody here."}</p>;
              return (
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead><tr className="text-left text-xs text-muted-foreground border-b bg-muted/40">
                      <th className="px-3 py-2 font-medium">Agent</th><th className="px-3 py-2 font-medium">Client · campaign</th>
                      <th className="px-3 py-2 font-medium text-right">Total pay</th><th className="px-3 py-2 font-medium">Status</th><th className="px-3 py-2" />
                    </tr></thead>
                    <tbody>
                      {list.map(p => (
                        <tr key={p.traineeCode} className="border-b last:border-0">
                          <td className="px-3 py-2"><span className="font-medium">{p.fullName || p.traineeCode}</span> <span className="text-xs text-muted-foreground">{p.traineeCode}</span>
                            {p.hasLeft && <span className="ml-1.5 text-[10px] rounded-full px-1.5 py-0.5 bg-red-100 text-red-700 capitalize">{p.agentStatus}</span>}</td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">{[p.clientName, p.campaignName].filter(Boolean).join(" · ") || "No campaign"}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{p.entry ? `EGP ${finalPay({ netPay: p.entry.netPay ?? "0", commissionEgp: p.entry.commissionEgp ?? "0" }).toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "—"}</td>
                          <td className="px-3 py-2">{p.entry
                            ? <span className={`text-[11px] rounded-full px-2 py-0.5 ${p.entry.paymentStatus === "paid" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-800"}`}>{p.entry.paymentStatus === "paid" ? "Entered · paid" : "Entered · pending"}</span>
                            : <span className="text-[11px] rounded-full px-2 py-0.5 bg-muted text-muted-foreground">Not entered</span>}</td>
                          <td className="px-3 py-2 text-right">{!p.entry && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setAgentCode(p.traineeCode); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Enter pay</Button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })()}
          </>
        )}
      </CardContent>
    </Card>
    </div>
  );
}
