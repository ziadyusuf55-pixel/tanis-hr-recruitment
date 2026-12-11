import { canDo, whoCan } from "@/lib/access";
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { QueryError } from "@/components/QueryError";
import { payrollWorkingMonth } from "@/lib/cycle";
import { toast } from "sonner";

const moneyPattern = /^\d+(\.\d{1,2})?$/;
const ROLE_LABEL: Record<string, string> = {
  team_lead: "Team Lead", manager: "Manager", hr: "HR", ops_manager: "Ops Manager", finance: "Finance", admin: "Admin",
};

/** Batch 32 — payroll for management staff. Shown to HR and the owner only; the server enforces the same rule. */
export function ManagementPayrollEntry() {
  const utils = trpc.useUtils();
  const [staffCode, setStaffCode] = useState("");
  const [month, setMonth] = useState(() => payrollWorkingMonth());
  const [baseSalary, setBaseSalary] = useState("");
  const [bonuses, setBonuses] = useState("0");
  const [deductions, setDeductions] = useState("0");
  const [notes, setNotes] = useState("");
  const { data: staff = [], isLoading, error, refetch } = trpc.auth.listManagementPayrollStaff.useQuery();
  const validMoney = [baseSalary, bonuses, deductions].every(value => moneyPattern.test(value) && Number.isFinite(Number(value)));
  // Whole piasters, so the preview equals what the server stores.
  const netCents = validMoney ? Math.round(Number(baseSalary) * 100) + Math.round(Number(bonuses) * 100) - Math.round(Number(deductions) * 100) : 0;
  const known = staff.some(person => person.traineeCode === staffCode);
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const valid = known && validMoney && validMonth && netCents >= 0 && notes.length <= 1000 && !error && !isLoading;

  const submit = trpc.auth.createManagementPayroll.useMutation({
    onSuccess: () => {
      toast.success("Management payroll record saved");
      setStaffCode(""); setBaseSalary(""); setBonuses("0"); setDeductions("0"); setNotes("");
      void utils.payrollV2.invalidate();
    },
    onError: error => toast.error(error.message),
  });
  const busy = submit.isPending;
  const inputClass = "w-full border border-input bg-background text-foreground rounded-md px-3 py-2 text-sm mt-1";

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Management Payroll</CardTitle>
        <p className="text-xs text-muted-foreground">For team leads, managers and other management staff. One record per person per month. Visible to HR and the owner only.</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <QueryError error={error} onRetry={() => refetch()} />
        {!isLoading && !error && staff.length === 0 && <p className="text-sm text-muted-foreground">No management staff found. Add them under Agent Profiles first.</p>}
        <fieldset disabled={busy} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="mgmt-payroll-staff" className="text-xs font-medium text-muted-foreground">Employee</label>
              <select id="mgmt-payroll-staff" className={inputClass} value={staffCode} disabled={busy || isLoading || !!error} onChange={event => setStaffCode(event.target.value)}>
                <option value="">{isLoading ? "Loading management staff..." : "Select an employee"}</option>
                {staff.map(person => (
                  <option key={person.traineeCode} value={person.traineeCode}>
                    {person.fullName || person.traineeCode} ({person.traineeCode}) — {person.jobTitle || ROLE_LABEL[person.employeeType] || person.employeeType}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="mgmt-payroll-month" className="text-xs font-medium text-muted-foreground">Month</label>
              <input id="mgmt-payroll-month" type="month" className={inputClass} value={month} onChange={event => setMonth(event.target.value)} />
            </div>
            {[
              { id: "base", label: "Base Salary (EGP)", value: baseSalary, set: setBaseSalary },
              { id: "bonuses", label: "Bonuses (EGP)", value: bonuses, set: setBonuses },
              { id: "deductions", label: "Deductions (EGP)", value: deductions, set: setDeductions },
            ].map(field => <div key={field.id}>
              <label htmlFor={`mgmt-payroll-${field.id}`} className="text-xs font-medium text-muted-foreground">{field.label}</label>
              <input id={`mgmt-payroll-${field.id}`} type="number" step="0.01" min="0" className={inputClass} value={field.value} onChange={event => field.set(event.target.value)} placeholder="0.00" />
            </div>)}
          </div>
          <div className="p-3 rounded-lg bg-muted/50 flex items-center justify-between text-sm">
            <span>Net Pay</span><strong>EGP {(netCents / 100).toFixed(2)}</strong>
          </div>
          {validMoney && netCents < 0 && <p className="text-sm text-destructive">Deductions cannot exceed base salary plus bonuses.</p>}
          <div>
            <label htmlFor="mgmt-payroll-notes" className="text-xs font-medium text-muted-foreground">Notes</label>
            <textarea id="mgmt-payroll-notes" className={inputClass} rows={2} maxLength={1000} value={notes} onChange={event => setNotes(event.target.value)} placeholder="Optional notes..." />
          </div>
          <Button title={whoCan("auth.createManagementPayroll")} className="w-full" disabled={!canDo("auth.createManagementPayroll") || !valid || busy} onClick={() => {
            if (!valid || busy) return;
            submit.mutate({
              staffCode, month,
              baseSalary: Math.round(Number(baseSalary) * 100) / 100,
              bonuses: Math.round(Number(bonuses) * 100) / 100,
              deductions: Math.round(Number(deductions) * 100) / 100,
              notes: notes.trim() || undefined,
            });
          }}>{busy ? "Saving..." : "Save Management Payroll"}</Button>
        </fieldset>
      </CardContent>
    </Card>
  );
}
