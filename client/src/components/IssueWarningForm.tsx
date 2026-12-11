/**
 * Batch 59 (owner decision 2 Dec 2026) — one warning form for every screen that issues a warning:
 *  - the DATE it happened is chosen (today is only the starting value);
 *  - for a Quantum employee, picking a violation shows what the deduction and compensation lists say for that
 *    time this month. The person can accept it or change it — nothing is ever applied to payroll by the Hub.
 */
import { canDo, whoCan } from "@/lib/access";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { cairoToday } from "@/lib/cairoDate";
import { VIOLATIONS, ordinal, KPI_CONDUCT_EGP } from "@shared/quantumPolicy";

type WarningKind = "verbal" | "written" | "final" | "investigation" | "deduction";
export const WARNING_KIND_LABEL: Record<WarningKind, string> = { verbal: "Verbal Warning", written: "Written Warning", final: "Final Warning", investigation: "Investigation", deduction: "Deduction" };

/** The policy part of a saved warning, as one line under it. */
export function PolicyLine({ policy }: { policy: { violationLabel: string; occurrence: number; actionTaken: string; kpiPct: number; incidentDate: string } | null | undefined }) {
  if (!policy) return null;
  return (
    <p className="text-xs mt-1 rounded-md bg-muted/60 px-2 py-1 inline-block">
      <span className="font-medium">{policy.violationLabel}</span> · {ordinal(policy.occurrence)} time that month · {policy.actionTaken} · KPI −{policy.kpiPct}%
    </p>
  );
}

export function IssueWarningForm({ traineeCode, onDone, onCancel }: { traineeCode: string; onDone: () => void; onCancel: () => void }) {
  const utils = trpc.useUtils();
  const [date, setDate] = useState(cairoToday);
  const [violation, setViolation] = useState("");
  const [type, setType] = useState<WarningKind>("verbal");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [action, setAction] = useState("");
  const [kpi, setKpi] = useState("0");
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= cairoToday();
  const { data: policy } = trpc.warnings.policyFor.useQuery(
    { traineeCode, violation: violation || undefined, date: dateOk ? date : undefined },
    { enabled: !!traineeCode && dateOk, retry: false },
  );
  const suggestion = policy?.applies ? policy.suggestion : null;
  // A new suggestion fills the boxes; the person can then change them.
  useEffect(() => {
    if (!suggestion) return;
    setAction(suggestion.action && suggestion.action !== "Manager judgment" ? suggestion.action : "");
    setKpi(String(suggestion.kpiPct ?? 0));
    setType(suggestion.warningType);
  }, [suggestion?.occurrence, suggestion?.action, suggestion?.kpiPct, violation]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setViolation(""); }, [traineeCode]);

  const issue = trpc.warnings.issue.useMutation({
    onSuccess: (res) => {
      utils.warnings.invalidate();
      toast.success("Warning issued");
      // Anything unusual stays on the screen until it is closed (owner rule).
      for (const w of res.warnings) toast.warning(w, { duration: Infinity, closeButton: true });
      onDone();
    },
    onError: (e) => toast.error(e.message, { duration: Infinity, closeButton: true }),
  });
  const kpiNumber = Math.max(0, Math.min(100, Math.floor(Number(kpi) || 0)));
  const ready = !!traineeCode && dateOk && reason.trim().length >= 10 && (!violation || action.trim().length > 0);
  const field = "w-full border rounded-md px-3 py-2 text-sm mt-1 bg-background";
  const label = "text-xs font-medium text-muted-foreground";

  return (
    <fieldset disabled={issue.isPending} className="space-y-3 min-w-0">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="warning-date" className={label}>Date it happened *</label>
          <input id="warning-date" type="date" max={cairoToday()} className={field} value={date} onChange={e => setDate(e.target.value)} />
          {!dateOk && <p role="alert" className="text-xs text-destructive mt-1">Choose a date that is today or earlier.</p>}
          {dateOk && date !== cairoToday() && <p className="text-xs text-amber-700 mt-1">This warning will be recorded for {date}, not today.</p>}
        </div>
        <div>
          <label htmlFor="warning-type" className={label}>Type *</label>
          <select id="warning-type" className={field} value={type} onChange={e => setType(e.target.value as WarningKind)}>
            {(Object.keys(WARNING_KIND_LABEL) as WarningKind[]).map(k => <option key={k} value={k}>{WARNING_KIND_LABEL[k]}</option>)}
          </select>
        </div>
      </div>

      {policy?.applies && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3 space-y-2" data-testid="quantum-policy">
          <label htmlFor="warning-violation" className="text-xs font-semibold text-blue-900">Quantum deduction list — violation</label>
          <select id="warning-violation" className={field} value={violation} onChange={e => setViolation(e.target.value)}>
            <option value="">Not a listed violation (ordinary warning)</option>
            {VIOLATIONS.map(v => <option key={v.code} value={v.code}>{v.label}</option>)}
          </select>
          <p className="text-xs text-blue-900">
            {policy.month}: {policy.monthSoFar.violations} violation{policy.monthSoFar.violations === 1 ? "" : "s"} recorded · KPI deducted so far {policy.monthSoFar.pct}% ({policy.monthSoFar.lostEgp.toLocaleString()} of {KPI_CONDUCT_EGP.toLocaleString()} EGP)
          </p>
          {suggestion && (
            <>
              <p className="text-sm text-blue-950">
                This is the <b>{ordinal(suggestion.occurrence)} time</b> this month. The list says: <b>{suggestion.action ?? "nothing listed"}</b>
                {" · "}KPI: <b>{suggestion.kpiPct !== null ? `−${suggestion.kpiPct}%` : "nothing listed"}</b>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_9rem] gap-3">
                <div>
                  <label htmlFor="warning-action" className={label}>Action taken * (change it if you decide differently)</label>
                  <input id="warning-action" className={field} maxLength={200} value={action} onChange={e => setAction(e.target.value)} placeholder="e.g. Half day" />
                </div>
                <div>
                  <label htmlFor="warning-kpi" className={label}>KPI deduction %</label>
                  <input id="warning-kpi" type="number" min={0} max={100} className={field} value={kpi} onChange={e => setKpi(e.target.value)} />
                </div>
              </div>
              <p className="text-xs text-blue-900">{kpiNumber}% of the {KPI_CONDUCT_EGP.toLocaleString()} EGP conduct KPI = {Math.round(KPI_CONDUCT_EGP * kpiNumber / 100).toLocaleString()} EGP. The Hub does not change payroll — whoever prepares pay types it.</p>
            </>
          )}
          {policy.notes.map((n, i) => <p key={i} role="alert" className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">{n}</p>)}
        </div>
      )}

      <div>
        <label htmlFor="warning-reason" className={label}>Reason * (min 10 characters)</label>
        <textarea id="warning-reason" className={field} rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="Describe what happened…" />
      </div>
      <div>
        <label htmlFor="warning-note" className={label}>Notes (optional, not shown to the employee)</label>
        <input id="warning-note" className={field} value={note} onChange={e => setNote(e.target.value)} placeholder="Follow-up notes…" />
      </div>
      <div className="flex gap-2 justify-end">
        <button type="button" className="px-4 py-2 rounded-md text-sm border hover:bg-muted/50" onClick={onCancel}>Cancel</button>
        <button title={whoCan("warnings.issue")} type="button" disabled={!canDo("warnings.issue") || !ready || issue.isPending} className="px-4 py-2 rounded-md text-sm font-semibold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
          onClick={() => issue.mutate({
            traineeCode, warningType: type, reason: reason.trim(), note: note.trim() || undefined, date,
            ...(violation ? { violation, actionTaken: action.trim(), kpiPct: kpiNumber } : {}),
          })}>
          {issue.isPending ? "Issuing…" : "Issue Warning"}
        </button>
      </div>
    </fieldset>
  );
}
