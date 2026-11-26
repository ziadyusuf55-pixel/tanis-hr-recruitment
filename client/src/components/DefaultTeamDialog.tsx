/**
 * Batch 47 (owner decision 25 Nov 2026) — settings for the default team of a client ("Tanis": everyone not put in
 * another team): minimum headcount, team lead and off days, like HTG and MEM have.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const DAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export type DefaultTeamValues = { minHeadcount: number | null; teamLeader: string | null; offDay1: number | null; offDay2: number | null };

export function DefaultTeamDialog({ open, onOpenChange, clientId, teamName, memberCount, current, teamLeads }: {
  open: boolean; onOpenChange: (open: boolean) => void; clientId: number; teamName: string; memberCount: number;
  current: DefaultTeamValues | null | undefined; teamLeads: ReadonlyArray<string>;
}) {
  const utils = trpc.useUtils();
  const [form, setForm] = useState({ minHeadcount: "", teamLeader: "", offDay1: "", offDay2: "", apply: false });
  useEffect(() => {
    if (!open) return;
    setForm({
      minHeadcount: current?.minHeadcount == null ? "" : String(current.minHeadcount), teamLeader: current?.teamLeader ?? "",
      offDay1: current?.offDay1 == null ? "" : String(current.offDay1), offDay2: current?.offDay2 == null ? "" : String(current.offDay2), apply: false,
    });
  }, [open, current?.minHeadcount, current?.teamLeader, current?.offDay1, current?.offDay2]);
  const save = trpc.teams.saveDefaultSettings.useMutation({
    onSuccess: (res) => {
      utils.teams.defaultSettings.invalidate(); utils.workforce.list.invalidate();
      toast.success(res.updated ? `Saved — ${res.updated} agent${res.updated === 1 ? "" : "s"} updated` : "Saved");
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message),
  });
  const leads = Array.from(new Set([...teamLeads, ...(form.teamLeader ? [form.teamLeader] : [])])).sort();
  const submit = () => {
    const min = form.minHeadcount.trim() === "" ? null : Number(form.minHeadcount);
    if (min != null && (!Number.isInteger(min) || min < 1)) { toast.error("Minimum headcount must be a whole number, 1 or more — or leave it empty"); return; }
    const offDay1 = form.offDay1 === "" ? null : Number(form.offDay1);
    const offDay2 = offDay1 == null || form.offDay2 === "" ? null : Number(form.offDay2);
    save.mutate({ clientId, minHeadcount: min, teamLeader: form.teamLeader.trim() || null, offDay1, offDay2, applyToAgents: form.apply });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{teamName} team settings</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">{teamName} is everyone under this client who has not been put in another team ({memberCount} now). New agents hired with no team, and agents moved back from another team, get this team lead and these off days.</p>
          <div><label htmlFor="dt-min" className="text-xs font-medium text-muted-foreground">Minimum headcount per day</label>
            <Input id="dt-min" type="number" min="1" step="1" placeholder="Not set" value={form.minHeadcount} onChange={(e) => setForm(f => ({ ...f, minHeadcount: e.target.value }))} /></div>
          <div><label htmlFor="dt-lead" className="text-xs font-medium text-muted-foreground">Team lead</label>
            <select id="dt-lead" className="w-full border border-input bg-background rounded-md px-3 py-2 text-sm mt-1" value={form.teamLeader} onChange={(e) => setForm(f => ({ ...f, teamLeader: e.target.value }))}>
              <option value="">Not set</option>
              {leads.map(name => <option key={name} value={name}>{name}</option>)}
            </select></div>
          <div className="grid grid-cols-2 gap-2">
            <div><label htmlFor="dt-off1" className="text-xs font-medium text-muted-foreground">Off day 1</label>
              <select id="dt-off1" className="w-full border border-input bg-background rounded-md px-3 py-2 text-sm mt-1" value={form.offDay1} onChange={(e) => setForm(f => ({ ...f, offDay1: e.target.value, offDay2: e.target.value === "" ? "" : f.offDay2 }))}>
                <option value="">Not set — per agent</option>
                {DAY_FULL.map((day, index) => <option key={day} value={index}>{day}</option>)}
              </select></div>
            <div><label htmlFor="dt-off2" className="text-xs font-medium text-muted-foreground">Off day 2</label>
              <select id="dt-off2" disabled={form.offDay1 === ""} className="w-full border border-input bg-background rounded-md px-3 py-2 text-sm mt-1 disabled:opacity-50" value={form.offDay2} onChange={(e) => setForm(f => ({ ...f, offDay2: e.target.value }))}>
                <option value="">None</option>
                {DAY_FULL.map((day, index) => String(index) === form.offDay1 ? null : <option key={day} value={index}>{day}</option>)}
              </select></div>
          </div>
          <label className="flex items-start gap-2 text-xs cursor-pointer">
            <input type="checkbox" className="mt-0.5" checked={form.apply} onChange={(e) => setForm(f => ({ ...f, apply: e.target.checked }))} />
            <span>Also give this team lead and these off days to the {memberCount} agent{memberCount === 1 ? "" : "s"} already in {teamName}. <span className="text-muted-foreground">This replaces what each of them has now. Left unticked, only new arrivals get them.</span></span>
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={save.isPending} onClick={() => { if (!form.apply || confirm(`Replace the team lead / off days of all ${memberCount} agents in ${teamName}?`)) submit(); }}>{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
