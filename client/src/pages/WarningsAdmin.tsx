import { useState } from "react";
import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter } from "../../../server/routers";
import { useAuth } from "@/_core/hooks/useAuth";
import { canAccessPath } from "@/lib/roleTabs";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AlertTriangle, Plus, Search, Trash2 } from "lucide-react";

type WarningIssueInput = inferRouterInputs<AppRouter>["warnings"]["issue"];
type WarningType = WarningIssueInput["warningType"];
type WarningForm = Pick<WarningIssueInput, "traineeCode" | "warningType" | "reason"> & { note: string };

const EMPTY_FORM: WarningForm = { traineeCode: "", warningType: "verbal", reason: "", note: "" };

const WARNING_LABELS: Record<WarningType, string> = {
  verbal: "Verbal Warning",
  written: "Written Warning",
  final: "Final Warning",
  investigation: "Investigation",
  deduction: "Deduction",
};

const WARNING_COLORS: Record<WarningType, string> = {
  verbal: "bg-yellow-100 text-yellow-800",
  written: "bg-orange-100 text-orange-800",
  final: "bg-red-100 text-red-800",
  investigation: "bg-blue-100 text-blue-800",
  deduction: "bg-purple-100 text-purple-800",
};

function isWarningType(value: string): value is WarningType {
  return Object.prototype.hasOwnProperty.call(WARNING_LABELS, value);
}

function isPathPermissions(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(path => typeof path === "string");
}

export default function WarningsAdmin() {
  const { user, loading: authLoading } = useAuth();
  const role = user?.role ?? "";
  const rawPermissions = user?.permissions;
  const permissions = rawPermissions === undefined || rawPermissions === null || isPathPermissions(rawPermissions)
    ? rawPermissions : null;
  // Match roleProcedure's writer roles, including its standard owner/admin bypass.
  // A wildcard module permission does not promote a role to warning writer.
  const canIssueWarnings = canAccessPath(role, "/warnings", permissions) &&
    ["owner", "admin", "hr", "manager", "ops_manager", "team_lead"].includes(role);
  const canDeleteWarnings = canIssueWarnings && ["owner", "admin"].includes(role);
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<WarningForm>(EMPTY_FORM);
  const { data: warnings = [], isLoading, error: warningsError, refetch: refetchWarnings, isFetching: warningsFetching } = trpc.warnings.listAll.useQuery(undefined, { enabled: canIssueWarnings });
  const { data: agents = [], isLoading: agentsLoading, error: agentsError } = trpc.workforce.list.useQuery({}, { enabled: canIssueWarnings && showForm });

  const issueMut = trpc.warnings.issue.useMutation({
    onSuccess: () => { utils.warnings.listAll.invalidate(); setShowForm(false); setForm(EMPTY_FORM); toast.success("Warning issued"); },
    onError: e => toast.error(e.message),
  });
  const deleteMut = trpc.warnings.delete.useMutation({
    onSuccess: () => { utils.warnings.listAll.invalidate(); toast.success("Warning deleted"); },
    onError: e => toast.error(e.message),
  });

  function issueWarning() {
    if (!canIssueWarnings || issueMut.isPending || agentsLoading || agentsError || !form.traineeCode || form.reason.length < 10) return;
    issueMut.mutate({ traineeCode: form.traineeCode, warningType: form.warningType, reason: form.reason, note: form.note || undefined });
  }

  const filtered = warnings.filter(w => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (w.agentName ?? "").toLowerCase().includes(q) ||
      (w.agentAlias ?? "").toLowerCase().includes(q) ||
      w.traineeCode.toLowerCase().includes(q) ||
      w.reason.toLowerCase().includes(q) ||
      w.warningType.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold">Warnings & Disciplinary</h1>
          <p className="text-sm text-muted-foreground">Issue and track warnings, investigations, and deductions across all agents.</p>
        </div>
        {canIssueWarnings && (
          <Button className="gap-1.5" disabled={issueMut.isPending} onClick={() => setShowForm(!showForm)}>
            <Plus className="h-4 w-4" /> Issue Warning
          </Button>
        )}
      </div>

      {/* Issue Warning Form */}
      {canIssueWarnings && showForm && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Issue New Warning</CardTitle>
          </CardHeader>
          <CardContent>
            <fieldset disabled={issueMut.isPending} className="space-y-3 min-w-0">
              {agentsError && <p role="alert" className="text-sm text-destructive">Unable to load agents: {agentsError.message}</p>}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="warning-agent" className="text-xs font-medium text-muted-foreground">Agent</label>
                  <select id="warning-agent" disabled={agentsLoading || !!agentsError} className="w-full border rounded-md px-3 py-2 text-sm mt-1 bg-background" value={form.traineeCode} onChange={e => setForm(f => ({ ...f, traineeCode: e.target.value }))}>
                    <option value="">{agentsLoading ? "Loading agents..." : "Select agent..."}</option>
                    {agents.filter(a => a.isActive).map(a => (
                      <option key={a.traineeCode} value={a.traineeCode}>{a.fullName}{a.alias ? ` (${a.alias})` : ""} — {a.traineeCode}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="warning-type" className="text-xs font-medium text-muted-foreground">Type</label>
                  <select id="warning-type" className="w-full border rounded-md px-3 py-2 text-sm mt-1 bg-background" value={form.warningType} onChange={e => {
                    const warningType = e.target.value;
                    if (isWarningType(warningType)) setForm(f => ({ ...f, warningType }));
                  }}>
                    <option value="verbal">Verbal Warning</option>
                    <option value="written">Written Warning</option>
                    <option value="final">Final Warning</option>
                    <option value="investigation">Investigation</option>
                    <option value="deduction">Deduction</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="warning-reason" className="text-xs font-medium text-muted-foreground">Reason (min 10 characters)</label>
                <textarea id="warning-reason" className="w-full border rounded-md px-3 py-2 text-sm mt-1" rows={3} value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} placeholder="Describe the reason for this warning..." />
              </div>
              <div>
                <label htmlFor="warning-note" className="text-xs font-medium text-muted-foreground">Notes (optional)</label>
                <input id="warning-note" className="w-full border rounded-md px-3 py-2 text-sm mt-1" value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="Follow-up notes..." />
              </div>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" disabled={issueMut.isPending} onClick={() => setShowForm(false)}>Cancel</Button>
                <Button disabled={!form.traineeCode || form.reason.length < 10 || agentsLoading || !!agentsError || issueMut.isPending} onClick={issueWarning}>
                  {issueMut.isPending ? "Issuing..." : "Issue Warning"}
                </Button>
              </div>
            </fieldset>
          </CardContent>
        </Card>
      )}

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <input aria-label="Search warnings" className="w-full border rounded-md pl-10 pr-3 py-2 text-sm" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by agent, type, or reason..." />
      </div>

      {/* Warning List */}
      {authLoading || isLoading ? (
        <div className="space-y-2">{[1,2,3].map(i => <div key={i} className="h-16 rounded-lg bg-muted/40 animate-pulse" />)}</div>
      ) : !canIssueWarnings ? (
        <Card><CardContent role="alert" className="py-10 text-center text-sm text-muted-foreground">You do not have access to warnings.</CardContent></Card>
      ) : warningsError ? (
        <Card><CardContent role="alert" className="py-10 text-center space-y-3">
          <p className="text-sm text-destructive">Unable to load warnings: {warningsError.message}</p>
          <Button variant="outline" disabled={warningsFetching} onClick={() => refetchWarnings()}>Retry</Button>
        </CardContent></Card>
      ) : filtered.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          <AlertTriangle className="h-8 w-8 mx-auto mb-2 opacity-25" />
          {search ? "No warnings match your search." : "No warnings have been issued yet."}
        </CardContent></Card>
      ) : (
        <div className="space-y-2">
          {filtered.map(w => (
            <div key={w.id} className="rounded-lg border p-3 flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1 flex-wrap">
                  <span className="font-medium text-sm">{w.agentAlias || w.agentName || w.traineeCode}</span>
                  <span className="text-xs text-muted-foreground">{w.traineeCode}</span>
                  <Badge className={`text-[10px] ${WARNING_COLORS[w.warningType] ?? "bg-gray-100"}`}>
                    {WARNING_LABELS[w.warningType] ?? w.warningType}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground line-clamp-2">{w.reason}</p>
                <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground flex-wrap">
                  <span>By {w.issuedBy ?? "—"}</span>
                  <span>{new Date(w.issuedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span>
                  {w.acknowledged && <span className="text-emerald-600">✓ Acknowledged</span>}
                  {w.note && <span>Note: {w.note}</span>}
                </div>
              </div>
              {canDeleteWarnings && (
                <Button variant="ghost" size="sm" aria-label={`Delete warning for ${w.traineeCode}`} disabled={deleteMut.isPending} className="h-8 w-8 p-0 text-muted-foreground hover:text-red-600" onClick={() => {
                  if (!canDeleteWarnings || deleteMut.isPending) return;
                  if (confirm("Delete this warning?")) deleteMut.mutate({ id: w.id });
                }}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
