/**
 * Batch 42 (Settings audit S09) — choose pages one by one, inside their groups.
 *
 * Access used to be ticked by whole group: Payroll could not be given without Commission, Payment Preferences and
 * Advances, and a group that was only partly held looked unticked. Here every page has its own tick, the group tick
 * shows a "partly on" state, and My Profile can never be removed (everyone needs a landing page and their payslip).
 */
import { useEffect, useRef } from "react";
import { MODULE_GROUPS, PAGE_LABELS, groupState, toggleGroup, togglePage } from "@/lib/roleTabs";

function GroupTick({ state, onChange, label, disabled }: { state: "all" | "some" | "none"; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = state === "some"; }, [state]);
  return (
    <label className="flex items-center gap-1.5 text-xs font-semibold cursor-pointer">
      <input ref={ref} type="checkbox" disabled={disabled} checked={state === "all"} onChange={(e) => onChange(e.target.checked)} />
      {label}{state === "some" && <span className="font-normal text-muted-foreground">(some)</span>}
    </label>
  );
}

export function PagePicker({ permissions, onChange, disabled }: {
  /** The current page list. `["*"]` means full access. */
  permissions: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-3">
      {MODULE_GROUPS.map((g) => {
        const paths = g.paths as readonly string[];
        const state = groupState(permissions, paths);
        return (
          <div key={g.key}>
            <GroupTick state={state} label={g.label} disabled={disabled} onChange={(on) => onChange(toggleGroup(permissions, paths, on))} />
            {paths.length > 1 && (
              <div className="mt-1 ml-5 space-y-0.5">
                {paths.map((p) => (
                  <label key={p} className="flex items-center gap-1.5 text-xs cursor-pointer text-muted-foreground">
                    <input type="checkbox" disabled={disabled} checked={permissions.includes("*") || permissions.includes(p)} onChange={(e) => onChange(togglePage(permissions, p, e.target.checked))} />
                    {PAGE_LABELS[p] ?? p}
                  </label>
                ))}
              </div>
            )}
            {g.key === "profile" && <p className="ml-5 text-[10px] text-muted-foreground">Always on</p>}
          </div>
        );
      })}
    </div>
  );
}
