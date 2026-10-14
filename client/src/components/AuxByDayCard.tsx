import { useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { etDateKey, fmtEtTime, TT_TZ_LABEL } from "@/lib/tz";
import { AUX_TYPE_LABELS } from "@shared/const";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download } from "lucide-react";

/** H:MM from minutes. */
const hm = (min: number | null | undefined) => {
  const t = Math.max(0, Math.round(min ?? 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const label = (t: string) => (AUX_TYPE_LABELS as Record<string, string>)[t] ?? t.replace(/_/g, " ");

export type AuxAgentOption = { traineeCode: string; name: string; role?: string | null };

/**
 * Batch 9: one agent's AUX, day by day, for a month. Each row is one US-Eastern day:
 * first clock-in, last clock-out, shift, break, lunch, other AUX, working time and productivity.
 * Clicking a date opens that day in the single-day view (to see or fix the individual AUX entries).
 */
export function AuxByDayCard(props: {
  agents: AuxAgentOption[];
  traineeCode: string;
  onAgentChange: (code: string) => void;
  month: string;
  onMonthChange: (month: string) => void;
  onOpenDay: (date: string) => void;
}) {
  const { from, to } = useMemo(() => {
    const [y, m] = props.month.split("-").map(Number);
    const last = new Date(y!, m!, 0).getDate();
    return { from: `${props.month}-01`, to: `${props.month}-${String(last).padStart(2, "0")}` };
  }, [props.month]);
  const enabled = !!props.traineeCode && /^\d{4}-\d{2}$/.test(props.month);
  const { data, isFetching, error } = trpc.timeTracking.auxByDay.useQuery(
    { traineeCode: props.traineeCode, from, to },
    { enabled, refetchInterval: 60000 },
  );
  const today = etDateKey();
  const days = (data?.days ?? []).map(d => ({ ...d, future: d.date > today }));
  const otherTypes = useMemo(() => {
    const s = new Set<string>();
    for (const d of days) for (const t of Object.keys(d.auxMinutes)) if (t !== "break" && t !== "lunch") s.add(t);
    return Array.from(s).sort();
  }, [days]);
  const totals = useMemo(() => days.reduce((a, d) => ({
    shift: a.shift + d.shiftMinutes,
    brk: a.brk + (d.auxMinutes.break ?? 0),
    lunch: a.lunch + (d.auxMinutes.lunch ?? 0),
    other: a.other + (d.totalAuxMinutes - (d.auxMinutes.break ?? 0) - (d.auxMinutes.lunch ?? 0)),
    worked: a.worked + d.workedMinutes,
    daysWorked: a.daysWorked + (d.sessions > 0 ? 1 : 0),
  }), { shift: 0, brk: 0, lunch: 0, other: 0, worked: 0, daysWorked: 0 }), [days]);
  const totalPct = totals.shift - totals.lunch > 0 ? Math.round((totals.worked / (totals.shift - totals.lunch)) * 1000) / 10 : null;

  const exportCsv = () => {
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["Date", "Day", "Status", `First in (${TT_TZ_LABEL})`, `Last out (${TT_TZ_LABEL})`, "Shift (min)", "Break (min)", "Lunch (min)",
      ...otherTypes.map(t => `${label(t)} (min)`), "Total AUX (min)", "Working (min)", "Productivity %"];
    const lines = days.map(d => [
      d.date, WEEKDAY[new Date(d.date + "T00:00:00Z").getUTCDay()], statusOf(d),
      d.firstIn ? fmtEtTime(d.firstIn) : "", d.lastOut ? fmtEtTime(d.lastOut) : (d.stillOpen ? "still clocked in" : ""),
      d.shiftMinutes, d.auxMinutes.break ?? 0, d.auxMinutes.lunch ?? 0, ...otherTypes.map(t => d.auxMinutes[t] ?? 0),
      d.totalAuxMinutes, d.workedMinutes, d.productivityPct ?? "",
    ].map(esc).join(","));
    const csv = [head.map(esc).join(","), ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `aux_by_day_${props.traineeCode}_${props.month}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card className="mb-4">
      <CardContent className="pt-4">
        <div className="flex flex-wrap items-end gap-3 mb-3">
          <div>
            <h3 className="text-sm font-semibold">Agent AUX — day by day</h3>
            <p className="text-xs text-muted-foreground">
              One row per day ({TT_TZ_LABEL}). <span className="font-medium text-foreground">Working</span> = shift − all AUX.
              Productivity = working ÷ (shift − lunch). Click a date to open that day's individual AUX entries.
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-sm min-w-[14rem]"
              value={props.traineeCode}
              onChange={e => props.onAgentChange(e.target.value)}
              aria-label="Agent"
            >
              <option value="">Select agent…</option>
              {props.agents.map(a => <option key={a.traineeCode} value={a.traineeCode}>{a.name} ({a.traineeCode}){a.role ? ` · ${a.role}` : ""}</option>)}
            </select>
            <input type="month" value={props.month} onChange={e => e.target.value && props.onMonthChange(e.target.value)}
              className="h-8 rounded-md border px-2 text-sm bg-background" aria-label="Month" />
            <Button size="sm" variant="outline" className="gap-1.5" disabled={days.length === 0} onClick={exportCsv}>
              <Download className="w-3.5 h-3.5" /> Export
            </Button>
          </div>
        </div>

        {!props.traineeCode ? (
          <p className="text-sm text-muted-foreground py-8 text-center">Pick an agent to see their AUX for each day of the month.</p>
        ) : error ? (
          <p className="text-sm text-red-600 py-6 text-center">{error.message}</p>
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-3">
              <Stat label="Days worked" value={String(totals.daysWorked)} />
              <Stat label="Shift" value={hm(totals.shift)} />
              <Stat label="Break" value={hm(totals.brk)} />
              <Stat label="Lunch" value={hm(totals.lunch)} />
              <Stat label="Productivity" value={totalPct == null ? "—" : `${totalPct}%`} />
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>In → Out</TableHead>
                    <TableHead className="text-right">Shift</TableHead>
                    <TableHead className="text-right">Break</TableHead>
                    <TableHead className="text-right">Lunch</TableHead>
                    <TableHead className="text-right">Other AUX</TableHead>
                    <TableHead className="text-right">Working</TableHead>
                    <TableHead className="text-right">Prod.</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isFetching && days.length === 0 ? (
                    <TableRow><TableCell colSpan={9} className="text-center text-sm text-muted-foreground py-6">Loading…</TableCell></TableRow>
                  ) : days.map(d => {
                    const other = d.totalAuxMinutes - (d.auxMinutes.break ?? 0) - (d.auxMinutes.lunch ?? 0);
                    const otherDetail = Object.entries(d.auxMinutes).filter(([t]) => t !== "break" && t !== "lunch")
                      .map(([t, m]) => `${label(t)} ${hm(m)}`).join(" · ");
                    const dow = new Date(d.date + "T00:00:00Z").getUTCDay();
                    const quiet = d.sessions === 0;
                    return (
                      <TableRow key={d.date} className={quiet ? "text-muted-foreground" : ""}>
                        <TableCell className="whitespace-nowrap">
                          <button type="button" className="font-medium text-sm hover:underline text-left" onClick={() => props.onOpenDay(d.date)} title="Open this day">
                            {WEEKDAY[dow]} {d.date.slice(8)}
                          </button>
                        </TableCell>
                        <TableCell><StatusBadge d={d} /></TableCell>
                        <TableCell className="text-xs tabular-nums whitespace-nowrap">
                          {d.firstIn ? `${fmtEtTime(d.firstIn)} → ${d.lastOut ? fmtEtTime(d.lastOut) : (d.stillOpen ? "now" : "—")}` : "—"}
                          {d.sessions > 1 && <span className="ml-1 text-muted-foreground">({d.sessions} sessions)</span>}
                        </TableCell>
                        <TableCell className="text-right text-sm tabular-nums">{quiet ? "—" : hm(d.shiftMinutes)}</TableCell>
                        <TableCell className="text-right text-sm tabular-nums text-amber-700">{d.auxMinutes.break ? hm(d.auxMinutes.break) : "—"}</TableCell>
                        <TableCell className="text-right text-sm tabular-nums text-emerald-700">{d.auxMinutes.lunch ? hm(d.auxMinutes.lunch) : "—"}</TableCell>
                        <TableCell className="text-right text-sm tabular-nums" title={otherDetail || undefined}>
                          {other > 0 ? <span className="underline decoration-dotted">{hm(other)}</span> : "—"}
                        </TableCell>
                        <TableCell className="text-right text-sm tabular-nums font-semibold">{quiet ? "—" : hm(d.workedMinutes)}</TableCell>
                        <TableCell className="text-right text-sm tabular-nums">
                          {d.productivityPct == null ? "—" : (
                            <span className={d.productivityPct >= 85 ? "text-emerald-600 font-semibold" : d.productivityPct >= 70 ? "text-amber-600" : "text-red-600"}>{d.productivityPct}%</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {days.length > 0 && (
                    <TableRow className="bg-muted/40 font-semibold">
                      <TableCell colSpan={3}>Month total</TableCell>
                      <TableCell className="text-right tabular-nums">{hm(totals.shift)}</TableCell>
                      <TableCell className="text-right tabular-nums">{hm(totals.brk)}</TableCell>
                      <TableCell className="text-right tabular-nums">{hm(totals.lunch)}</TableCell>
                      <TableCell className="text-right tabular-nums">{hm(totals.other)}</TableCell>
                      <TableCell className="text-right tabular-nums">{hm(totals.worked)}</TableCell>
                      <TableCell className="text-right tabular-nums">{totalPct == null ? "—" : `${totalPct}%`}</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

type DayRow = { sessions: number; offDay: boolean; leaveType: string | null; stillOpen: boolean; future?: boolean };
function statusOf(d: DayRow): string {
  if (d.leaveType) return `Leave (${d.leaveType})`;
  if (d.future && d.sessions === 0) return d.offDay ? "Off" : "Upcoming";
  if (d.sessions > 0) return d.stillOpen ? "Clocked in" : (d.offDay ? "Worked (off day)" : "Worked");
  return d.offDay ? "Off" : "No clock-in";
}
function StatusBadge({ d }: { d: DayRow }) {
  const s = statusOf(d);
  const tone = d.leaveType ? "bg-sky-50 text-sky-700 border-sky-200"
    : d.sessions > 0 ? (d.offDay ? "bg-violet-50 text-violet-700 border-violet-200" : "bg-emerald-50 text-emerald-700 border-emerald-200")
    : (d.offDay || d.future) ? "bg-slate-50 text-slate-500 border-slate-200" : "bg-red-50 text-red-700 border-red-200";
  return <Badge variant="outline" className={`text-[11px] font-medium ${tone}`}>{s}</Badge>;
}
function Stat({ label: l, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border px-3 py-2">
      <div className="text-[11px] text-muted-foreground">{l}</div>
      <div className="text-base font-semibold tabular-nums">{value}</div>
    </div>
  );
}
