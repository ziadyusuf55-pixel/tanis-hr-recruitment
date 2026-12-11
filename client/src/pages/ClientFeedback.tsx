/**
 * Batch 47 (owner decision 25 Nov 2026) — Client Feedback: what the client said about each agent in the weekly
 * meeting. Pick the client and the week, write a note per agent. Each agent reads their own in the portal.
 */
import { canDo, whoCan } from "@/lib/access";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import * as XLSX from "xlsx";
import { FEEDBACK_SECTIONS, composeFeedback, feedbackFormatProblem, parseFeedback, type FeedbackParts } from "@shared/feedbackFormat";
import { isPolicyClient } from "@shared/quantumPolicy";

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

/** Renders a stored note: the three constructive parts when it has them, plain text otherwise. */
function FeedbackText({ text }: { text: string | null | undefined }) {
  const parts = parseFeedback(text);
  if (!parts.structured) return <p className="whitespace-pre-wrap">{text}</p>;
  return <>{FEEDBACK_SECTIONS.filter(s => parts[s.key]).map(s => (
    <div key={s.key} className="mt-1"><p className="text-[11px] font-semibold text-muted-foreground">{s.heading}</p><p className="whitespace-pre-wrap">{parts[s.key]}</p></div>
  ))}</>;
}

function AgentRow({ clientId, weekOf, agent, structured }: {
  clientId: number; weekOf: string; structured: boolean;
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
  // Batch 59: constructive format (Quantum) — three boxes that are stored as one note with headings.
  const parts = parseFeedback(text);
  const setPart = (key: keyof FeedbackParts, value: string) => setText(composeFeedback({ ...parts, [key]: value }) || "");
  const formatProblem = structured && text.trim() ? feedbackFormatProblem(parts) : null;
  // Batch 56: the agent now works for another client — this client's note for the week is kept and shown, read only.
  if (agent.movedAway) return (
    <div className="px-4 py-3 space-y-1.5 bg-amber-50/50">
      <p className="text-sm font-medium truncate">{agent.fullName || agent.traineeCode} <span className="font-normal text-muted-foreground">· {agent.traineeCode}</span></p>
      <p className="text-[11px] text-amber-700">No longer on this client's agent list — the note written that week is kept here and cannot be changed.</p>
      <div className="text-sm rounded-md border bg-background px-3 py-2"><FeedbackText text={agent.entry?.feedback} /></div>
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
      {structured ? (
        <div className="grid gap-2 lg:grid-cols-3">
          {FEEDBACK_SECTIONS.map(sec => (
            <label key={sec.key} className="block">
              <span className="text-[11px] font-semibold text-muted-foreground">{sec.heading}</span>
              <StructuredBox label={`${sec.heading} for ${agent.fullName || agent.traineeCode}`} value={parts[sec.key]} onChange={(v) => setPart(sec.key, v)} />
            </label>
          ))}
        </div>
      ) : (
      <textarea aria-label={`Client feedback for ${agent.fullName || agent.traineeCode}`} rows={2} maxLength={5000} className="w-full border rounded-md px-3 py-2 text-sm bg-background"
        placeholder="What the client said about this agent this week" value={text} onChange={(e) => setText(e.target.value)} />
      )}
      {formatProblem && <p role="alert" className="text-xs text-amber-800">{formatProblem}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button title={whoCan("clientFeedback.save")} size="sm" disabled={!canDo("clientFeedback.save") || !changed || save.isPending || !!formatProblem} onClick={() => save.mutate({ clientId, workforceAgentId: agent.id, weekOf, sentiment: tone, feedback: text.trim() })}>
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
              <div className="mt-0.5"><FeedbackText text={h.feedback} /></div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** One box of the constructive format. It keeps its own text while typing, so a trailing space or new line is not lost. */
function StructuredBox({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { if (value.trim() !== draft.trim()) setDraft(value); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return <textarea aria-label={label} rows={3} maxLength={2000} className="w-full border rounded-md px-3 py-2 text-sm bg-background mt-0.5" value={draft}
    onChange={(e) => { setDraft(e.target.value); onChange(e.target.value); }} />;
}

const TONE_LETTER: Record<Sentiment, string> = { positive: "P", neutral: "N", needs_improvement: "I" };
/** Batch 59: insights over the saved notes — weekly tone counts, each agent week by week, and who needs attention. */
function FeedbackInsights({ clientId, upTo }: { clientId: number; upTo: string }) {
  const [weeks, setWeeks] = useState(8);
  const { data, isLoading, isError } = trpc.clientFeedback.insights.useQuery({ clientId, weeks, upTo });
  if (isError) return <p role="alert" className="text-sm text-red-600">The insights could not be loaded.</p>;
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">Loading insights…</p>;
  const short = (w: string) => new Date(`${w}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <div className="space-y-4" data-testid="feedback-insights">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="font-semibold">Insights</span>
        <select aria-label="How many weeks" className="h-8 rounded-md border bg-background px-2 text-xs" value={weeks} onChange={e => setWeeks(Number(e.target.value))}>
          {[4, 8, 12, 26].map(n => <option key={n} value={n}>Last {n} weeks</option>)}
        </select>
        <span className="text-xs text-muted-foreground">up to the week of {pretty(upTo)} · {data.attention} agent(s) need attention</span>
      </div>
      <div className="rounded-lg border overflow-x-auto">
        <table className="w-full text-xs tabular-nums">
          <thead><tr className="border-b text-muted-foreground"><th className="text-left p-2 font-medium">Week of</th><th className="text-right p-2 font-medium">Positive</th><th className="text-right p-2 font-medium">Neutral</th><th className="text-right p-2 font-medium">Needs improvement</th><th className="text-right p-2 font-medium">Notes</th><th className="text-right p-2 font-medium">Agents with no note</th></tr></thead>
          <tbody>{[...data.perWeek].reverse().map(w => (
            <tr key={w.weekOf} className="border-b last:border-0"><td className="p-2">{pretty(w.weekOf)}</td><td className="p-2 text-right text-emerald-700">{w.positive}</td><td className="p-2 text-right">{w.neutral}</td><td className="p-2 text-right text-amber-700">{w.needsImprovement}</td><td className="p-2 text-right font-semibold">{w.total}</td><td className={`p-2 text-right ${w.missing ? "text-amber-700" : ""}`}>{w.missing}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <div className="rounded-lg border overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr className="border-b text-muted-foreground"><th className="text-left p-2 font-medium">Agent</th>{data.weeks.map(w => <th key={w} className="p-1 font-medium text-center whitespace-nowrap">{short(w)}</th>)}<th className="text-left p-2 font-medium">Trend</th><th className="text-left p-2 font-medium">Needs attention</th><th className="text-left p-2 font-medium">Latest areas of improvement</th></tr></thead>
          <tbody>{data.people.map(p => (
            <tr key={p.id} className="border-b last:border-0 align-top">
              <td className="p-2 whitespace-nowrap">{p.fullName ?? p.traineeCode}<span className="text-muted-foreground"> · {p.traineeCode}</span>{!p.active && <span className="text-amber-700"> · not on the list now</span>}</td>
              {p.tones.map((tone, i) => (
                <td key={i} className="p-1 text-center">{tone
                  ? <span title={TONES.find(t => t.id === tone)?.label} className={`inline-block w-5 rounded text-[10px] font-semibold ${TONE_CLASS[tone as Sentiment]}`}>{TONE_LETTER[tone as Sentiment]}</span>
                  : <span className="text-muted-foreground">–</span>}</td>
              ))}
              <td className="p-2 whitespace-nowrap">{p.trend === "up" ? "▲ better" : p.trend === "down" ? "▼ lower" : p.trend === "same" ? "= same" : "—"}</td>
              <td className="p-2">{p.flags.length === 0 ? <span className="text-muted-foreground">—</span> : p.flags.map((f, i) => <p key={i} className="text-amber-800">{f}</p>)}</td>
              <td className="p-2 whitespace-pre-wrap min-w-[14rem]">{p.latest?.improvements || <span className="text-muted-foreground">—</span>}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">P = Positive, N = Neutral, I = Needs improvement, – = no note that week. "Agents with no note" counts agents on the client's list today who had already started that week.</p>
    </div>
  );
}

type ImportRow = { traineeCode: string; sentiment: Sentiment; overview: string; strengths: string; improvements: string; toneUnknown?: string };
/** Reads the feedback file: first tab, one line per agent. Column names are matched loosely. */
export function readFeedbackRows(sheetRows: Array<Record<string, unknown>>): ImportRow[] {
  const norm = (k: string) => k.toLowerCase().replace(/[^a-z]/g, "");
  const pick = (r: Record<string, unknown>, ...names: string[]) => {
    const key = Object.keys(r).find(k => names.includes(norm(k)));
    return key ? String(r[key] ?? "").trim() : "";
  };
  const toneOf = (t: string): Sentiment | null => (/improve|negative|concern/i.test(t) ? "needs_improvement" : /positive/i.test(t) ? "positive" : /neutral/i.test(t) ? "neutral" : null);
  return sheetRows.map(r => {
    const typed = pick(r, "tone", "sentiment", "rating");
    return { ...rowOf(r), sentiment: toneOf(typed) ?? "neutral", ...(toneOf(typed) === null ? { toneUnknown: typed || "(empty)" } : {}) };
  }).filter(r => r.traineeCode || r.overview || r.strengths || r.improvements);
  function rowOf(r: Record<string, unknown>) { return {
    traineeCode: pick(r, "code", "staffcode", "employeecode", "traineecode", "id"),
    overview: pick(r, "overview"),
    strengths: pick(r, "areasofstrength", "areaofstrength", "strengths", "strength"),
    improvements: pick(r, "areasofimprovement", "areaofimprovement", "areasforimprovement", "improvements", "improvement"),
  }; }
}

function ImportWeek({ clientId, weekOf }: { clientId: number; weekOf: string }) {
  const utils = trpc.useUtils();
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [result, setResult] = useState<{ saved: number; skipped: Array<{ traineeCode: string; why: string }> } | null>(null);
  const load = trpc.clientFeedback.importWeek.useMutation({
    onSuccess: (res) => { setResult(res); setRows(null); utils.clientFeedback.week.invalidate(); toast.success(`${res.saved} note(s) saved`); },
    onError: (e) => toast.error(e.message, { duration: Infinity, closeButton: true }),
  });
  return (
    <div className="rounded-lg border p-3 space-y-2 text-xs" data-testid="feedback-import">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-semibold text-sm">Load the week of {pretty(weekOf)} from Excel</span>
        <input type="file" accept=".xlsx,.xls,.csv" aria-label="Feedback file" className="text-xs" onChange={async (e) => {
          const file = e.target.files?.[0]; e.target.value = "";
          if (!file) return;
          try {
            const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
            setRows(readFeedbackRows(XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]!]!, { defval: "" })));
            setResult(null);
          } catch { toast.error("That file could not be read."); }
        }} />
      </div>
      <p className="text-muted-foreground">Or type each agent's feedback in the boxes below and press Save. File: first tab, one line per agent. Columns: <b>Code</b>, <b>Tone</b> (Positive / Neutral / Needs improvement), <b>Overview</b>, <b>Areas of strength</b>, <b>Areas of improvement</b>.</p>
      {rows && (
        <div className="space-y-2">
          <p>{rows.length} line(s) read for the week of {pretty(weekOf)}: {rows.slice(0, 12).map(r => r.traineeCode || "?").join(", ")}{rows.length > 12 ? " …" : ""}</p>
          {rows.some(r => r.toneUnknown) && <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">Tone not recognised on {rows.filter(r => r.toneUnknown).length} line(s) ({rows.filter(r => r.toneUnknown).slice(0, 6).map(r => `${r.traineeCode || "?"}: "${r.toneUnknown}"`).join(", ")}). They will be saved as Neutral — write Positive, Neutral or Needs improvement to change that.</p>}
          {rows.length === 0 && <p role="alert" className="text-amber-800">No lines were found. Check the first tab has the columns Code, Tone, Overview, Areas of strength, Areas of improvement.</p>}
          <div className="flex gap-2">
            <Button title={whoCan("clientFeedback.importWeek")} size="sm" disabled={!canDo("clientFeedback.importWeek") || rows.length === 0 || load.isPending} onClick={() => { if (window.confirm(`Save ${rows.length} feedback note(s) for the week of ${pretty(weekOf)}? A note already written for the same agent and week is replaced.`)) load.mutate({ clientId, weekOf, rows: rows.map(({ toneUnknown: _t, ...r }) => r) }); }}>{load.isPending ? "Saving…" : `Save ${rows.length} note(s)`}</Button>
            <Button size="sm" variant="outline" onClick={() => setRows(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {result && result.skipped.length > 0 && (
        <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900 space-y-0.5">
          <p className="font-semibold">{result.skipped.length} line(s) were NOT saved:</p>
          {result.skipped.map((s, i) => <p key={i}>{s.traineeCode || "(no code)"} — {s.why}</p>)}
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
  // Batch 59: Quantum feedback is constructive — Overview, Areas of strength, Areas of improvement.
  const structured = isPolicyClient(list.find(c => c.id === clientId)?.name);
  const [view, setView] = useState<"week" | "insights">("week");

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
          {/* Batch 59: go straight to any past week (for loading older feedback) */}
          <input type="date" aria-label="Go to the week containing this date" className="h-8 rounded-md border bg-background px-2 text-xs" max={todayKey()} value={weekOf}
            onChange={(e) => { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && e.target.value <= todayKey()) setWeekOf(mondayOf(e.target.value)); }} />
        </div>
        <div className="flex items-center gap-1" role="tablist" aria-label="View">
          {(["week", "insights"] as const).map(v => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} className={`text-xs px-3 py-1.5 rounded-md border ${view === v ? "bg-foreground text-background border-transparent font-semibold" : "hover:bg-muted"}`}>{v === "week" ? "Write / load" : "Insights"}</button>
          ))}
        </div>
        {data && <span className="text-sm text-muted-foreground">{written} of {data.agents.length} agents have a note</span>}
      </div>
      {view === "insights" && clientId != null && <FeedbackInsights clientId={clientId} upTo={weekOf} />}
      {view === "week" && (<>
      {structured && clientId != null && <ImportWeek clientId={clientId} weekOf={weekOf} />}
      {isLoading && clientId != null && <p className="text-sm text-muted-foreground">Loading…</p>}
      {isError && <div role="alert" className="space-y-2"><p className="text-sm text-red-600">The feedback could not be loaded.</p><Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button></div>}
      {data && data.agents.length === 0 && <p className="text-sm text-muted-foreground">This client has no active agents.</p>}
      {data && data.agents.length > 0 && clientId != null && (
        <Card><CardContent className="p-0 divide-y">
          {data.agents.map(a => <AgentRow key={`${a.id}-${data.weekOf}`} clientId={clientId} weekOf={data.weekOf} agent={a as never} structured={structured} />)}
        </CardContent></Card>
      )}
      </>)}
    </div>
  );
}
