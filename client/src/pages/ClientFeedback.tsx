/**
 * Batch 47 (owner decision 25 Nov 2026) — Client Feedback: what the client said about each agent in the weekly
 * meeting. Pick the client and the week, write a note per agent. Each agent reads their own in the portal.
 */
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

type Sentiment = "positive" | "neutral" | "needs_improvement";
const TONES: Array<{ id: Sentiment; label: string }> = [
  { id: "positive", label: "Positive" }, { id: "neutral", label: "Neutral" }, { id: "needs_improvement", label: "Needs improvement" },
];
const TONE_CLASS: Record<Sentiment, string> = { positive: "bg-emerald-100 text-emerald-700", neutral: "bg-muted text-muted-foreground", needs_improvement: "bg-amber-100 text-amber-800" };

/** The Monday (YYYY-MM-DD) of the week a date falls in. */
export function mondayOf(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const shift = (weekOf: string, weeks: number) => { const d = new Date(`${weekOf}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + weeks * 7); return d.toISOString().slice(0, 10); };
const pretty = (k: string) => new Date(`${k}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const todayKey = () => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`; };

function AgentRow({ clientId, weekOf, agent }: {
  clientId: number; weekOf: string;
  agent: { id: number; traineeCode: string; fullName: string | null; jobTitle: string | null; campaignName: string | null; agentStatus: string | null; movedAway?: boolean; entry: { sentiment: Sentiment; feedback: string; writtenByName: string | null } | null };
}) {
  const utils = trpc.useUtils();
  const [text, setText] = useState(agent.entry?.feedback ?? "");
  const [tone, setTone] = useState<Sentiment>(agent.entry?.sentiment ?? "neutral");
  const [showHistory, setShowHistory] = useState(false);
  useEffect(() => { setText(agent.entry?.feedback ?? ""); setTone(agent.entry?.sentiment ?? "neutral"); }, [agent.entry?.feedback, agent.entry?.sentiment, weekOf]);
  const save = trpc.clientFeedback.save.useMutation({
    onSuccess: (res) => { utils.clientFeedback.week.invalidate(); utils.clientFeedback.historyFor.invalidate({ workforceAgentId: agent.id }); toast.success(res.saved ? "Saved" : "Removed"); },
    onError: (e) => toast.error(e.message),
  });
  const { data: history = [] } = trpc.clientFeedback.historyFor.useQuery({ workforceAgentId: agent.id }, { enabled: showHistory });
  const changed = text.trim() !== (agent.entry?.feedback ?? "") || tone !== (agent.entry?.sentiment ?? "neutral");
  // Batch 56: the agent now works for another client — this client's note for the week is kept and shown, read only.
  if (agent.movedAway) return (
    <div className="px-4 py-3 space-y-1.5 bg-amber-50/50">
      <p className="text-sm font-medium truncate">{agent.fullName || agent.traineeCode} <span className="font-normal text-muted-foreground">· {agent.traineeCode}</span></p>
      <p className="text-[11px] text-amber-700">No longer on this client's agent list — the note written that week is kept here and cannot be changed.</p>
      <p className="text-sm whitespace-pre-wrap rounded-md border bg-background px-3 py-2">{agent.entry?.feedback}</p>
      <p className="text-[11px] text-muted-foreground"><span className={`rounded-full px-1.5 py-0.5 ${TONE_CLASS[agent.entry?.sentiment ?? "neutral"]}`}>{TONES.find(t => t.id === (agent.entry?.sentiment ?? "neutral"))?.label}</span>{agent.entry?.writtenByName ? ` · saved by ${agent.entry.writtenByName}` : ""}</p>
    </div>
  );
  return (
    <div className="px-4 py-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{agent.fullName || agent.traineeCode} <span className="font-normal text-muted-foreground">· {agent.traineeCode}{agent.jobTitle ? ` · ${agent.jobTitle}` : agent.campaignName ? ` · ${agent.campaignName}` : ""}</span></p>
          {agent.agentStatus !== "active" && <p className="text-[11px] text-amber-700">{agent.agentStatus} — shown because this week has an entry</p>}
        </div>
        <div className="flex items-center gap-1.5">
          {TONES.map(t => (
            <button key={t.id} type="button" aria-pressed={tone === t.id} onClick={() => setTone(t.id)} className={`text-[11px] px-2 py-0.5 rounded-full border ${tone === t.id ? TONE_CLASS[t.id] + " border-transparent font-semibold" : "hover:bg-muted"}`}>{t.label}</button>
          ))}
        </div>
      </div>
      <textarea aria-label={`Client feedback for ${agent.fullName || agent.traineeCode}`} rows={2} maxLength={5000} className="w-full border rounded-md px-3 py-2 text-sm bg-background"
        placeholder="What the client said about this agent this week" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={!changed || save.isPending} onClick={() => save.mutate({ clientId, workforceAgentId: agent.id, weekOf, sentiment: tone, feedback: text.trim() })}>
          {save.isPending ? "Saving…" : agent.entry && !text.trim() ? "Remove" : "Save"}
        </Button>
        <button type="button" className="text-xs text-primary hover:underline" onClick={() => setShowHistory(v => !v)}>{showHistory ? "Hide earlier weeks" : "Earlier weeks"}</button>
        {agent.entry?.writtenByName && <span className="text-[11px] text-muted-foreground">Last saved by {agent.entry.writtenByName}</span>}
      </div>
      {showHistory && (
        <div className="rounded-lg bg-muted/40 p-2 space-y-1.5 max-h-56 overflow-y-auto">
          {history.length === 0 && <p className="text-xs text-muted-foreground">No earlier weeks.</p>}
          {history.map(h => (
            <div key={h.id} className="text-xs">
              <span className="font-medium">Week of {pretty(h.weekOf)}</span> <span className={`rounded-full px-1.5 py-0.5 ${TONE_CLASS[h.sentiment as Sentiment]}`}>{TONES.find(t => t.id === h.sentiment)?.label}</span>
              <p className="whitespace-pre-wrap mt-0.5">{h.feedback}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function ClientFeedback() {
  const { data: clients = [] } = trpc.clients.list.useQuery();
  const list = clients as Array<{ id: number; name: string; isActive?: boolean | null }>;
  const [clientId, setClientId] = useState<number | null>(null);
  const [weekOf, setWeekOf] = useState(() => mondayOf(todayKey()));
  // Quantum is where this started — open on it when it exists.
  useEffect(() => {
    if (clientId != null || list.length === 0) return;
    setClientId((list.find(c => /quantum/i.test(c.name)) ?? list[0])!.id);
  }, [list, clientId]);
  const { data, isLoading, isError, refetch } = trpc.clientFeedback.week.useQuery({ clientId: clientId ?? 0, weekOf }, { enabled: clientId != null });
  const written = useMemo(() => (data?.agents ?? []).filter(a => a.entry).length, [data]);

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Client Feedback</h1>
        <p className="text-muted-foreground text-sm mt-1">What the client said about each agent in the weekly meeting. One note per agent per week. Each agent sees their own notes in the agent portal.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="Client" className="h-9 rounded-md border border-input bg-background px-3 text-sm" value={clientId ?? ""} onChange={(e) => setClientId(e.target.value ? Number(e.target.value) : null)}>
          {list.length === 0 && <option value="">No clients</option>}
          {list.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="sm" aria-label="Previous week" onClick={() => setWeekOf(w => shift(w, -1))}>‹</Button>
          <span className="text-sm font-medium px-2 whitespace-nowrap">Week of {pretty(weekOf)}</span>
          <Button variant="outline" size="sm" aria-label="Next week" disabled={weekOf >= mondayOf(todayKey())} onClick={() => setWeekOf(w => shift(w, 1))}>›</Button>
          <Button variant="ghost" size="sm" onClick={() => setWeekOf(mondayOf(todayKey()))}>This week</Button>
        </div>
        {data && <span className="text-sm text-muted-foreground">{written} of {data.agents.length} agents have a note</span>}
      </div>
      {isLoading && clientId != null && <p className="text-sm text-muted-foreground">Loading…</p>}
      {isError && <div role="alert" className="space-y-2"><p className="text-sm text-red-600">The feedback could not be loaded.</p><Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button></div>}
      {data && data.agents.length === 0 && <p className="text-sm text-muted-foreground">This client has no active agents.</p>}
      {data && data.agents.length > 0 && clientId != null && (
        <Card><CardContent className="p-0 divide-y">
          {data.agents.map(a => <AgentRow key={`${a.id}-${data.weekOf}`} clientId={clientId} weekOf={data.weekOf} agent={a as never} />)}
        </CardContent></Card>
      )}
    </div>
  );
}
