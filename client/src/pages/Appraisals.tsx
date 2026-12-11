/**
 * Batch 47 (owner decision 25 Nov 2026) — the Appraisals page: write an appraisal for anyone in management and see
 * every appraisal in one place. Appraisals are held until released; the person reads released ones on My Profile.
 */
import { canDo, whoCan } from "@/lib/access";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EMPLOYEE_TYPE_LABELS } from "@/lib/roleTabs";

type Emp = { id: number; fullName: string | null; alias: string | null; traineeCode: string; employeeType: string; openId: string | null; agentStatus: string | null };
const day = (ms: number) => new Date(Number(ms)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export default function Appraisals() {
  const { user } = useAuth();
  const me = user as { openId?: string | null; role?: string | null } | null;
  const utils = trpc.useUtils();
  const { data: staff = [] } = trpc.employees.list.useQuery({});
  const { data: rows = [], isLoading, isError, refetch } = trpc.appraisals.listAll.useQuery();
  const [form, setForm] = useState({ employeeId: "", title: "", period: "", rating: "", body: "", releaseNow: false });
  const [show, setShow] = useState<"all" | "held" | "released">("all");
  const [search, setSearch] = useState("");

  const management = useMemo(() => (staff as unknown as Emp[])
    .filter(e => e.employeeType && e.employeeType !== "agent" && !["resigned", "terminated", "blacklisted"].includes(String(e.agentStatus ?? "")))
    .filter(e => !e.openId || e.openId !== me?.openId) // nobody writes their own
    .sort((a, b) => String(a.fullName ?? "").localeCompare(String(b.fullName ?? ""))), [staff, me?.openId]);

  const refresh = () => { utils.appraisals.listAll.invalidate(); utils.appraisals.listFor.invalidate(); };
  const create = trpc.appraisals.create.useMutation({
    onSuccess: (_r, vars) => { refresh(); setForm({ employeeId: "", title: "", period: "", rating: "", body: "", releaseNow: false }); toast.success(vars.releaseNow ? "Appraisal saved and released" : "Appraisal saved — held until you release it"); },
    onError: (e) => toast.error(e.message),
  });
  const release = trpc.appraisals.setReleased.useMutation({
    onSuccess: (_r, vars) => { refresh(); toast.success(vars.released ? "Released — they can read it now" : "Taken back — hidden from them again"); },
    onError: (e) => toast.error(e.message),
  });
  const remove = trpc.appraisals.delete.useMutation({ onSuccess: () => { refresh(); toast.success("Appraisal deleted"); }, onError: (e) => toast.error(e.message) });

  const shown = rows.filter(a => show === "all" || (show === "held" ? !a.releasedAt : !!a.releasedAt))
    .filter(a => { const q = search.trim().toLowerCase(); return !q || [a.employeeName, a.title, a.period, a.writtenByName].some(v => String(v ?? "").toLowerCase().includes(q)); });
  const held = rows.filter(a => !a.releasedAt).length;
  const ready = form.employeeId && form.title.trim() && form.body.trim();

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Appraisals</h1>
        <p className="text-muted-foreground text-sm mt-1">Write appraisals for management staff and see them all in one place. An appraisal is held — hidden from the person — until it is released.</p>
      </div>

      <Card><CardContent className="p-4 space-y-3">
        <p className="text-sm font-semibold">Write an appraisal</p>
        <div className="grid sm:grid-cols-4 gap-2">
          <div className="sm:col-span-2"><label htmlFor="ap-emp" className="text-[11px] text-muted-foreground">For</label>
            <select id="ap-emp" className="w-full h-9 border rounded-md px-2 text-sm bg-background" value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })}>
              <option value="">Choose a person…</option>
              {management.map(e => <option key={e.id} value={e.id}>{e.fullName || e.alias || e.traineeCode} — {EMPLOYEE_TYPE_LABELS[e.employeeType] ?? e.employeeType}</option>)}
            </select></div>
          <div><label htmlFor="ap-period" className="text-[11px] text-muted-foreground">Period (optional)</label>
            <Input id="ap-period" value={form.period} maxLength={60} placeholder="Q4 2026" onChange={(e) => setForm({ ...form, period: e.target.value })} /></div>
          <div><label htmlFor="ap-rating" className="text-[11px] text-muted-foreground">Rating (optional)</label>
            <select id="ap-rating" className="w-full h-9 border rounded-md px-2 text-sm bg-background" value={form.rating} onChange={(e) => setForm({ ...form, rating: e.target.value })}>
              <option value="">No rating</option>
              {[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n} / 5</option>)}
            </select></div>
        </div>
        <div><label htmlFor="ap-title" className="text-[11px] text-muted-foreground">Title</label>
          <Input id="ap-title" value={form.title} maxLength={255} placeholder="Annual appraisal" onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
        <div><label htmlFor="ap-body" className="text-[11px] text-muted-foreground">Appraisal</label>
          <textarea id="ap-body" rows={5} maxLength={10000} className="w-full border rounded-md px-3 py-2 text-sm bg-background" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></div>
        <label className="flex items-start gap-2 text-xs cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={form.releaseNow} onChange={(e) => setForm({ ...form, releaseNow: e.target.checked })} />
          <span>Release it to them straight away. <span className="text-muted-foreground">Left unticked, it is held: saved, but hidden from them until you press Release.</span></span>
        </label>
        {management.length === 0 && <p className="text-xs text-amber-700">There is nobody to appraise yet. Add management staff in Settings → Management.</p>}
        <Button title={whoCan("appraisals.create")} size="sm" disabled={!canDo("appraisals.create") || !ready || create.isPending}
          onClick={() => create.mutate({ workforceAgentId: Number(form.employeeId), title: form.title.trim(), period: form.period.trim() || undefined, rating: form.rating ? Number(form.rating) : null, body: form.body.trim(), releaseNow: form.releaseNow })}>
          {create.isPending ? "Saving…" : "Save appraisal"}
        </Button>
      </CardContent></Card>

      <div className="flex flex-wrap items-center gap-3">
        <Input aria-label="Search appraisals" className="max-w-xs" placeholder="Search by person, title or writer" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex gap-1.5">
          {(["all", "held", "released"] as const).map(f => (
            <button key={f} type="button" aria-pressed={show === f} onClick={() => setShow(f)} className={`text-xs px-2.5 py-1 rounded-full border capitalize ${show === f ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}>
              {f}{f === "held" ? ` · ${held}` : f === "all" ? ` · ${rows.length}` : ` · ${rows.length - held}`}
            </button>
          ))}
        </div>
      </div>

      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {isError && <div role="alert" className="space-y-2"><p className="text-sm text-red-600">Appraisals could not be loaded.</p><Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button></div>}
      {!isLoading && !isError && shown.length === 0 && <p className="text-sm text-muted-foreground">{rows.length === 0 ? "No appraisals yet. Write the first one above." : "Nothing matches."}</p>}
      <div className="space-y-2">
        {shown.map(a => {
          const mine = me?.role === "owner" || a.writtenByOpenId === me?.openId;
          return (
            <Card key={a.id}><CardContent className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{a.employeeName || "Unknown person"} <span className="font-normal text-muted-foreground">· {EMPLOYEE_TYPE_LABELS[String(a.employeeType ?? "")] ?? a.employeeType ?? ""}</span></p>
                  <p className="text-sm">{a.title}{a.period ? <span className="text-muted-foreground"> · {a.period}</span> : null}</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {a.rating != null && <span className="text-xs font-semibold whitespace-nowrap">{a.rating} / 5</span>}
                  <span className={`text-[11px] rounded-full px-2 py-0.5 whitespace-nowrap ${a.releasedAt ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-800"}`}>{a.releasedAt ? "Released" : "Held — not visible to them"}</span>
                  {mine && (
                    <button title={whoCan("appraisals.setReleased")} type="button" className="text-xs text-primary hover:underline" disabled={!canDo("appraisals.setReleased") || release.isPending}
                      onClick={() => { if (confirm(a.releasedAt ? `Take "${a.title}" back? ${a.employeeName || "They"} will no longer see it.` : `Release "${a.title}" to ${a.employeeName || "this person"}? They will be able to read it on My Profile.`)) release.mutate({ id: a.id, released: !a.releasedAt }); }}>
                      {a.releasedAt ? "Take back" : "Release"}
                    </button>
                  )}
                  {mine && <button title={whoCan("appraisals.delete")} type="button" className="text-xs text-red-500 hover:text-red-700" disabled={!canDo("appraisals.delete") || remove.isPending} onClick={() => { if (confirm(`Delete the appraisal "${a.title}"?`)) remove.mutate({ id: a.id }); }}>Delete</button>}
                </div>
              </div>
              <p className="text-sm mt-2 whitespace-pre-wrap">{a.body}</p>
              <p className="text-[11px] text-muted-foreground mt-2">{a.writtenByName ? `From ${a.writtenByName} · ` : ""}{day(a.createdAt)}{a.employeeOpenId ? "" : " · their login is not linked yet, so they cannot read it"}</p>
            </CardContent></Card>
          );
        })}
      </div>
    </div>
  );
}
