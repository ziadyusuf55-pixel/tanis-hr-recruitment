import { canDo, whoCan } from "@/lib/access";
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

type Person = { traineeCode: string; fullName: string | null; alias: string | null; crdts: string | null; teamLeader: string | null; shiftHours: string | null; why?: string };

/**
 * Batch 63 (owner request 7 Dec 2026): "the plan says 20, the dialer shows 19 — who is missing?"
 * Paste what the dialer shows for logged-in agents; the Hub compares the dialer numbers with who is scheduled today.
 * Nothing is saved, and nobody's attendance or pay is touched.
 */
export function DialerCheckPanel() {
  const [pasted, setPasted] = useState("");
  const [date, setDate] = useState("");
  const run = trpc.dialerCheck.run.useMutation();
  const r = run.data;
  const name = (p: Person) => `${p.fullName ?? p.traineeCode}${p.alias ? ` (${p.alias})` : ""}`;
  const List = ({ title, people, tone, empty }: { title: string; people: Person[]; tone: "red" | "amber" | "green" | "grey"; empty?: string }) => {
    const colour = { red: "border-red-300 bg-red-50 text-red-900", amber: "border-amber-300 bg-amber-50 text-amber-900", green: "border-emerald-300 bg-emerald-50 text-emerald-900", grey: "border-border bg-muted/30" }[tone];
    if (people.length === 0 && !empty) return null;
    return (
      <div className={`rounded-lg border p-3 ${colour}`}>
        <p className="text-sm font-semibold">{title} — {people.length}</p>
        {people.length === 0 ? <p className="text-xs mt-1">{empty}</p> : (
          <ul className="mt-1 space-y-0.5 text-xs">
            {people.map(p => <li key={p.traineeCode}>{name(p)} · dialer {p.crdts ?? "—"}{p.shiftHours ? ` · ${p.shiftHours}` : ""}{p.teamLeader ? ` · TL ${p.teamLeader}` : ""}{p.why ? ` — ${p.why}` : ""}</li>)}
          </ul>
        )}
      </div>
    );
  };
  return (
    <Card data-testid="dialer-check"><CardContent className="p-4 space-y-3">
      <div>
        <p className="text-sm font-semibold">Who is missing from the dialer?</p>
        <p className="text-xs text-muted-foreground">Copy the list of logged-in agents from the dialer (any report that shows their user numbers) and paste it here. The Hub compares it with who is scheduled to work that day. Nothing is saved.</p>
      </div>
      <textarea aria-label="Pasted dialer list" className="w-full min-h-[120px] rounded-md border bg-background p-2 text-xs font-mono" placeholder="Paste the dialer's logged-in list here…" value={pasted} onChange={e => setPasted(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-muted-foreground">Day (empty = today, US Eastern)</label>
        <input aria-label="Day" type="date" className="h-8 rounded-md border px-2 text-xs bg-background" value={date} onChange={e => setDate(e.target.value)} />
        <Button title={whoCan("dialerCheck.run")} size="sm" disabled={!canDo("dialerCheck.run") || !pasted.trim() || run.isPending} onClick={() => run.mutate({ pasted, date: date || undefined })}>{run.isPending ? "Checking…" : "Check"}</Button>
        {r && <Button size="sm" variant="outline" onClick={() => { run.reset(); setPasted(""); }}>Clear</Button>}
      </div>
      {run.error && <p role="alert" className="text-xs rounded-md border border-red-300 bg-red-50 px-2 py-1.5 text-red-900">{run.error.message}</p>}
      {r && (
        <div className="space-y-2">
          <p className="text-sm"><b>{r.date}</b>{r.scope.teamLeader ? ` · team of ${r.scope.teamLeader}` : ""} — expected on the dialer <b>{r.expected}</b>, logged in <b>{r.present.length}</b>, missing <b>{r.missing.length}</b>. ({r.numbersRead} numbers read from what you pasted.){r.notOnDialer > 0 ? ` ${r.notOnDialer} employee(s) of clients that do not use the dialer are left out.` : ""}</p>
          {r.warnings.map((w, i) => <p key={i} role="alert" className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">{w}</p>)}
          <List title="Missing — scheduled today but not on the dialer" people={r.missing} tone="red" empty="Nobody. Everyone who is scheduled is logged in." />
          <List title="On the dialer although off or on leave today" people={r.unexpected} tone="amber" />
          <List title="Number of someone who has left is logged in" people={r.formerLoggedIn} tone="amber" />
          <List title="Scheduled but no dialer number in the Hub (cannot be checked)" people={r.noNumber} tone="amber" />
          {r.unknownNumbers.length > 0 && <p className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">Numbers in the paste that belong to nobody{r.scope.teamLeader ? " in your team" : ""} in the Hub: {r.unknownNumbers.slice(0, 60).join(", ")}{r.unknownNumbers.length > 60 ? " …" : ""}. Some may be other numbers from the report (extensions, counts), not agents.</p>}
          <List title="On approved leave (accounted for)" people={r.onLeave} tone="grey" />
          <List title="Present" people={r.present} tone="green" />
        </div>
      )}
    </CardContent></Card>
  );
}
