/**
 * Batch 59 — the Quantum conduct policy on the Warnings page: the two lists as sent to the team, and this month's
 * conduct KPI per person. A reminder for whoever prepares pay; the Hub never writes it to a salary row.
 */
import { useState } from "react";
import { VIOLATIONS, DESK_RULE, KPI_TOTAL_EGP, KPI_CONDUCT_EGP, KPI_PERFORMANCE_EGP } from "@shared/quantumPolicy";
import { QuantumKpiMonth } from "@/components/QuantumKpiMonth";

const TIMES = ["First time", "Second time", "Third time", "Fourth time"];
const cell = (v: string | number | null) => (v === null ? "—" : typeof v === "number" ? `−${v}%` : v);

export function QuantumPolicyPanel({ canSeeKpi }: { canSeeKpi: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border p-4 space-y-3" data-testid="quantum-policy-panel">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <p className="text-sm font-semibold">Quantum conduct policy</p>
          <p className="text-xs text-muted-foreground">Quantum employees only · the count starts again every month · KPI {KPI_TOTAL_EGP.toLocaleString()} EGP = {KPI_CONDUCT_EGP.toLocaleString()} conduct (this list) + {KPI_PERFORMANCE_EGP.toLocaleString()} work performance · {DESK_RULE}</p>
        </div>
        <button type="button" className="text-xs text-primary hover:underline" onClick={() => setOpen(v => !v)}>{open ? "Hide the lists" : "Show the lists"}</button>
      </div>

      {open && (
        <div className="grid lg:grid-cols-2 gap-4">
          {([["Deduction list", (v: (typeof VIOLATIONS)[number]) => v.actions], ["Compensation list (% of the conduct KPI)", (v: (typeof VIOLATIONS)[number]) => v.kpi]] as const).map(([title, pick]) => (
            <div key={title} className="overflow-x-auto">
              <p className="text-xs font-semibold mb-1">{title}</p>
              <table className="w-full text-xs">
                <thead><tr className="border-b text-muted-foreground"><th className="text-left py-1 font-medium">Violation</th>{TIMES.map(t => <th key={t} className="text-left font-medium px-1">{t}</th>)}</tr></thead>
                <tbody>
                  {VIOLATIONS.filter(v => pick(v) !== null).map(v => (
                    <tr key={v.code} className="border-b last:border-0"><td className="py-1 pr-2">{v.label}</td>{(pick(v) as Array<string | number | null>).map((s, i) => <td key={i} className="px-1">{cell(s)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {canSeeKpi && <QuantumKpiMonth />}
    </div>
  );
}
