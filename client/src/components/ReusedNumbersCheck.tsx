import { useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getErrorMessage } from "@/lib/errorMessage";
import { canDo, whoCan } from "@/lib/access";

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
      toast.success(moved ? `${moved} record(s) moved to the people they belong to.` : "Nothing needed moving.");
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
  const found = check.data?.found ?? [];
  const ready = found.filter(r => !r.failed && (r.moved > 0 || r.tied > 0));
  const toMove = ready.reduce((n, r) => n + r.moved + r.tied, 0);

  return (
    <>
      <Button size="sm" variant="outline" className="gap-1.5" title={whoCan("crdtsArchive.independenceCheck")} disabled={!canDo("crdtsArchive.independenceCheck")} onClick={() => setOpen(true)}>
        <ShieldCheck className="h-3.5 w-3.5" /> Reused numbers check
      </Button>
      <Dialog open={open} onOpenChange={o => { if (!fix.isPending) setOpen(o); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Reused dialer numbers — is anyone carrying someone else's records?</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            The client reuses dialer numbers. In the Hub each person is separate: a record belongs to whoever held the number on that record's own date.
            This list shows records still filed under a number that belong to an earlier holder. Opening this changes nothing.
          </p>
          {check.isLoading ? (
            <div className="flex items-center gap-2 text-sm py-6"><Loader2 className="h-4 w-4 animate-spin" /> Checking every number…</div>
          ) : check.error ? (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">{getErrorMessage(check.error, "The check could not run.")} This is not the same as "nothing found".</div>
          ) : found.length === 0 ? (
            <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">
              Checked {check.data?.checked ?? 0} numbers. Nobody is carrying an earlier holder's records.
            </div>
          ) : (
            <div className="max-h-80 overflow-y-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs"><tr><th className="p-2">Number</th><th className="p-2">What</th><th className="p-2">Belongs to</th></tr></thead>
                <tbody>
                  {found.map(r => (
                    <tr key={r.number} className="border-t align-top">
                      <td className="p-2 font-mono">{r.number}</td>
                      <td className="p-2">
                        {r.failed && <div className="text-red-800 font-medium">COULD NOT BE CHECKED: {r.failed}. Nothing is known about this number — try again.</div>}
                        {(r.times ?? []).length > 0 && (
                          <div className="mb-1 rounded bg-muted/40 p-1.5 text-xs">
                            <div className="font-medium">Who held it, by the dates the Hub has:</div>
                            {(r.times ?? []).map(h => {
                              const key = `${r.number}|${h.traineeCode}`;
                              return (
                                <div key={key + (h.to ?? "now")}>
                                  {h.name} ({h.traineeCode}): {h.from ?? "from the start"} → {h.to ?? "today"}
                                  {h.from && <span className="text-muted-foreground"> · start = {h.givenRecorded ? "the day the number was entered in the Hub" : "join date / day after the previous holder (not recorded)"}</span>}
                                  {h.current && (
                                    <span className="ml-1 inline-flex items-center gap-1">
                                      <input type="date" aria-label={`First day ${h.name} used ${r.number}`} className="h-6 rounded border px-1 text-xs" value={since[key] ?? ""} onChange={e => setSince(s => ({ ...s, [key]: e.target.value }))} />
                                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" title={whoCan("crdtsArchive.setUsedSince")}
                                        disabled={!canDo("crdtsArchive.setUsedSince") || !since[key] || usedSince.isPending || fix.isPending}
                                        onClick={() => usedSince.mutate({ traineeCode: h.traineeCode, number: r.number, day: since[key]! })}>Set real first day</Button>
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {r.tables.filter(t => t.moved || t.tied || t.clashes || t.twoPeople).map(t => (
                          <div key={t.name}>
                            {t.name}: {[t.moved ? `${t.moved} to move` : "", t.tied ? `${t.tied} to tie to their owner (not moved)` : "", t.clashes ? `${t.clashes} cannot be moved (owner already has that period)` : "", t.twoPeople ? `${t.twoPeople} cover a hand-over period` : ""].filter(Boolean).join(" · ")}
                          </div>
                        ))}
                      </td>
                      <td className="p-2">
                        {Object.entries(r.to).map(([who, n]) => <div key={who}>{who}: {n}</div>)}
                        {r.unowned > 0 && <div className="text-amber-800">{r.unowned} belong to nobody (dated between two people, or in a period two people share). No employee sees them. If the present holder really used the number earlier than shown, set the real first day on the left; if a last working day is wrong, correct it and check again. A shared period has to be split by hand.</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {check.data && (
            <div className="space-y-2 text-sm">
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
                  <ul className="mt-1 list-disc pl-5 max-h-32 overflow-y-auto">
                    {check.data.twice.map(t => <li key={t.name + t.records[0]?.code}>{t.name} — {t.records.map(r => `${r.code} (${r.status})`).join(", ")} · {t.why}</li>)}
                  </ul>
                </div>
              )}
            </div>
          )}
          {toMove > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
              Applying files each record under the person it belongs to. No amount is changed, nothing is deleted, salary rows are not moved (only tied to their owner), and each number is written to the audit log.
              Only what is listed here is applied: if a number's records changed since this list was made, it is skipped and you are told. Only the owner or an admin can do it.
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" disabled={fix.isPending} onClick={() => setOpen(false)}>Close</Button>
            {toMove > 0 && (
              <Button size="sm" className="gap-1.5" title={whoCan("crdtsArchive.independenceFix")} disabled={!canDo("crdtsArchive.independenceFix") || fix.isPending}
                onClick={() => fix.mutate({ reviewed: ready.map(r => ({ number: r.number, version: r.version })) })}>
                {fix.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Apply exactly what is listed ({toMove} record(s))
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
