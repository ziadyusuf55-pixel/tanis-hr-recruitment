import { canDo, whoCan } from "@/lib/access";
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import { requestColor } from "@/lib/requestColors";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dayName = (day: string) => DAY_NAMES[new Date(`${day}T00:00:00Z`).getUTCDay()] ?? "";

/**
 * Batch 63 (owner decisions 7 Dec 2026): OVERTIME = WORKING ON A DAY OFF. The employee asks; (Batch 70) anyone who
 * can open the Requests page decides. Approving turns that day into a working day on the operation plan. The approved list is a reminder
 * for whoever prepares pay — the Hub never adds overtime to a salary.
 */
export function OvertimeRequestsPanel() {
  const utils = trpc.useUtils();
  const [show, setShow] = useState<"pending" | "approved" | "all">("pending");
  const [noteFor, setNoteFor] = useState<{ id: number; decision: "rejected" | "withdrawn" } | null>(null);
  const [note, setNote] = useState("");
  const { data, isError } = trpc.overtimeRequests.list.useQuery({}, { retry: false });
  const decide = trpc.overtimeRequests.decide.useMutation({
    onSuccess: (out, vars) => {
      void utils.invalidate(); // the list, the menu number and every schedule on screen
      setNoteFor(null); setNote("");
      toast.success(vars.decision === "approved" ? "Overtime approved" : vars.decision === "rejected" ? "Overtime refused" : "Approval withdrawn");
      for (const w of out.warnings) toast.warning(w, { duration: Infinity, closeButton: true });
    },
    onError: e => toast.error(e.message),
  });
  if (isError || !data) return null; // a role that may not see it has no box
  const rows = data.rows.filter(r => show === "all" || r.status === show);
  const pending = data.rows.filter(r => r.status === "pending").length;
  const approvedByMonth = new Map<string, number>();
  for (const r of data.rows) if (r.status === "approved") approvedByMonth.set(r.workDate.slice(0, 7), (approvedByMonth.get(r.workDate.slice(0, 7)) ?? 0) + 1);
  const tone: Record<string, string> = { pending: "bg-amber-100 text-amber-900", approved: "bg-emerald-100 text-emerald-900", rejected: "bg-red-100 text-red-900", cancelled: "bg-muted text-muted-foreground" };
  return (
    <Card data-testid="overtime-requests" className={`border-l-4 ${requestColor("overtime").bar}`}><CardContent className="p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`text-xs font-medium rounded-full border px-2 py-0.5 ${requestColor("overtime").chip}`}>Overtime</span>
        <p className="text-sm font-semibold">Overtime requests — working on a day off</p>
        {pending > 0 && <Badge variant="destructive" className="text-[10px]">{pending} waiting</Badge>}
        <div className="ml-auto flex gap-1">
          {(["pending", "approved", "all"] as const).map(k => <Button key={k} size="sm" variant={show === k ? "default" : "outline"} className="h-7 text-xs capitalize" onClick={() => setShow(k)}>{k}</Button>)}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">An employee asks from their portal (Requests) to work on one of their days off. Anyone who can open this Requests page approves or refuses — but never their own request. Once approved, that day shows as a <b>working day</b> on the operation plan. Overtime is <b>not</b> added to pay by the Hub — whoever prepares pay adds it from this list.</p>
      {!data.ready && <p role="alert" className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">Overtime requests are not switched on in the database yet (table overtime_requests). Ask the owner to run the Batch 63 statement.</p>}
      {data.ready && !data.canDecide && <p className="text-xs rounded-md border px-2 py-1.5 bg-muted/30">You can read this list. Approving and refusing needs the Requests page on your login — ask the owner to enable it in Settings.</p>}
      {approvedByMonth.size > 0 && <p className="text-xs">Approved overtime days by month: {Array.from(approvedByMonth.entries()).sort().reverse().slice(0, 4).map(([m, n]) => `${m}: ${n} day${n === 1 ? "" : "s"}`).join(" · ")}</p>}
      {data.ready && rows.length === 0 && <p className="text-xs text-muted-foreground">Nothing {show === "all" ? "yet" : show}.</p>}
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr className="border-b text-muted-foreground"><th className="text-left py-1 font-medium">Day off to work</th><th className="text-left font-medium">Employee</th><th className="text-left font-medium pl-3">Reason</th><th className="text-left font-medium">Status</th><th /></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} className="border-b last:border-0 align-top">
                  <td className="py-1.5 whitespace-nowrap">{dayName(r.workDate)}<span className="block text-muted-foreground">{r.workDate}</span></td>
                  <td>{r.fullName ?? r.traineeCode}<span className="text-muted-foreground"> · {r.traineeCode}{r.teamLeader ? ` · TL ${r.teamLeader}` : " · no team lead set"}</span></td>
                  <td className="pl-3 max-w-[260px]">{r.reason}{r.decisionNote ? <span className="block text-muted-foreground">Note: {r.decisionNote}</span> : null}</td>
                  <td><span className={`rounded px-1.5 py-0.5 ${tone[r.status] ?? ""}`}>{r.status}</span>{r.decidedByName ? <span className="block text-muted-foreground">by {r.decidedByName}</span> : null}</td>
                  <td className="text-right whitespace-nowrap">
                    {data.canDecide && data.mine.includes(r.id) && r.status === "pending" && <span className="text-muted-foreground">Your own request — someone else decides it</span>}
                    {data.canDecide && !data.mine.includes(r.id) && (r.status === "pending" || r.status === "approved") && (noteFor?.id === r.id ? (
                      <span className="flex gap-1 justify-end">
                        <input aria-label="Reason" className="h-7 rounded-md border px-2 text-xs bg-background w-44" placeholder="Why? (the employee reads it)" value={note} onChange={e => setNote(e.target.value)} />
                        <Button title={whoCan("overtimeRequests.decide")} size="sm" variant="destructive" className="h-7 text-xs" disabled={!canDo("overtimeRequests.decide") || !note.trim() || decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: noteFor.decision, note })}>{noteFor.decision === "rejected" ? "Refuse" : "Withdraw"}</Button>
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setNoteFor(null); setNote(""); }}>Back</Button>
                      </span>
                    ) : r.status === "pending" ? (
                      <span className="flex gap-1 justify-end">
                        <Button title={whoCan("overtimeRequests.decide")} size="sm" className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white" disabled={!canDo("overtimeRequests.decide") || decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "approved" })}>Approve</Button>
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setNoteFor({ id: r.id, decision: "rejected" }); setNote(""); }}>Refuse</Button>
                      </span>
                    ) : (
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setNoteFor({ id: r.id, decision: "withdrawn" }); setNote(""); }}>Withdraw approval</Button>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </CardContent></Card>
  );
}
