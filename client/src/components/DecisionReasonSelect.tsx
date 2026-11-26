/** Batch 47: the required reason picker shown above the notes box when rejecting or blacklisting. */
import { decisionReasons, type DecisionKind } from "@shared/decisionReasons";

export function DecisionReasonSelect({ kind, value, onChange, id }: { kind: DecisionKind; value: string; onChange: (code: string) => void; id: string }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">Reason <span className="text-red-500">*</span></label>
      <select id={id} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose a reason…</option>
        {decisionReasons(kind).map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
      </select>
    </div>
  );
}
