import { useState } from "react";
import { ChevronDown, ChevronRight, Download, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getErrorMessage } from "@/lib/errorMessage";
import { canDo, whoCan } from "@/lib/access";
import { toCsv } from "@/lib/paymentCsv";

/**
 * Batch 73 (owner rule 16 Dec 2026): the client reuses dialer numbers, but the people are independent. This shows
 * every record still filed under a bare number that belongs to someone who held it before — and lets the owner move
 * them to their owners. Opening it changes nothing.
 */
export function ReusedNumbersCheck() {
  const [open, setOpen] = useState(false);
  const check = trpc.crdtsArchive.independenceCheck.useQuery(undefined, { enabled: open, refetchOnWindowFocus: false });
  const utils = trpc.useUtils();
  const fix = trpc.crdtsArchive.independenceFix.useMutation({
    onSuccess: (out) => {
      const moved = out.found.reduce((n, r) => n + r.moved, 0);
      const clashes = out.found.reduce((n, r) => n + r.clashes, 0);
      const aside = out.found.reduce((n, r) => n + r.aside, 0);
      const tied = out.found.reduce((n, r) => n + r.tied, 0);
      const differs = out.found.reduce((n, r) => n + r.differs, 0);
      const review = out.found.reduce((n, r) => n + r.review, 0);
      // Batch 77 (finding 6): the notice says everything that happened — a tie-only run is not "nothing".
      const did = [moved ? `${moved} moved to the people they belong to` : "", aside ? `${aside} exact cop${aside === 1 ? "y" : "ies"} set aside` : "", differs ? `${differs} set aside with DIFFERENT figures` : "", tied ? `${tied} tied to their owner (not moved)` : ""].filter(Boolean);
      toast.success(did.length ? `Done in ${out.found.length} number(s): ${did.join("; ")}. Nothing was deleted.${out.skipped.length ? ` ${out.skipped.length} number(s) were skipped — see the warnings.` : ""}` : `Nothing was changed${out.skipped.length ? ` — ${out.skipped.length} number(s) were skipped, see the warnings` : ""}.`, { duration: 15000 });
      if (differs) toast.warning(`${differs} record(s) were set aside although their figures are NOT the same as the record the owner keeps. One of the two may be the corrected total — open "Set-aside records" below and download the differences.`, { duration: Infinity, closeButton: true });
      if (review) toast.warning(`${review} commission record(s) were left exactly as they are for Finance: no readable earning month on a reused number, or tied to one person while the earning month names another.`, { duration: Infinity, closeButton: true });
      for (const s of out.skipped) toast.warning(`CRDTS ${s.number} was NOT changed: ${s.why}.`, { duration: Infinity, closeButton: true });
      if (clashes) toast.warning(`${clashes} record(s) could not be moved because the owner already has a record for the same period. They are listed below — sort them by hand.`, { duration: Infinity, closeButton: true });
      utils.crdtsArchive.independenceCheck.invalidate();
    },
    onError: (e) => toast.error(getErrorMessage(e, "Nothing was changed.")),
  });
  // Batch 75 (R1): the first day the present holder really used the number can be corrected here.
  const [since, setSince] = useState<Record<string, string>>({});
  const usedSince = trpc.crdtsArchive.setUsedSince.useMutation({
    onSuccess: (out, sent) => {
      toast.success(`First day of use for CRDTS ${sent.number} set to ${out.after}${out.before ? ` (was ${out.before})` : ""}. Nothing was moved — the list below is refreshed; review it and apply.`);
      utils.crdtsArchive.independenceCheck.invalidate();
    },
    onError: (e) => toast.error(getErrorMessage(e, "Nothing was changed.")),
  });
  // Batch 77 (finding 6): the records already set aside, compared with the ones their owners keep. Runs on demand.
  const [compare, setCompare] = useState(false);
  const aside = trpc.crdtsArchive.setAsideReview.useQuery(undefined, { enabled: open && compare, refetchOnWindowFocus: false });
  const downloadDifferences = () => {
    const rows: unknown[][] = [["Table", "Set-aside label", "Owner's label", "Period", "Field", "Owner's kept value", "Set-aside value"]];
    for (const d of aside.data?.differences ?? []) for (const f of d.fields) rows.push([d.table, d.label, d.owner, d.period ?? "", f.field, f.kept, f.setAside]);
    const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `set-aside-differences-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const found = check.data?.found ?? [];
  const ready = found.filter(r => !r.failed && (r.moved > 0 || r.tied > 0 || r.aside > 0 || r.differs > 0));
  const total = (k: "moved" | "tied" | "aside" | "clashes" | "unowned" | "differs" | "review") => found.reduce((n, r) => n + (r.failed ? 0 : r[k]), 0);
  const toApply = total("moved") + total("tied") + total("aside") + total("differs");
  // Batch 76: one line per number; the detail opens on demand. The live list was 16 numbers in a 170-pixel box.
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const download = () => {
    const rows: unknown[][] = [["Number", "Holder", "Code", "From", "To", "Start taken from", "Table", "To move", "To tie to owner", "Second copies to set aside", "Cannot be moved", "Cover a hand-over", "Belong to nobody (whole number)", "Moves go to"]];
    for (const r of found) {
      const who = (r.times ?? []).map(h => [r.number, h.name, h.traineeCode, h.from ?? "start", h.to ?? "today", h.from ? (h.givenRecorded ? "day entered in Hub" : "join date / day after previous holder") : "", "", "", "", "", "", "", "", ""]);
      const lines = r.tables.filter(x => x.moved || x.tied || x.clashes || x.twoPeople || x.aside).map(x => [r.number, "", "", "", "", "", x.name, x.moved, x.tied, x.aside, x.clashes, x.twoPeople, r.unowned, Object.entries(r.to).map(([w, n]) => `${w}: ${n}`).join("; ")]);
      rows.push(...who, ...(r.failed ? [[r.number, "COULD NOT BE CHECKED", "", "", "", "", r.failed, "", "", "", "", "", "", ""]] : lines));
    }
    const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `reused-numbers-check-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const Tile = ({ n, label, tone }: { n: number; label: string; tone: string }) => (
    <div className={`rounded-md border p-2 ${tone}`}><div className="text-xl font-semibold leading-none">{n}</div><div className="mt-1 text-xs">{label}</div></div>
  );

  return (
    <>
      <Button size="sm" variant="outline" className="gap-1.5" title={whoCan("crdtsArchive.independenceCheck")} disabled={!canDo("crdtsArchive.independenceCheck")} onClick={() => setOpen(true)}>
        <ShieldCheck className="h-3.5 w-3.5" /> Reused numbers check
      </Button>
      <Dialog open={open} onOpenChange={o => { if (!fix.isPending) setOpen(o); }}>
        <DialogContent className="flex max-h-[90vh] w-[96vw] max-w-5xl flex-col sm:max-w-5xl">
          <DialogHeader><DialogTitle>Reused dialer numbers — is anyone carrying someone else's records?</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            The client reuses dialer numbers. In the Hub each person is separate: a record belongs to whoever held the number on that record's own date. Opening this changes nothing.
          </p>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            {check.isLoading ? (
              <div className="flex items-center gap-2 py-8 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Checking every reused number… this can take up to a minute. Nothing is being changed.</div>
            ) : check.error ? (
              <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">{getErrorMessage(check.error, "The check could not run.")} This is not the same as "nothing found".</div>
            ) : found.length === 0 ? (
              <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">
                Checked {check.data?.checked ?? 0} numbers. Nobody is carrying an earlier holder's records.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <Tile n={found.length} label={`number(s) with something to sort, of ${check.data?.checked ?? 0} checked`} tone="bg-muted/40" />
                  <Tile n={total("moved")} label="records to move to the person who held the number then" tone="border-amber-300 bg-amber-50 text-amber-900" />
                  <Tile n={total("aside")} label="second copies to set aside (the owner already has that day) — nothing deleted" tone="border-amber-300 bg-amber-50 text-amber-900" />
                  <Tile n={total("tied")} label="records only tied to their owner (stay where they are)" tone="bg-muted/40" />
                  <Tile n={total("unowned")} label="belong to nobody (between two people, or a shared period)" tone="bg-muted/40" />
                </div>
                {total("differs") > 0 && <div className="rounded-md border border-amber-400 bg-amber-50 p-2 text-sm text-amber-900">{total("differs")} record(s) clash with a record their owner already has for the same day, and the FIGURES ARE NOT THE SAME. Applying sets them aside too (no employee sees them, nothing is deleted), under a separate "differs" label so they can be compared afterwards — one of the two may be the corrected total.</div>}
                {total("review") > 0 && <div className="rounded-md border border-amber-400 bg-amber-50 p-2 text-sm text-amber-900">{total("review")} commission record(s) need Finance and are NOT changed by applying: they have no readable earning month on a reused number, or they are tied to one person while the earning month names another. The Hub never decides a commission from its payment month.</div>}
                {total("clashes") > 0 && <div className="rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900">{total("clashes")} record(s) could neither be moved nor set aside. They stay where they are — tell the owner.</div>}
                <div className="flex items-center justify-between">
                  <div className="text-xs text-muted-foreground">Press a number to see who held it when, and what happens table by table.</div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpenRows(Object.fromEntries(found.map(r => [r.number, !found.every(x => openRows[x.number])])))}>{found.every(x => openRows[x.number]) ? "Close all" : "Open all"}</Button>
                    <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={download}><Download className="h-3 w-3" /> Download this list</Button>
                  </div>
                </div>
                <div className="space-y-2">
                  {found.map(r => {
                    const isOpen = !!openRows[r.number];
                    const now = (r.times ?? []).find(h => h.current);
                    return (
                      <div key={r.number} className={`rounded-md border ${r.failed ? "border-red-300" : ""}`}>
                        <button type="button" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 p-2.5 text-left text-sm hover:bg-muted/40" onClick={() => setOpenRows(s => ({ ...s, [r.number]: !isOpen }))} aria-expanded={isOpen}>
                          {isOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                          <span className="font-mono font-semibold">{r.number}</span>
                          <span className="text-muted-foreground">{now ? `now: ${now.name} (${now.traineeCode})` : "nobody holds it now"} · {(r.times ?? []).length} holder(s)</span>
                          <span className="ml-auto flex flex-wrap gap-1.5 text-xs">
                            {r.failed && <span className="rounded bg-red-100 px-1.5 py-0.5 font-medium text-red-900">could not be checked</span>}
                            {r.moved > 0 && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900">{r.moved} to move</span>}
                            {r.aside > 0 && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900">{r.aside} copies to set aside</span>}
                            {r.differs > 0 && <span className="rounded bg-amber-200 px-1.5 py-0.5 font-medium text-amber-950">{r.differs} differ</span>}
                            {r.review > 0 && <span className="rounded bg-amber-200 px-1.5 py-0.5 font-medium text-amber-950">{r.review} commission for Finance</span>}
                            {r.tied > 0 && <span className="rounded bg-muted px-1.5 py-0.5">{r.tied} to tie</span>}
                            {r.unowned > 0 && <span className="rounded bg-muted px-1.5 py-0.5">{r.unowned} nobody's</span>}
                            {r.clashes > 0 && <span className="rounded bg-red-100 px-1.5 py-0.5 text-red-900">{r.clashes} stuck</span>}
                          </span>
                        </button>
                        {isOpen && (
                          <div className="grid gap-3 border-t p-3 text-sm md:grid-cols-2">
                            {r.failed && <div className="font-medium text-red-800 md:col-span-2">COULD NOT BE CHECKED: {r.failed}. Nothing is known about this number — try again.</div>}
                            <div>
                              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Who held it, by the dates the Hub has</div>
                              <div className="space-y-1.5">
                                {(r.times ?? []).map(h => {
                                  const key = `${r.number}|${h.traineeCode}`;
                                  return (
                                    <div key={key + (h.to ?? "now")} className="rounded bg-muted/40 p-2">
                                      <div><span className="font-medium">{h.name}</span> <span className="text-muted-foreground">({h.traineeCode})</span></div>
                                      <div>{h.from ?? "from the start"} → {h.to ?? "today"}</div>
                                      {h.from && <div className="text-xs text-muted-foreground">Start taken from {h.givenRecorded ? "the day the number was entered in the Hub" : "the join date / the day after the previous holder (the day it was given was not recorded)"}.</div>}
                                      {h.current && (
                                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                          <span className="text-xs">Really used it from an earlier day?</span>
                                          <input type="date" aria-label={`First day ${h.name} used ${r.number}`} className="h-7 rounded border px-1.5 text-xs" value={since[key] ?? ""} onChange={e => setSince(s => ({ ...s, [key]: e.target.value }))} />
                                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" title={whoCan("crdtsArchive.setUsedSince")}
                                            disabled={!canDo("crdtsArchive.setUsedSince") || !since[key] || usedSince.isPending || fix.isPending}
                                            onClick={() => usedSince.mutate({ traineeCode: h.traineeCode, number: r.number, day: since[key]! })}>Set real first day</Button>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                            <div>
                              <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">What applying does</div>
                              <table className="w-full text-xs">
                                <thead><tr className="text-left text-muted-foreground"><th className="py-1 pr-2 font-normal">Records</th><th className="px-1 text-right font-normal">Move</th><th className="px-1 text-right font-normal">Set aside</th><th className="px-1 text-right font-normal">Differs</th><th className="px-1 text-right font-normal">Tie</th><th className="px-1 text-right font-normal">Finance</th><th className="px-1 text-right font-normal">Stuck</th></tr></thead>
                                <tbody>
                                  {r.tables.filter(x => x.moved || x.tied || x.clashes || x.twoPeople || x.aside || x.differs || x.review).map(x => (
                                    <tr key={x.name} className="border-t"><td className="py-1 pr-2">{x.name}{x.twoPeople ? ` (${x.twoPeople} cover a hand-over)` : ""}</td><td className="px-1 text-right">{x.moved || ""}</td><td className="px-1 text-right">{x.aside || ""}</td><td className="px-1 text-right">{x.differs || ""}</td><td className="px-1 text-right">{x.tied || ""}</td><td className="px-1 text-right">{x.review || ""}</td><td className="px-1 text-right text-red-800">{x.clashes || ""}</td></tr>
                                  ))}
                                </tbody>
                              </table>
                              {Object.keys(r.to).length > 0 && <div className="mt-2"><div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Moves go to</div>{Object.entries(r.to).map(([who, n]) => <div key={who}>{who}: {n}</div>)}</div>}
                              {r.aside > 0 && <div className="mt-2 text-xs text-amber-900">Set aside = a second copy of a day its owner already has. It is parked under a "copy" label that no employee sees. Nothing is deleted and no figure changes.</div>}
                              {r.unowned > 0 && <div className="mt-2 text-xs text-amber-900">{r.unowned} belong to nobody (dated between two people, or in a period two people share). No employee sees them. If the present holder really used the number earlier than shown, set the real first day; if a last working day is wrong, correct it and check again.</div>}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            {check.data && (
              <div className="space-y-2 text-sm">
                <div className="font-medium">Set-aside records — are they really copies?</div>
                {!compare ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-md border p-2">
                    <span className="text-muted-foreground">Compares every record that was set aside with the one its owner keeps for the same day. Changes nothing.</span>
                    <Button size="sm" variant="outline" className="h-7 text-xs" title={whoCan("crdtsArchive.setAsideReview")} disabled={!canDo("crdtsArchive.setAsideReview")} onClick={() => setCompare(true)}>Compare now</Button>
                  </div>
                ) : aside.isLoading ? (
                  <div className="flex items-center gap-2 rounded-md border p-2"><Loader2 className="h-4 w-4 animate-spin" /> Comparing…</div>
                ) : aside.error ? (
                  <div className="rounded-md border border-red-300 bg-red-50 p-2 text-red-900">{getErrorMessage(aside.error, "The comparison could not run.")}</div>
                ) : aside.data && (
                  <div className={`rounded-md border p-2 ${aside.data.different ? "border-amber-400 bg-amber-50 text-amber-900" : "border-emerald-300 bg-emerald-50 text-emerald-900"}`}>
                    <div><b>{aside.data.identical}</b> are exact copies of the record their owner keeps. <b>{aside.data.different}</b> have DIFFERENT figures. {aside.data.alone ? <><b>{aside.data.alone}</b> have no matching record under their owner any more.</> : null}</div>
                    {aside.data.tables.length > 0 && <div className="mt-1 text-xs">{aside.data.tables.map(x => `${x.name}: ${x.identical} identical, ${x.different} different${x.alone ? `, ${x.alone} alone` : ""}`).join(" · ")}</div>}
                    {aside.data.different > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-xs">Where figures differ, the owner's record is the one every screen shows. The set-aside one may be an older or a corrected total — Operations should compare them.</span>
                        <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={downloadDifferences}><Download className="h-3 w-3" /> Download the differences{aside.data.truncated ? " (first 500)" : ""}</Button>
                      </div>
                    )}
                  </div>
                )}
                <div className="font-medium">Staff codes (T-…)</div>
                {check.data.sharedCodes.length === 0 ? (
                  <div className="rounded-md border border-emerald-300 bg-emerald-50 p-2 text-emerald-900">No staff code is used by more than one person. A code is never issued twice, and a deleted person's code is retired.</div>
                ) : (
                  <div className="rounded-md border border-red-300 bg-red-50 p-2 text-red-900">
                    These codes are held by more than one person — tell the owner: {check.data.sharedCodes.map(x => `${x.code} (${x.people} people)`).join(", ")}
                  </div>
                )}
                {check.data.twice.length > 0 && (
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900">
                    <div>The same person may be entered more than once, so their history is split over two codes. Next time use <b>Rehire</b> on Former Agents instead of adding them again:</div>
                    <ul className="mt-1 list-disc pl-5">
                      {check.data.twice.map(t => <li key={t.name + t.records[0]?.code}>{t.name} — {t.records.map(r => `${r.code} (${r.status})`).join(", ")} · {t.why}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
          {toApply > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
              Applying files each record under the person who held the number on its date, and sets second copies aside. No amount is changed, nothing is deleted, salary rows are not moved (only tied to their owner), and each number is written to the audit log.
              Only what is listed here is applied: if a number's records changed since this list was made, that number is skipped and you are told. Only the owner or an admin can do it.
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" disabled={fix.isPending} onClick={() => setOpen(false)}>Close</Button>
            {toApply > 0 && (
              <Button size="sm" className="gap-1.5" title={whoCan("crdtsArchive.independenceFix")} disabled={!canDo("crdtsArchive.independenceFix") || fix.isPending}
                onClick={() => fix.mutate({ reviewed: ready.map(r => ({ number: r.number, version: r.version })) })}>
                {fix.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Apply exactly what is listed ({toApply} record(s) in {ready.length} number(s))
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
