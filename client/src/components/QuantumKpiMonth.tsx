import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { cairoToday } from "@/lib/cairoDate";
import { KPI_CONDUCT_EGP, KPI_PERFORMANCE_EGP, ordinal } from "@shared/quantumPolicy";

/**
 * One month of the conduct KPI per Quantum employee. Shown on the Warnings page and — as a reminder for whoever
 * prepares pay — on the Payroll page. `quietWhenEmpty` hides it there when nobody has a recorded violation.
 */
/** The calendar month before a payroll month: violations dated in month M go with payroll M+1 (owner decision 7 Dec 2026). */
export function violationMonthForPayroll(payrollMonth: string): string {
  const [y, m] = payrollMonth.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export function QuantumKpiMonth({ initialMonth, quietWhenEmpty = false, boxed = false, payrollMonth }: { initialMonth?: string; quietWhenEmpty?: boolean; boxed?: boolean; /** set on the Payroll page: which pay this reminder is for */ payrollMonth?: string }) {
  const [month, setMonth] = useState(() => (initialMonth && /^\d{4}-\d{2}$/.test(initialMonth) ? initialMonth : cairoToday().slice(0, 7)));
  const { data, isError } = trpc.warnings.kpiMonth.useQuery({ month }, { enabled: /^\d{4}-\d{2}$/.test(month), retry: false });
  if (isError) return null; // a role that may not see it has no box
  const notes = data?.warnings ?? [];
  if (quietWhenEmpty && (!data || !data.ready || (data.people.length === 0 && notes.length === 0)) && month === (initialMonth ?? month)) return null;
  return (
        <div className={boxed ? "rounded-xl border bg-card p-3 space-y-2" : "space-y-2"} data-testid="quantum-kpi-month">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-xs font-semibold">Quantum conduct KPI — violations dated in</p>
            <input aria-label="Month" type="month" className="h-8 rounded-md border px-2 text-xs bg-background" value={month} max={cairoToday().slice(0, 7)} onChange={e => setMonth(e.target.value)} />
          </div>
          {payrollMonth && <p className="text-[11px] text-muted-foreground">Violations dated in one calendar month go with the <b>next</b> payroll month, the same way commission does. This is the month that belongs to payroll {payrollMonth}.</p>}
          {notes.map((w, i) => <p key={i} role="alert" className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">{w}</p>)}
          {data && !data.ready && <p role="alert" className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">The violation list is not switched on in the database yet (table warning_violations). Ask the owner to run the Batch 59 statement.</p>}
          {data?.ready && data.people.length === 0 && <p className="text-xs text-muted-foreground">No listed violations recorded for {month}. Everyone keeps the full {KPI_CONDUCT_EGP.toLocaleString()} EGP conduct KPI.</p>}
          {data?.ready && data.people.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead><tr className="border-b text-muted-foreground"><th className="text-left py-1 font-medium">Employee</th><th className="text-left font-medium">Violations</th><th className="text-right font-medium">Deducted</th><th className="text-right font-medium">Conduct KPI kept</th></tr></thead>
                <tbody>
                  {data.people.map(p => (
                    <tr key={p.traineeCode} className="border-b last:border-0 align-top">
                      <td className="py-1.5 pr-2">{p.fullName ?? p.traineeCode}<span className="text-muted-foreground"> · {p.traineeCode}</span></td>
                      <td className="pr-2">{p.items.map((it, i) => <p key={i}>{it.date.slice(8)}: {it.violation} ({ordinal(it.occurrence)}) — {it.action}, −{it.kpiPct}%</p>)}</td>
                      <td className="text-right">{p.pct}%{p.rawPct > 100 ? ` (recorded ${p.rawPct}%)` : ""}</td>
                      <td className="text-right font-semibold">{p.keptEgp.toLocaleString()} EGP</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[11px] text-muted-foreground mt-1">Reminder only. The Hub never adds or removes anything on a salary row — type the KPI and any day deduction yourself. The {KPI_PERFORMANCE_EGP.toLocaleString()} EGP work-performance half is not calculated here.</p>
            </div>
          )}
        </div>
  );
}

