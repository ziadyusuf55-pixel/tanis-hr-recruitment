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
    },
    onError: error => toast.error(error.message),
  });
  const busy = submit.isPending;
  const inputClass = "w-full border border-input bg-background text-foreground rounded-md px-3 py-2 text-sm mt-1";

  return (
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
          <Button className="w-full" disabled={!valid || busy} onClick={() => {
            if (!valid || busy) return;
            submit.mutate({
              agentCode, month, baseSalary: Number(baseSalary).toFixed(2),
              commissionEgp: Number(commissionEgp).toFixed(2), coachingBonus: Number(coachingBonus).toFixed(2),
              totalDeductions: Number(totalDeductions).toFixed(2), netPay: netPay.toFixed(2),
              notes: notes.trim() || undefined,
            });
          }}>{busy ? "Saving..." : "Save Payroll Record"}</Button>
        </fieldset>
      </CardContent>
    </Card>
  );
}
