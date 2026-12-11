/**
 * Batch 43 (owner decision 24 Nov 2026) — Management Profiles: everyone who is not an agent, in one place, with
 * their appraisals. Listed under HR in the menu.
 */
import { canDo, whoCan } from "@/lib/access";
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EMPLOYEE_TYPE_LABELS } from "@/lib/roleTabs";

type Emp = {
  id: number; traineeCode: string; fullName: string | null; alias: string | null; email: string | null; phone: string | null;
  jobTitle: string | null; employeeType: string; openId: string | null; agentStatus: string | null; joinDate: string | number | null;
};

const day = (ms: number) => new Date(Number(ms)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function Appraisals({ employee, myOpenId, isOwner }: { employee: Emp; myOpenId: string | null; isOwner: boolean }) {
  const utils = trpc.useUtils();
  const { data: rows = [], isLoading, isError, error } = trpc.appraisals.listFor.useQuery({ workforceAgentId: employee.id }, { retry: false });
  const [form, setForm] = useState({ title: "", period: "", rating: "", body: "" });
  const create = trpc.appraisals.create.useMutation({
    onSuccess: () => { utils.appraisals.listFor.invalidate({ workforceAgentId: employee.id }); setForm({ title: "", period: "", rating: "", body: "" }); toast.success("Appraisal saved"); },
    onError: (e) => toast.error(e.message),
  });
  const release = trpc.appraisals.setReleased.useMutation({
    onSuccess: (_r, vars) => { utils.appraisals.listFor.invalidate({ workforceAgentId: employee.id }); toast.success(vars.released ? "Released — they can read it now" : "Taken back — hidden from them again"); },
    onError: (e) => toast.error(e.message),
  });
  const [releaseNow, setReleaseNow] = useState(false);
  const remove = trpc.appraisals.delete.useMutation({
    onSuccess: () => { utils.appraisals.listFor.invalidate({ workforceAgentId: employee.id }); toast.success("Appraisal deleted"); },
    onError: (e) => toast.error(e.message),
  });
  const self = !!employee.openId && employee.openId === myOpenId;
  if (isError) return <p className="text-xs text-muted-foreground">{error?.message || "Appraisals could not be loaded."}</p>;
  return (
    <div className="space-y-3">
      <p className="text-xs font-semibold text-muted-foreground">Appraisals ({rows.length})</p>
      {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
      {!isLoading && rows.length === 0 && <p className="text-xs text-muted-foreground">None yet.</p>}
      {rows.map((a) => (
        <div key={a.id} className="rounded-lg border p-3 bg-background">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-medium">{a.title}{a.period ? <span className="text-muted-foreground font-normal"> · {a.period}</span> : null}</p>
            <div className="flex items-center gap-2">
              {a.rating != null && <span className="text-xs font-semibold whitespace-nowrap">{a.rating} / 5</span>}
              <span className={`text-[11px] rounded-full px-2 py-0.5 whitespace-nowrap ${a.releasedAt ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-800"}`}>{a.releasedAt ? "Released" : "Held — not visible to them"}</span>
              {(isOwner || a.writtenByOpenId === myOpenId) && (
                <button title={whoCan("appraisals.setReleased")} type="button" className="text-xs text-primary hover:underline" disabled={!canDo("appraisals.setReleased") || release.isPending}
                  onClick={() => { if (a.releasedAt ? confirm(`Take "${a.title}" back? ${employee.fullName || "They"} will no longer see it.`) : confirm(`Release "${a.title}" to ${employee.fullName || "this person"}? They will be able to read it on My Profile.`)) release.mutate({ id: a.id, released: !a.releasedAt }); }}>
                  {a.releasedAt ? "Take back" : "Release"}
                </button>
              )}
              {(isOwner || a.writtenByOpenId === myOpenId) && (
                <button title={whoCan("appraisals.delete")} type="button" className="text-xs text-red-500 hover:text-red-700" disabled={!canDo("appraisals.delete") || remove.isPending}
                  onClick={() => { if (confirm(`Delete the appraisal "${a.title}"?`)) remove.mutate({ id: a.id }); }}>Delete</button>
              )}
            </div>
          </div>
          <p className="text-sm mt-1 whitespace-pre-wrap">{a.body}</p>
          <p className="text-[11px] text-muted-foreground mt-2">{a.writtenByName ? `From ${a.writtenByName} · ` : ""}{day(a.createdAt)}</p>
        </div>
      ))}
      {self ? (
        <p className="text-xs text-muted-foreground">You can't write your own appraisal.</p>
      ) : (
        <div className="rounded-lg border border-dashed p-3 space-y-2">
          <p className="text-xs font-semibold">Write an appraisal</p>
          <div className="grid sm:grid-cols-4 gap-2">
            <div className="sm:col-span-2"><label htmlFor={`ap-title-${employee.id}`} className="text-[11px] text-muted-foreground">Title</label>
              <Input id={`ap-title-${employee.id}`} value={form.title} maxLength={255} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Annual appraisal" /></div>
            <div><label htmlFor={`ap-period-${employee.id}`} className="text-[11px] text-muted-foreground">Period (optional)</label>
              <Input id={`ap-period-${employee.id}`} value={form.period} maxLength={60} onChange={(e) => setForm({ ...form, period: e.target.value })} placeholder="Q4 2026" /></div>
            <div><label htmlFor={`ap-rating-${employee.id}`} className="text-[11px] text-muted-foreground">Rating (optional)</label>
              <select id={`ap-rating-${employee.id}`} className="w-full h-9 border rounded-md px-2 text-sm bg-background" value={form.rating} onChange={(e) => setForm({ ...form, rating: e.target.value })}>
                <option value="">No rating</option>
                {[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n} / 5</option>)}
              </select></div>
          </div>
          <div><label htmlFor={`ap-body-${employee.id}`} className="text-[11px] text-muted-foreground">Appraisal</label>
            <textarea id={`ap-body-${employee.id}`} rows={4} maxLength={10000} className="w-full border rounded-md px-3 py-2 text-sm bg-background" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></div>
          <label className="flex items-start gap-2 text-xs cursor-pointer">
            <input type="checkbox" className="mt-0.5" checked={releaseNow} onChange={(e) => setReleaseNow(e.target.checked)} />
            <span>Release it to {employee.fullName || "this person"} straight away. <span className="text-muted-foreground">Left unticked, it is held: saved, but hidden from them until you press Release.</span></span>
          </label>
          <Button title={whoCan("appraisals.create")} size="sm" disabled={!canDo("appraisals.create") || !form.title.trim() || !form.body.trim() || create.isPending}
            onClick={() => create.mutate({ workforceAgentId: employee.id, title: form.title.trim(), period: form.period.trim() || undefined, rating: form.rating ? Number(form.rating) : null, body: form.body.trim(), releaseNow })}>
            {create.isPending ? "Saving…" : "Save appraisal"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Batch 44: an HR login either has payroll access or sees no pay anywhere. The owner, or an HR login that has it,
 *  switches it for another HR login. */
function HrPayrollAccess() {
  const utils = trpc.useUtils();
  const { data, isError } = trpc.auth.listHrPayAccess.useQuery(undefined, { retry: false });
  const set = trpc.auth.setHrPayAccess.useMutation({
    onSuccess: (res) => { utils.auth.listHrPayAccess.invalidate(); toast.success(res.hasPayroll ? "Payroll access given" : "Payroll access removed"); },
    onError: (e) => toast.error(e.message),
  });
  if (isError || !data || data.people.length === 0) return null;
  return (
    <Card>
      <CardContent className="p-4 space-y-2">
        <div>
          <p className="text-sm font-semibold">HR payroll access</p>
          <p className="text-xs text-muted-foreground">An HR login with payroll access sees and enters all pay, including management salaries. Without it, that login sees no pay anywhere in the Hub — no payroll pages, no salary figures on profiles, no advances or commission.{data.canManage ? " You can switch it for another HR login." : " The owner or an HR login with payroll access can switch it."}</p>
        </div>
        <div className="border rounded-lg divide-y">
          {data.people.map((p) => (
            <div key={p.openId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{p.name || "No name"}{p.isMe ? " (you)" : ""}</p>
                <p className="text-xs text-muted-foreground">{p.email || "no email"}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-[11px] rounded-full px-2 py-0.5 ${p.hasPayroll ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground"}`}>{p.hasPayroll ? "Payroll access" : "No payroll access"}</span>
                {data.canManage && !p.isMe && (
                  <Button title={whoCan("auth.setHrPayAccess")} size="sm" variant="outline" disabled={!canDo("auth.setHrPayAccess") || set.isPending}
                    onClick={() => {
                      const name = p.name || p.email || "this login";
                      const msg = p.hasPayroll
                        ? `Remove payroll access from ${name}? They will see no pay anywhere in the Hub.`
                        : `Give ${name} payroll access? They will see and enter ALL pay, including management salaries.`;
                      if (confirm(msg)) set.mutate({ openId: p.openId, allow: !p.hasPayroll });
                    }}>
                    {p.hasPayroll ? "Remove access" : "Give access"}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export default function ManagementProfiles() {
  const { user } = useAuth();
  const me = user as { openId?: string | null; role?: string | null } | null;
  const { data: staff = [], isLoading, isError, refetch } = trpc.employees.list.useQuery({});
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [showFormer, setShowFormer] = useState(false);

  const management = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (staff as unknown as Emp[])
      .filter(e => e.employeeType && e.employeeType !== "agent")
      .filter(e => showFormer || !["resigned", "terminated", "blacklisted"].includes(String(e.agentStatus ?? "")))
      .filter(e => !q || [e.fullName, e.alias, e.email, e.jobTitle, e.traineeCode].some(v => String(v ?? "").toLowerCase().includes(q)))
      .sort((a, b) => String(a.fullName ?? "").localeCompare(String(b.fullName ?? "")));
  }, [staff, search, showFormer]);

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Management Profiles</h1>
        <p className="text-muted-foreground text-sm mt-1">Everyone who is not an agent: managers, team leads, HR, finance, IT and office staff. Open a person to see their details and appraisals.</p>
      </div>
      <HrPayrollAccess />
      <div className="flex flex-wrap items-center gap-3">
        <Input aria-label="Search management" className="max-w-xs" placeholder="Search by name, email or position" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="flex items-center gap-1.5 text-xs cursor-pointer"><input type="checkbox" checked={showFormer} onChange={(e) => setShowFormer(e.target.checked)} /> Show people who have left</label>
        <span className="text-sm text-muted-foreground">{management.length} {management.length === 1 ? "person" : "people"}</span>
      </div>
      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {isError && (
        <div role="alert" className="space-y-2"><p className="text-sm text-red-600">The list could not be loaded.</p><Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button></div>
      )}
      {!isLoading && !isError && management.length === 0 && (
        <p className="text-sm text-muted-foreground">Nobody here yet. Add management staff in Settings → Management.</p>
      )}
      <div className="space-y-2">
        {management.map((e) => {
          const expanded = open === e.id;
          return (
            <Card key={e.id}>
              <CardContent className="p-0">
                <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : e.id)} className="w-full text-left px-4 py-3 flex flex-wrap items-center justify-between gap-2 hover:bg-muted/40">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{e.fullName || e.alias || e.traineeCode}</p>
                    <p className="text-xs text-muted-foreground">{e.jobTitle || EMPLOYEE_TYPE_LABELS[e.employeeType] || e.employeeType} · {e.traineeCode}</p>
                  </div>
                  <div className="flex items-center gap-2 text-[11px]">
                    {e.agentStatus && e.agentStatus !== "active" && <span className="rounded-full px-2 py-0.5 bg-amber-100 text-amber-800">{e.agentStatus}</span>}
                    <span className={`rounded-full px-2 py-0.5 ${e.openId ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground"}`}>{e.openId ? "Login linked" : "No login linked"}</span>
                    <span className="text-muted-foreground">{expanded ? "▲" : "▼"}</span>
                  </div>
                </button>
                {expanded && (
                  <div className="border-t px-4 py-3 space-y-4 bg-muted/20">
                    <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
                      <div><p className="text-[11px] text-muted-foreground">Position</p><p>{EMPLOYEE_TYPE_LABELS[e.employeeType] || e.employeeType}</p></div>
                      <div><p className="text-[11px] text-muted-foreground">Email</p><p className="break-all">{e.email || "—"}</p></div>
                      <div><p className="text-[11px] text-muted-foreground">Phone</p><p>{e.phone || "—"}</p></div>
                      <div><p className="text-[11px] text-muted-foreground">Joined</p><p>{e.joinDate ? (typeof e.joinDate === "number" ? day(e.joinDate) : String(e.joinDate).slice(0, 10)) : "—"}</p></div>
                    </div>
                    <Link href={`/agent-profiles/${encodeURIComponent(e.traineeCode)}`} className="inline-block text-xs text-primary underline">Open full profile (attendance, leave, warnings, documents)</Link>
                    <Appraisals employee={e} myOpenId={me?.openId ?? null} isOwner={me?.role === "owner"} />
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
