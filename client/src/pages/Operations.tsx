import { canDo, whoCan } from "@/lib/access";
import { toCsv } from "@/lib/paymentCsv";
import { useState, useMemo, useEffect, useRef } from "react";
import { getErrorMessage } from "@/lib/errorMessage";
import { useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ClientCampaignSelect, useResolveCampaignId } from "@/components/ClientCampaignSelect";
import { TeamsOverview, DEFAULT_TEAM_NAME, teamCampaignIds, type OverviewTeam } from "@/components/TeamsOverview";
import { DefaultTeamDialog } from "@/components/DefaultTeamDialog";
import { DecisionReasonSelect } from "@/components/DecisionReasonSelect";
import { decisionProblem } from "@shared/decisionReasons";
import { clientForPickerValue } from "@shared/clientPicker";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Briefcase,
  Users,
  Plus,
  Pencil,
  Search,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  CheckCircle2,
  Calendar,
  BarChart3,
  Settings,
  Trash2,
  ExternalLink,
  RefreshCw,
  Grid3X3,
  ChevronLeft,
  UserPlus,
  Clock,
  UserX,
  ShieldOff,
  Download,
  KeyRound,
  Snowflake,
  UserCog,
  Copy,
  Check,
  Shuffle,
} from "lucide-react";
import { EmployeeFileDownload } from "@/components/EmployeeFileDownload";
import { ReusedNumbersCheck } from "@/components/ReusedNumbersCheck";
import { toast } from "sonner";
import { useAuth } from "@/_core/hooks/useAuth";

// ─── Agent Detail Panel ──────────────────────────────────────────────────────
const DOC_LABELS: Record<string, string> = {
  national_id: "National ID (بطاقة الرقم القومي)",
  qualification: "Qualification Certificate (شهادة المؤهل / بيان قيد)",
  cv: "CV",
  personal_photos: "Personal Photos (2–6 صور شخصية)",
  military_status: "Military Status (موقف التجنيد - للذكور)",
  insurance_status: "Insurance Status (موقف التأمينات)",
  criminal_record: "Criminal Record (فيش جنائي)",
};

function AgentDetailDialog({ agent, onClose }: { agent: WorkforceAgent; onClose: () => void }) {
  const utils = trpc.useUtils();
  // Freeze / unfreeze — a frozen agent is pulled off the Operation Plan without
  // being separated. Reuses workforce.update (no new endpoint needed).
  const freezeAgent = trpc.workforce.update.useMutation({
    onSuccess: () => {
      utils.workforce.list.invalidate();
      utils.campaigns.getOperationPlan.invalidate();
      toast.success(agent.agentStatus === "frozen" ? "Agent unfrozen" : "Agent frozen");
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  // ID documents and bank details are PII — fetched and shown only to the roles
  // the server allows (hr/manager for docs; money roles for payments). Don't
  // fire doomed queries for everyone else.
  const { user: _payUser } = useAuth();
  const _drawerRole = (_payUser as { role?: string } | null)?.role ?? "";
  const canSeeDocs = ["owner", "admin", "manager", "hr"].includes(_drawerRole);
  const canSeePayments = ["owner", "admin", "manager", "hr", "finance"].includes(_drawerRole);
  const { data: docs = [] } = trpc.documents.listByAgent.useQuery({ traineeCode: agent.traineeCode }, { enabled: canSeeDocs });
  const { data: allPayments = [] } = trpc.paymentMethods.listAll.useQuery(undefined, { enabled: canSeePayments });
  const payments = (allPayments as Array<{ traineeCode?: string } & Record<string, unknown>>).filter(p => p.traineeCode === agent.traineeCode);
  const [activeSection, setActiveSection] = useState<"docs" | "payments">("docs");
  const [docComment, setDocComment] = useState<Record<number, string>>({});
  const [payComment, setPayComment] = useState<Record<number, string>>({});

  const reviewDoc = trpc.documents.review.useMutation({
    onSuccess: () => { utils.documents.listByAgent.invalidate({ traineeCode: agent.traineeCode }); toast.success("Document updated"); },
    onError: (e: { message: string }) => toast.error(getErrorMessage(e)),
  });
  const addPaymentComment = trpc.paymentMethods.addComment.useMutation({
    onSuccess: () => { utils.paymentMethods.listAll.invalidate(); toast.success("Comment added"); },
    onError: (e: { message: string }) => toast.error(getErrorMessage(e)),
  });

  // Separation state
  const [resignDialog, setResignDialog] = useState(false);
  const [terminateDialog, setTerminateDialog] = useState(false);
  const [separationReason, setSeparationReason] = useState("");
  const [separationCode, setSeparationCode] = useState(""); // Batch 48: reason from the list, required with the notes
  // Reset password / regenerate credentials state
  const [resetPwDialog, setResetPwDialog] = useState(false);
  const [newPwResult, setNewPwResult] = useState<{ traineeCode: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const resetPassword = trpc.agent.resetPassword.useMutation({
    onSuccess: (data) => { setNewPwResult(data); },
    onError: (e: { message: string }) => toast.error(getErrorMessage(e)),
  });
  const [copiedCode, setCopiedCode] = useState(false);
  const copyPwTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copyCodeTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => { clearTimeout(copyPwTimerRef.current); clearTimeout(copyCodeTimerRef.current); }, []);
  function copyPassword() {
    if (!newPwResult) return;
    navigator.clipboard.writeText(newPwResult.password);
    setCopied(true);
    clearTimeout(copyPwTimerRef.current);
    copyPwTimerRef.current = setTimeout(() => setCopied(false), 2000);
  }
  function copyCode() {
    if (!newPwResult) return;
    navigator.clipboard.writeText(newPwResult.traineeCode);
    setCopiedCode(true);
    clearTimeout(copyCodeTimerRef.current);
    copyCodeTimerRef.current = setTimeout(() => setCopiedCode(false), 2000);
  }

  const resignOnSpot = trpc.separation.resignOnSpot.useMutation({
    onSuccess: () => {
      toast.success("Agent marked as resigned. Portal access revoked.");
      setResignDialog(false);
      setSeparationReason(""); setSeparationCode("");
      onClose();
    },
    onError: (e: { message: string }) => toast.error(getErrorMessage(e)),
  });

  const terminateAgent = trpc.separation.terminate.useMutation({
    onSuccess: () => {
      toast.success("Agent terminated. Portal access revoked.");
      setTerminateDialog(false);
      setSeparationReason(""); setSeparationCode("");
      onClose();
    },
    onError: (e: { message: string }) => toast.error(getErrorMessage(e)),
  });

  type Doc = { id: number; docType: string; fileUrl: string; status: string; adminComment?: string | null; uploadedAt: Date | number | string };
  type Payment = { id: number; method: string; provider?: string | null; accountNumber?: string | null; phoneNumber?: string | null; accountHolderName?: string | null; bankName?: string | null; isPreferred: boolean; adminComment?: string | null; status: string };

  const STATUS_COLORS: Record<string, string> = {
    pending: "bg-amber-100 text-amber-700 border-amber-200",
    approved: "bg-emerald-100 text-emerald-700 border-emerald-200",
    rejected: "bg-red-100 text-red-700 border-red-200",
  };

  return (
    <>
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Briefcase className="h-4 w-4" />
            {agent.fullName} {agent.alias ? `(${agent.alias})` : ""} — {agent.traineeCode}
          </DialogTitle>
        </DialogHeader>
        {/* Contact info bar */}
        <div className="flex flex-wrap gap-4 text-sm text-muted-foreground mb-3 px-1">
          {agent.phone && (
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-foreground">Phone:</span>
              <a href={`tel:${agent.phone}`} className="text-primary hover:underline">{agent.phone}</a>
            </div>
          )}
          {agent.email && (
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-foreground">Email:</span>
              <a href={`mailto:${agent.email}`} className="text-primary hover:underline">{agent.email}</a>
            </div>
          )}
          {agent.crdts && (
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-foreground">CRDTS:</span>
              <span className="font-mono">{agent.crdts}</span>
            </div>
          )}
          {agent.campaignName && (
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-foreground">Campaign:</span>
              <span>{agent.campaignName}</span>
            </div>
          )}
        </div>

        {/* Separation action buttons — hidden for ALL terminal statuses (the server now rejects re-separation too) */}
        {agent.agentStatus !== "resigned" && agent.agentStatus !== "terminated" && agent.agentStatus !== "blacklisted" && (
          <div className="flex gap-2 mb-3">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-red-600 border-red-200 hover:bg-red-50"
              onClick={() => { setSeparationReason(""); setSeparationCode(""); setResignDialog(true); }}
            >
              <UserX className="h-3.5 w-3.5" /> Mark Resigned (On Spot)
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-orange-600 border-orange-200 hover:bg-orange-50"
              onClick={() => { setSeparationReason(""); setSeparationCode(""); setTerminateDialog(true); }}
            >
              <ShieldOff className="h-3.5 w-3.5" /> Terminate Agent
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-blue-600 border-blue-200 hover:bg-blue-50"
              onClick={() => { setNewPwResult(null); setCopied(false); setResetPwDialog(true); }}
            >
              <KeyRound className="h-3.5 w-3.5" /> Reset Password
            </Button>
            <Button title={whoCan("workforce.update")}
              variant="outline"
              size="sm"
              className="gap-1.5 text-cyan-700 border-cyan-200 hover:bg-cyan-50"
              disabled={!canDo("workforce.update") || freezeAgent.isPending}
              onClick={() => freezeAgent.mutate({
                traineeCode: agent.traineeCode,
                agentStatus: agent.agentStatus === "frozen" ? "active" : "frozen",
              })}
            >
              <Snowflake className="h-3.5 w-3.5" /> {agent.agentStatus === "frozen" ? "Unfreeze" : "Freeze"}
            </Button>
            {/* Everything about this agent — personal info, performance, salary,
                commission, leave, violations — lives on the HR profile page. */}
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => { window.location.href = `/agent-profiles?code=${encodeURIComponent(agent.traineeCode)}`; }}
            >
              <UserCog className="h-3.5 w-3.5" /> Full profile
            </Button>
          </div>
        )}
        <div className="flex gap-1 border-b mb-4">
          {(["docs", "payments"] as const).map(s => (
            <button key={s} onClick={() => setActiveSection(s)}
              className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                activeSection === s ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
              }`}>
              {s === "docs" ? "Documents" : "Payment Methods"}
            </button>
          ))}
        </div>

        {activeSection === "docs" && !canSeeDocs && (
          <p className="text-sm text-muted-foreground text-center py-8">Documents are visible to HR and Managers only.</p>
        )}
        {activeSection === "docs" && canSeeDocs && (
          <div className="space-y-3">
            {(docs as Doc[]).length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No documents uploaded yet</p>
            ) : (docs as Doc[]).map(doc => (
              <div key={doc.id} className="rounded-lg border p-3">
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div>
                    <div className="font-medium text-sm">{DOC_LABELS[doc.docType] ?? doc.docType}</div>
                    <div className="text-xs text-muted-foreground">{new Date(doc.uploadedAt as number).toLocaleDateString()}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge className={`text-xs ${STATUS_COLORS[doc.status] ?? ""}`} variant="outline">{doc.status}</Badge>
                    <a href={doc.fileUrl} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline flex items-center gap-0.5">
                      <ExternalLink className="h-3 w-3" /> View
                    </a>
                  </div>
                </div>
                {doc.adminComment && <p className="text-xs text-muted-foreground bg-muted/40 rounded px-2 py-1 mb-2">Comment: {doc.adminComment}</p>}
                <div className="flex gap-2 items-center">
                  <Input
                    className="h-7 text-xs flex-1"
                    placeholder="Add comment (optional)..."
                    value={docComment[doc.id] ?? ""}
                    onChange={e => setDocComment(c => ({ ...c, [doc.id]: e.target.value }))}
                  />
                  <Button title={whoCan("documents.review")} size="sm" className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white" onClick={() => reviewDoc.mutate({ id: doc.id, status: "approved", adminComment: docComment[doc.id] || undefined })} disabled={!canDo("documents.review") || reviewDoc.isPending}>Approve</Button>
                  <Button title={whoCan("documents.review")} size="sm" variant="outline" className="h-7 text-xs text-red-600 border-red-200 hover:bg-red-50" onClick={() => reviewDoc.mutate({ id: doc.id, status: "rejected", adminComment: docComment[doc.id] || undefined })} disabled={!canDo("documents.review") || reviewDoc.isPending}>Reject</Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {activeSection === "payments" && (
          <div className="space-y-3">
            {!canSeePayments ? (
              <p className="text-sm text-muted-foreground text-center py-8">Payment details are visible to HR, Finance and Managers only.</p>
            ) : (payments as Payment[]).length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No payment methods added yet</p>
            ) : (payments as Payment[]).map(pay => (
              <div key={pay.id} className="rounded-lg border p-3">
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div>
                    <div className="font-medium text-sm flex items-center gap-1.5">
                      {pay.method === "wallet" ? "Wallet" : "Bank Account"}
                      {pay.provider && <span className="text-xs text-muted-foreground">({pay.provider})</span>}
                      {pay.isPreferred && <Badge className="text-xs bg-blue-100 text-blue-700 border-blue-200" variant="outline">Preferred</Badge>}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {pay.method === "wallet" && pay.phoneNumber && <span>Phone: {pay.phoneNumber}</span>}
                      {pay.method === "bank" && (
                        <span>{pay.bankName}{pay.accountNumber ? ` · Acc: ${pay.accountNumber}` : ""}{pay.phoneNumber ? ` · Phone: ${pay.phoneNumber}` : ""}</span>
                      )}
                      {pay.accountHolderName && <span className="ml-2">Name: {pay.accountHolderName}</span>}
                    </div>
                  </div>
                  <Badge className={`text-xs ${STATUS_COLORS[pay.status] ?? ""}`} variant="outline">{pay.status}</Badge>
                </div>
                {pay.adminComment && <p className="text-xs text-muted-foreground bg-muted/40 rounded px-2 py-1 mb-2">Comment: {pay.adminComment}</p>}
                <div className="flex gap-2 items-center">
                  <Input
                    className="h-7 text-xs flex-1"
                    placeholder="Add comment (optional)..."
                    value={payComment[pay.id] ?? ""}
                    onChange={e => setPayComment(c => ({ ...c, [pay.id]: e.target.value }))}
                  />
                  <Button title={whoCan("paymentMethods.addComment")} size="sm" className="h-7 text-xs" onClick={() => addPaymentComment.mutate({ id: pay.id, comment: payComment[pay.id] || "" })} disabled={!canDo("paymentMethods.addComment") || addPaymentComment.isPending || !payComment[pay.id]}>Save Comment</Button>
                </div>
              </div>
            ))}
          </div>
        )}
       </DialogContent>
    </Dialog>

    {/* Resign On Spot Confirmation Dialog */}
    {/* These extra dialogs are siblings of the main dialog, inside the fragment */}
    <Dialog open={resignDialog} onOpenChange={setResignDialog}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-600">
            <UserX className="h-4 w-4" /> Mark as Resigned (On Spot)
          </DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground mb-3">
          This will immediately mark <strong>{agent.fullName}</strong> as resigned and revoke their portal access. They are not blacklisted — a resigned agent can be rehired later. This cannot be undone from here.
        </p>
        <div className="space-y-2">
          <DecisionReasonSelect kind="resigned" id="ops-resign-reason" value={separationCode} onChange={setSeparationCode} />
          <label className="text-xs font-medium text-muted-foreground">Notes (required)</label>
          <textarea
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm min-h-[80px] resize-none"
            placeholder="What happened, in a sentence or two…"
            value={separationReason}
            onChange={e => setSeparationReason(e.target.value)}
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => setResignDialog(false)}>Cancel</Button>
          <Button title={whoCan("separation.resignOnSpot")}
            className="bg-red-600 hover:bg-red-700 text-white"
            disabled={!canDo("separation.resignOnSpot") || !!decisionProblem("resigned", separationCode, separationReason) || resignOnSpot.isPending}
            onClick={() => resignOnSpot.mutate({ agentCode: agent.traineeCode, reason: separationReason.trim(), reasonCode: separationCode })}
          >
            Confirm Resignation
          </Button>
        </div>
      </DialogContent>
    </Dialog>

    {/* Terminate Agent Confirmation Dialog */}
    <Dialog open={terminateDialog} onOpenChange={setTerminateDialog}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-orange-600">
            <ShieldOff className="h-4 w-4" /> Terminate Agent
          </DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground mb-3">
          This will immediately terminate <strong>{agent.fullName}</strong> and revoke their portal access. This action cannot be undone.
        </p>
        <div className="space-y-2">
          <DecisionReasonSelect kind="terminated" id="ops-terminate-reason" value={separationCode} onChange={setSeparationCode} />
          <label className="text-xs font-medium text-muted-foreground">Notes (required)</label>
          <textarea
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm min-h-[80px] resize-none"
            placeholder="What happened, in a sentence or two…"
            value={separationReason}
            onChange={e => setSeparationReason(e.target.value)}
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => setTerminateDialog(false)}>Cancel</Button>
          <Button title={whoCan("separation.terminate")}
            className="bg-orange-600 hover:bg-orange-700 text-white"
            disabled={!canDo("separation.terminate") || !!decisionProblem("terminated", separationCode, separationReason) || terminateAgent.isPending}
            onClick={() => terminateAgent.mutate({ agentCode: agent.traineeCode, reason: separationReason.trim(), reasonCode: separationCode })}
          >
            Confirm Termination
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    {/* Reset Password Dialog */}
    <Dialog open={resetPwDialog} onOpenChange={(o) => { setResetPwDialog(o); if (!o) setNewPwResult(null); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><KeyRound className="h-4 w-4" /> Reset Portal Password</DialogTitle>
        </DialogHeader>
        {!newPwResult ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              This will generate a new random password for <strong>{agent.fullName}</strong> ({agent.traineeCode}). The agent will be required to change it on next login.
            </p>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" onClick={() => setResetPwDialog(false)}>Cancel</Button>
              <Button title={whoCan("agent.resetPassword")}
                onClick={() => resetPassword.mutate({ traineeCode: agent.traineeCode, candidateId: agent.candidateId })}
                disabled={!canDo("agent.resetPassword") || resetPassword.isPending}
                className="bg-blue-600 hover:bg-blue-700 text-white"
              >
                {resetPassword.isPending ? "Generating..." : "Generate New Password"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              ✓ Password reset successfully. Share the credentials below with the agent.
            </p>
            <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Agent ID</span>
                <span className="font-mono font-medium">{newPwResult.traineeCode}</span>
              </div>
              <div className="flex justify-between items-center text-sm">
                <span className="text-muted-foreground">New Password</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-medium text-primary">{newPwResult.password}</span>
                  <button onClick={copyPassword} className="text-muted-foreground hover:text-foreground transition-colors">
                    {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">The agent must change this password on their next login.</p>
            <Button className="w-full" onClick={() => { setResetPwDialog(false); setNewPwResult(null); }}>Done</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Campaign = {
  id: number;
  name: string;
  clientId?: number | null;
  minHeadcount: number;
  workDays: "all" | "weekdays";
  notes?: string | null;
};

type ClientItem = {
  id: number;
  name: string;
  shortCode: string;
  colorHex: string;
  isActive: boolean;
  /** Position-based client (Quantum): agents are grouped by job title, not campaign. */
  positionBased?: boolean;
  timeTrackingEnabled?: boolean;
};

type WorkforceAgent = {
  jobTitle?: string | null;
  isDemo?: boolean | null;
  id: number;
  traineeCode: string;
  candidateId: number;
  campaignId?: number | null;
  teamId?: number | null;
  campaignName?: string | null;
  fullName: string;
  alias?: string | null;
  email?: string | null;
  phone?: string | null;
  shiftHours?: string | null;
  teamLeader?: string | null;
  offDay1?: number | null;
  offDay2?: number | null;
  joinDate?: number | null;
  isActive: boolean;
  crdts?: string | null;
  agentStatus?: string | null;
  salarySettled?: boolean | null;
  dialerCredentials?: string | null;
  nestingStatus?: "nesting" | "active" | "senior" | null;
  workLocation?: string | null;
  avatarUrl?: string | null;
  nationalId?: string | null;
  nationalIdExpiry?: string | null;
  dateOfBirth?: string | null;
  gender?: string | null;
  nationality?: string | null;
  maritalStatus?: string | null;
  militaryStatus?: string | null;
  city?: string | null;
  profileLocked?: boolean | null;
};

type ForecastDay = {
  date: string;
  dayOfWeek: number;
  scheduled: number;
  approvedLeaves: number;
  projected: number;
};

// Batch 50: a new campaign is created under a client and given to a team ("" = the default team, Tanis).
const EMPTY_CAMPAIGN = { name: "", minHeadcount: "20", workDays: "all" as "all" | "weekdays", notes: "", clientId: "", teamId: "" };

// ─── Helpers ─────────────────────────────────────────────────────────────────
function to12h(time24: string): string {
  const [hStr, mStr] = time24.split(":");
  let h = parseInt(hStr, 10);
  const m = mStr ?? "00";
  const ampm = h >= 12 ? "PM" : "AM";
  if (h === 0) h = 12;
  else if (h > 12) h -= 12;
  return `${h}:${m} ${ampm}`;
}

function getWeekDates(weekOffset: number): string[] {
  const now = new Date();
  const day = now.getDay();
  const sunday = new Date(now);
  sunday.setDate(now.getDate() - day + weekOffset * 7);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(sunday);
    d.setDate(sunday.getDate() + i);
    return d.toISOString().slice(0, 10);
  });
}
function getMonthDates(year: number, month: number): string[] {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: daysInMonth }, (_, i) => {
    const d = new Date(year, month, i + 1);
    return d.toISOString().slice(0, 10);
  });
}
function formatDateLabel(dateStr: string): string {
  const d = new Date(dateStr + "T00:00:00");
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
type MultiBreakEntries = Record<string, Array<{ start: string; end: string }>>;
type BreakScheduleTabProps = {
  campaigns: Campaign[];
  agents: WorkforceAgent[];
  breakCampaignId: number | null;
  positionMode?: boolean;
  clientName?: string | null;
  setBreakCampaignId: (id: number | null) => void;
  breakAgentCode: string | null;
  setBreakAgentCode: (code: string | null) => void;
  breakWeekOffset: number;
  setBreakWeekOffset: (offset: number) => void;
  breakEntries: MultiBreakEntries;
  setBreakEntries: (entries: MultiBreakEntries) => void;
  quickFillStart: string;
  setQuickFillStart: (v: string) => void;
  quickFillEnd: string;
  setQuickFillEnd: (v: string) => void;
  upsertBreaks: ReturnType<typeof trpc.breakSchedule.upsert.useMutation>;
};
function BreakScheduleTab({
  campaigns, agents, breakCampaignId, setBreakCampaignId, positionMode, clientName,
  breakAgentCode, setBreakAgentCode, breakWeekOffset, setBreakWeekOffset,
  breakEntries, setBreakEntries, quickFillStart, setQuickFillStart,
  quickFillEnd, setQuickFillEnd, upsertBreaks,
}: BreakScheduleTabProps) {
  const [viewMode, setViewMode] = useState<"weekly" | "monthly">("weekly");
  const [monthYear, setMonthYear] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const weekDates = getWeekDates(breakWeekOffset);
  const weekStart = weekDates[0];
  const weekEnd = weekDates[6];
  const [monthY, monthM] = monthYear.split("-").map(Number);
  const monthDates = getMonthDates(monthY, monthM - 1);
  const monthStart = monthDates[0];
  const monthEnd = monthDates[monthDates.length - 1];
  const activeDates = viewMode === "weekly" ? weekDates : monthDates;
  const activeStart = viewMode === "weekly" ? weekStart : monthStart;
  const activeEnd = viewMode === "weekly" ? weekEnd : monthEnd;
  const campaignAgents = breakCampaignId
    ? agents.filter(a => a.campaignId === breakCampaignId && a.isActive)
    : [];
  const { data: existingBreaks = [], isFetching: breaksFetching, isSuccess: breaksLoaded } = trpc.breakSchedule.getByAgent.useQuery(
    { agentCode: breakAgentCode!, startDate: activeStart, endDate: activeEnd },
    { enabled: !!breakAgentCode }
  );
  const [synced, setSynced] = useState<string | null>(null);
  const syncKey = `${breakAgentCode}-${activeStart}-${viewMode}`;
  // Sync the editor ONLY after the server data for THIS key has arrived.
  // The old render-time sync ran while the query was still loading, filled the
  // grid from an empty array, and a Save then wiped the agent's real breaks.
  useEffect(() => {
    if (!breakAgentCode) return;
    if (breaksFetching || !breaksLoaded) return;
    if (synced === syncKey) return;
    setSynced(syncKey);
    const merged: MultiBreakEntries = {};
    for (const b of existingBreaks as Array<{ date: string; breakStart: string; breakEnd: string }>) {
      if (!merged[b.date]) merged[b.date] = [];
      merged[b.date].push({ start: b.breakStart, end: b.breakEnd });
    }
    setBreakEntries(merged);
  }, [syncKey, synced, breaksFetching, breaksLoaded, existingBreaks, breakAgentCode]);
  const editorReady = !breakAgentCode || (synced === syncKey && !breaksFetching);
  const addBreakToDay = (date: string) => {
    const existing = breakEntries[date] ?? [];
    setBreakEntries({ ...breakEntries, [date]: [...existing, { start: "", end: "" }] });
  };
  const updateSlot = (date: string, idx: number, field: "start" | "end", value: string) => {
    const slots = [...(breakEntries[date] ?? [])];
    slots[idx] = { ...slots[idx], [field]: value };
    setBreakEntries({ ...breakEntries, [date]: slots });
  };
  const removeSlot = (date: string, idx: number) => {
    const slots = (breakEntries[date] ?? []).filter((_, i) => i !== idx);
    const updated = { ...breakEntries };
    if (slots.length === 0) delete updated[date];
    else updated[date] = slots;
    setBreakEntries(updated);
  };
  const handleQuickFill = () => {
    const updated = { ...breakEntries };
    for (const date of activeDates) {
      updated[date] = [...(updated[date] ?? []), { start: quickFillStart, end: quickFillEnd }];
    }
    setBreakEntries(updated);
  };
  const handleSave = () => {
    if (!breakAgentCode) return;
    const entries = activeDates.map(date => ({
      agentCode: breakAgentCode,
      date,
      slots: (breakEntries[date] ?? [])
        .filter(s => s.start && s.end)
        .map(s => ({ breakStart: s.start, breakEnd: s.end })),
    }));
    upsertBreaks.mutate({ entries });
  };
  const weekLabel = (() => {
    const s = new Date(weekDates[0] + "T00:00:00");
    const e = new Date(weekDates[6] + "T00:00:00");
    return s.toLocaleDateString("en-US", { month: "short", day: "numeric" }) + " - " + e.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  })();
  const monthLabel = new Date(monthY, monthM - 1).toLocaleString("en-US", { month: "long", year: "numeric" });
  const totalSlots = Object.values(breakEntries).reduce((acc, slots) => acc + slots.length, 0);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-3 items-end">
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1 block">{positionMode ? "Client" : "Campaign"}</label>
          <select className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm min-w-[180px]"
            value={breakCampaignId ?? ""}
            onChange={e => { setBreakCampaignId(e.target.value ? Number(e.target.value) : null); setBreakAgentCode(null); setBreakEntries({}); }}>
            <option value="">{positionMode ? "Select client..." : "Select campaign..."}</option>
            {campaigns.map(c => <option key={c.id} value={c.id}>{positionMode ? (clientName ?? c.name) : c.name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground mb-1 block">Agent</label>
          <select className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm min-w-[200px]"
            value={breakAgentCode ?? ""}
            onChange={e => { setBreakAgentCode(e.target.value || null); setBreakEntries({}); }}
            disabled={!breakCampaignId}>
            <option value="">{breakCampaignId ? "Select agent..." : positionMode ? "Select client first" : "Select campaign first"}</option>
            {campaignAgents.map(a => <option key={a.traineeCode} value={a.traineeCode}>{a.fullName} ({a.traineeCode})</option>)}
          </select>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          <div className="flex rounded-md border border-input overflow-hidden">
            <button className={`px-3 py-1.5 text-xs font-medium transition-colors ${viewMode === "weekly" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
              onClick={() => { setViewMode("weekly"); setBreakEntries({}); setSynced(null); }}>Weekly</button>
            <button className={`px-3 py-1.5 text-xs font-medium transition-colors ${viewMode === "monthly" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
              onClick={() => { setViewMode("monthly"); setBreakEntries({}); setSynced(null); }}>Monthly</button>
          </div>
          {viewMode === "weekly" ? (
            <>
              <button className="p-1.5 rounded-md border border-input hover:bg-muted transition-colors"
                onClick={() => { setBreakWeekOffset(breakWeekOffset - 1); setBreakEntries({}); setSynced(null); }}>
                <ChevronLeft className="h-4 w-4" /></button>
              <span className="text-sm font-medium min-w-[200px] text-center">{weekLabel}</span>
              <button className="p-1.5 rounded-md border border-input hover:bg-muted transition-colors"
                onClick={() => { setBreakWeekOffset(breakWeekOffset + 1); setBreakEntries({}); setSynced(null); }}>
                <ChevronRight className="h-4 w-4" /></button>
            </>
          ) : (
            <>
              <button className="p-1.5 rounded-md border border-input hover:bg-muted transition-colors"
                onClick={() => { const d = new Date(monthY, monthM - 2); setMonthYear(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); setBreakEntries({}); setSynced(null); }}>
                <ChevronLeft className="h-4 w-4" /></button>
              <span className="text-sm font-medium min-w-[160px] text-center">{monthLabel}</span>
              <button className="p-1.5 rounded-md border border-input hover:bg-muted transition-colors"
                onClick={() => { const d = new Date(monthY, monthM); setMonthYear(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); setBreakEntries({}); setSynced(null); }}>
                <ChevronRight className="h-4 w-4" /></button>
            </>
          )}
        </div>
      </div>
      {!breakAgentCode ? (
        <div className="rounded-xl border border-dashed p-12 text-center text-muted-foreground">
          <Clock className="h-8 w-8 mx-auto mb-3 opacity-40" />
          <p className="text-sm">Select a campaign and agent to manage their break schedule</p>
        </div>
      ) : (
        <>
          <div className="rounded-xl border p-4 bg-muted/30">
            <p className="text-sm font-medium mb-1">Quick Fill</p>
            <p className="text-xs text-muted-foreground mb-3">Add one break slot to all {activeDates.length} days at once. Existing breaks are preserved.</p>
            <div className="flex flex-wrap gap-3 items-end">
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Break Start</label>
                <input type="time" className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={quickFillStart} onChange={e => setQuickFillStart(e.target.value)} />
              </div>
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Break End</label>
                <input type="time" className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={quickFillEnd} onChange={e => setQuickFillEnd(e.target.value)} />
              </div>
              <Button size="sm" variant="outline" onClick={handleQuickFill} className="gap-1.5">
                <RefreshCw className="h-3.5 w-3.5" /> Add to All Days
              </Button>
            </div>
          </div>
          <div className="space-y-3">
            {activeDates.map((date, dayIdx) => {
              const slots = breakEntries[date] ?? [];
              return (
                <div key={date} className="rounded-xl border overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2.5 bg-muted/40 border-b">
                    <span className="text-sm font-semibold">{formatDateLabel(date)}</span>
                    <button className="flex items-center gap-1 text-xs font-medium text-primary hover:text-primary/80 transition-colors" onClick={() => addBreakToDay(date)}>
                      <span className="text-base leading-none">+</span> Add Break
                    </button>
                  </div>
                  {slots.length === 0 ? (
                    <div className="px-4 py-3 text-xs text-muted-foreground italic">No breaks scheduled</div>
                  ) : (
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/20">
                          <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground w-8">#</th>
                          <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground">Start</th>
                          <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground">End</th>
                          <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground">Preview</th>
                          <th className="px-4 py-2 w-8"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {slots.map((slot, slotIdx) => (
                          <tr key={slotIdx} className="border-b last:border-0">
                            <td className="px-4 py-2 text-xs text-muted-foreground">{slotIdx + 1}</td>
                            <td className="px-4 py-2">
                              <input type="time" className="h-8 rounded-md border border-input bg-background px-2 py-1 text-sm" value={slot.start} onChange={e => updateSlot(date, slotIdx, "start", e.target.value)} />
                            </td>
                            <td className="px-4 py-2">
                              <input type="time" className="h-8 rounded-md border border-input bg-background px-2 py-1 text-sm" value={slot.end} onChange={e => updateSlot(date, slotIdx, "end", e.target.value)} />
                            </td>
                            <td className="px-4 py-2 text-muted-foreground text-xs">
                              {slot.start && slot.end ? `${to12h(slot.start)} - ${to12h(slot.end)}` : ""}
                            </td>
                            <td className="px-4 py-2">
                              <button className="text-red-500 hover:text-red-700 transition-colors" onClick={() => removeSlot(date, slotIdx)}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex justify-end">
            <Button onClick={handleSave} disabled={upsertBreaks.isPending || !editorReady} className="gap-1.5">
              <CheckCircle2 className="h-4 w-4" />
              {upsertBreaks.isPending ? "Saving..." : `Save Break Schedule${totalSlots > 0 ? ` (${totalSlots} slot${totalSlots !== 1 ? "s" : ""})` : ""}`}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export default function Operations() {
  const utils = trpc.useUtils();
  const [activeTab, setActiveTab] = useState<"agents" | "campaigns" | "forecast" | "plan" | "breaks">("agents");
  // Break schedule state
  const [breakCampaignId, setBreakCampaignId] = useState<number | null>(null);
  const [breakAgentCode, setBreakAgentCode] = useState<string | null>(null);
  const [breakWeekOffset, setBreakWeekOffset] = useState(0);
  const [breakEntries, setBreakEntries] = useState<MultiBreakEntries>({});
  const [quickFillStart, setQuickFillStart] = useState("14:00");
  const [quickFillEnd, setQuickFillEnd] = useState("14:30");
  const upsertBreaks = trpc.breakSchedule.upsert.useMutation({
    onSuccess: () => { toast.success("Break schedule saved"); utils.breakSchedule.getByAgent.invalidate(); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const [, navigate] = useLocation();
  const [planCampaignId, setPlanCampaignId] = useState<number | null>(null);
  const [planWeekOffset, setPlanWeekOffset] = useState(0);
  const [selectedCampaignId, setSelectedCampaignId] = useState<number | "all">("all");
  const [clientFilter, setClientFilter] = useState<number | "all">("all");

  const { user: _opsUser } = useAuth();
  const _opsRole = (_opsUser as { role?: string } | null)?.role ?? "";
  const canWriteTeams = ["owner", "admin", "hr", "manager", "ops_manager"].includes(_opsRole);
  const canDeleteTeams = ["owner", "admin"].includes(_opsRole);
  const [selectedPosition, setSelectedPosition] = useState<string | "all">("all");
  const [search, setSearch] = useState("");
  const [tlFilter, setTlFilter] = useState<string>("all");
  // Batch 32: the selected team scopes EVERY tab (agents, forecast, operation plan, break schedule).
  // "all" = no team selected, "none" = agents with no team, otherwise a team id.
  const [teamFilter, setTeamFilter] = useState<string>("all");
  const [agentStatusFilter, setAgentStatusFilter] = useState<"active" | "all">("active");
  const searchStr = useSearch();
  // Read highlight from URL param — if present, save to sessionStorage so it persists after back navigation
  const urlHighlight = new URLSearchParams(searchStr).get("highlight");
  if (urlHighlight) sessionStorage.setItem("ops_highlight", urlHighlight);
  const storedHighlight = sessionStorage.getItem("ops_highlight") ?? "";
  const highlightCodes = new Set(storedHighlight.split(",").filter(Boolean));
  const isHighlightMode = highlightCodes.size > 0;
  // Note: Resigned and terminated agents are managed in Former Agents (/former-agents), not here.

  // Data
  const { data: campaigns = [], isLoading: loadingCampaigns } = trpc.campaigns.list.useQuery();

  const { data: teamsList = [], error: teamsError, isSuccess: teamsLoaded, isFetching: teamsFetching, refetch: refetchTeams } = trpc.teams.list.useQuery(
    typeof clientFilter === "number" ? { clientId: clientFilter } : undefined
  );
  // Batch 41: a team belongs to its client and covers all of its campaigns — only a change of client clears it.
  useEffect(() => { setTeamFilter("all"); }, [clientFilter]);
  useEffect(() => {
    // The query's default empty array is not evidence that a selected team vanished.
    if (!teamsLoaded || teamsFetching || teamsError || teamFilter === "all" || teamFilter === "none") return;
    if (!teamsList.some(team => String(team.id) === teamFilter)) setTeamFilter("all");
  }, [teamsList, teamsLoaded, teamsFetching, teamsError, teamFilter]);
  const selectedTeam = teamFilter !== "all" && teamFilter !== "none" ? (teamsList.find(team => String(team.id) === teamFilter) ?? null) : null;
  // Batch 46: every team is its own unit. `teamArg` is what the plan and forecast are asked for — a team id, the
  // default team (Tanis = agents in no team), or nothing when all teams are shown.
  const teamArg = selectedTeam ? { teamId: selectedTeam.id } : teamFilter === "none" ? { noTeam: true } : {};
  const pickedTeamName = selectedTeam?.name ?? (teamFilter === "none" ? DEFAULT_TEAM_NAME : null);
  const teamCampaigns = selectedTeam ? teamCampaignIds(selectedTeam) : [];
  // The campaign shown for the picked team: its only campaign if it has one; never a campaign left over from
  // another team; otherwise whatever the tab's own picker says.
  const campaignForTeam = (chosen: number | null) => {
    if (!selectedTeam) return chosen;
    if (selectedTeam.campaignId) return selectedTeam.campaignId;
    if (teamCampaigns.length === 1) return teamCampaigns[0]!;
    if (teamCampaigns.length > 1 && chosen != null && !teamCampaigns.includes(chosen)) return null;
    return chosen;
  };
  const teamHasOneCampaign = !!selectedTeam && (!!selectedTeam.campaignId || teamCampaigns.length === 1);
  const effPlanCampaignId = campaignForTeam(planCampaignId);
  const { data: operationPlan, isLoading: loadingPlan } = trpc.campaigns.getOperationPlan.useQuery(
    { campaignId: effPlanCampaignId!, weekOffset: planWeekOffset, ...teamArg },
    { enabled: effPlanCampaignId != null }
  );
  const applyTeamDefaultsMut = trpc.teams.applyDefaults.useMutation({
    onSuccess: (res) => { utils.workforce.list.invalidate(); toast.success(`Team lead and off days given to ${res.updated} ${res.updated === 1 ? "agent" : "agents"}`); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const createTeamMut = trpc.teams.create.useMutation({ onSuccess: () => { refetchTeams(); setTeamDialog(false); toast.success("Team created"); }, onError: (e) => toast.error(getErrorMessage(e)) });
  const updateTeamMut = trpc.teams.update.useMutation({ onSuccess: (_res, vars) => {
      refetchTeams(); setTeamDialog(false); toast.success("Team updated");
      if (applyTeamToAgents && (vars.teamLeader || vars.offDay1 != null)) applyTeamDefaultsMut.mutate({ id: vars.id });
    }, onError: (e) => toast.error(getErrorMessage(e)) });
  const deleteTeamMut = trpc.teams.delete.useMutation({ onSuccess: () => { refetchTeams(); toast.success("Team deleted"); }, onError: (e) => toast.error(getErrorMessage(e)) });
  const assignAgentTeamMut = trpc.teams.assignAgent.useMutation({ onSuccess: (res) => { refetchTeams(); utils.workforce.list.invalidate(); toast.success(res.inherited.length ? "Agent assigned — now follows the team's team lead and off days" : "Agent assigned"); }, onError: (e) => toast.error(getErrorMessage(e)) });
  const [teamDialog, setTeamDialog] = useState(false);
  // Batch 47: the default team (Tanis) has its own minimum headcount, team lead and off days.
  const [defaultTeamDialog, setDefaultTeamDialog] = useState(false);
  const { data: defaultTeam = null } = trpc.teams.defaultSettings.useQuery({ clientId: typeof clientFilter === "number" ? clientFilter : 0 }, { enabled: typeof clientFilter === "number" });
  /** The minimum headcount of the team the page is showing — a named team's, or the default team's when set. */
  const pickedTeamMin: number | null = selectedTeam ? selectedTeam.minHeadcount : teamFilter === "none" ? (defaultTeam?.minHeadcount ?? null) : null;
  const { data: teamRoster = [], error: teamRosterError, isLoading: teamRosterLoading } = trpc.workforce.list.useQuery({ includeFormer: true }, { enabled: activeTab === "campaigns" || teamDialog });
  const [editingTeam, setEditingTeam] = useState<{ id: number; name: string; clientId: number | null; campaignId: number | null } | null>(null);
  // Batch 39: a team has its own team lead and weekly off days.
  const [teamForm, setTeamForm] = useState({ name: "", campaignIds: [] as number[], minHeadcount: "1", notes: "", teamLeader: "", offDay1: "", offDay2: "" });
  // Batch 41: opening the team dialog from anywhere on the page.
  const openNewTeam = () => { setEditingTeam(null); setTeamForm({ name: "", campaignIds: [], minHeadcount: "1", notes: "", teamLeader: "", offDay1: "", offDay2: "" }); setTeamDialog(true); };
  const openEditTeam = (team: OverviewTeam) => {
    setEditingTeam({ id: team.id, name: team.name, clientId: team.clientId ?? null, campaignId: team.campaignId ?? null });
    setTeamForm({ name: team.name, campaignIds: teamCampaignIds(team), minHeadcount: String(team.minHeadcount), notes: (team as { notes?: string | null }).notes ?? "", teamLeader: team.teamLeader ?? "", offDay1: team.offDay1 == null ? "" : String(team.offDay1), offDay2: team.offDay2 == null ? "" : String(team.offDay2) });
    setTeamDialog(true);
  };
  const [applyTeamToAgents, setApplyTeamToAgents] = useState(true);
  const { data: tlDirectory = [] } = trpc.settings.listTeamLeaders.useQuery();
  const { data: clients = [] } = trpc.clients.list.useQuery();
  // No "All Clients" view any more — Apello and Quantum are separate worlds. Default to the first active client.
  useEffect(() => {
    if (clientFilter === "all" && (clients as ClientItem[]).length > 0) {
      const active = (clients as ClientItem[]).filter(c => c.isActive);
      const first = active.find(c => !c.positionBased) ?? active[0];
      if (first) setClientFilter(first.id);
    }
  }, [clients, clientFilter]);
  const { data: agents = [], isLoading: loadingAgents } = trpc.workforce.list.useQuery({
    campaignId: selectedCampaignId === "all" ? undefined : selectedCampaignId,
  });
  // Demo/test accounts (isDemo) stay visible in the table (so credentials can be generated) but NEVER count in headcount.
  // Headcount = WORKING agents: agentStatus "active" too, not just isActive —
  // frozen/on-notice agents made the chips disagree by one with the server's
  // positions table (isActive && agentStatus === "active") on the same page.
  const headcountAgents = useMemo(() => (agents as WorkforceAgent[]).filter(a => !a.isDemo && a.agentStatus === "active"), [agents]);
  const [forecastCampaignId, setForecastCampaignId] = useState<number | null>(null);
  const effForecastCampaignId = campaignForTeam(forecastCampaignId);
  const { data: forecast = [], isLoading: loadingForecast } = trpc.campaigns.headcountForecast.useQuery(
    { campaignId: effForecastCampaignId!, ...teamArg },
    { enabled: effForecastCampaignId != null }
  );

  // Campaign CRUD
  const [campaignDialog, setCampaignDialog] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<Campaign | null>(null);
  const [campaignForm, setCampaignForm] = useState(EMPTY_CAMPAIGN);
  const newCampaignClientId = campaignForm.clientId ? Number(campaignForm.clientId) : null;
  const { data: newCampaignTeams = [] } = trpc.teams.list.useQuery(newCampaignClientId != null ? { clientId: newCampaignClientId } : undefined, { enabled: campaignDialog && !editingCampaign && newCampaignClientId != null });
  /** A new campaign starts from the client and team that are on screen. */
  const newCampaignDefaults = () => ({ ...EMPTY_CAMPAIGN, clientId: typeof clientFilter === "number" ? String(clientFilter) : "", teamId: selectedTeam ? String(selectedTeam.id) : "" });
  const createCampaign = trpc.campaigns.create.useMutation({
    onSuccess: (res, vars) => {
      utils.campaigns.list.invalidate(); utils.teams.list.invalidate();
      toast.success(`Campaign created — team ${res?.teamName ?? DEFAULT_TEAM_NAME}. Next: add its agents and working hours.`);
      setCampaignDialog(false); setCampaignForm(EMPTY_CAMPAIGN);
      // Land on the new campaign, under its client, so it is in front of you.
      if (vars.clientId != null) setClientFilter(vars.clientId);
      if (res?.id) setSelectedCampaignId(res.id);
    },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const updateCampaign = trpc.campaigns.update.useMutation({
    onSuccess: () => { utils.campaigns.list.invalidate(); toast.success("Campaign updated"); setCampaignDialog(false); setEditingCampaign(null); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const deleteCampaign = trpc.campaigns.delete.useMutation({
    onSuccess: () => { utils.campaigns.list.invalidate(); toast.success("Campaign deleted"); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });

  // Agent edit
  const [editDialog, setEditDialog] = useState(false);
  const [editingAgent, setEditingAgent] = useState<WorkforceAgent | null>(null);
  type EditForm = {
    fullName?: string; alias?: string; email?: string; phone?: string;
    campaignId?: string; shiftHours?: string; teamLeader?: string;
    offDay1?: string; offDay2?: string; joinDateStr?: string; isActive?: boolean;
    crdts?: string;
    workLocation?: string;
    nationalId?: string;
    nationalIdExpiry?: string;
    dateOfBirth?: string;
    gender?: string;
    nationality?: string;
    maritalStatus?: string;
    militaryStatus?: string;
    city?: string;
    profileLocked?: boolean;
    jobTitle?: string;
  };
  const [editForm, setEditForm] = useState<EditForm>({});
  // Is the agent being edited (by its chosen campaign) under a position-based client?
  const editPickedClient = clientForPickerValue(String(editForm.campaignId ?? ""), clients as ClientItem[], campaigns as Campaign[]);
  const editIsPositionBased = !!editPickedClient?.positionBased;
  // Managed positions for the client being edited (edit dialog) and for the selected client (cards / manage panel)
  const editClientId = editPickedClient?.id ?? null;
  const { data: editPositions = [] } = trpc.clients.positions.useQuery({ clientId: editClientId! }, { enabled: editIsPositionBased && editClientId != null });
  const [exitAgent, setExitAgent] = useState<WorkforceAgent | null>(null);
  const { data: pendingChecklistAgents = [] } = trpc.exit.pendingChecklist.useQuery();
  const markSettled = trpc.exit.markSettled.useMutation({
    onSuccess: () => { utils.workforce.list.invalidate(); toast.success("Salary marked as settled."); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const updateAgent = trpc.workforce.update.useMutation({
    onSuccess: (res) => {
      utils.workforce.list.invalidate(); toast.success("Agent updated"); setEditDialog(false);
      // Batch 52: anything unusual the server did or noticed is shown, and stays until dismissed.
      for (const w of ((res as { warnings?: string[] } | undefined)?.warnings ?? [])) toast.warning(w, { duration: Infinity, closeButton: true });
    },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  // Batch 11 (AUX-01): mustLogAux toggle (admin only)
  const setMustLogAux = trpc.timeTracking.setMustLogAux.useMutation({
    onSuccess: (_d, v) => { utils.workforce.list.invalidate(); toast.success(v.mustLogAux ? "Agent must now log AUX (managed attendance)" : "AUX flag removed — agent uses normal Time Tracking"); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  // #5 — CRDTS reuse detection + archive
  const [crdtsOverride, setCrdtsOverride] = useState(false);
  const archiveHandover = trpc.crdtsArchive.archiveHandover.useMutation({
    onError: (e) => toast.error("CRDTS handover failed: " + getErrorMessage(e)),
  });
  const crdtsChanged = !!editForm.crdts && editForm.crdts.trim() !== (editingAgent?.crdts ?? "").trim();
  const { data: crdtsReuse } = trpc.crdtsArchive.checkReuse.useQuery(
    { crdts: (editForm.crdts ?? "").trim(), excludeCode: editingAgent?.traineeCode },
    { enabled: crdtsChanged }
  );
  const crdtsConflict = crdtsReuse && "conflict" in crdtsReuse && crdtsReuse.conflict ? crdtsReuse : null;

  // Add Agent to Operations
  const [addAgentDialog, setAddAgentDialog] = useState(false);
  // Export modal state
  const EXPORT_COLUMNS = [
    { key: "traineeCode", label: "Agent Code" },
    { key: "fullName", label: "Full Name" },
    { key: "alias", label: "Alias" },
    { key: "crdts", label: "CRDTS" },
    { key: "campaignName", label: "Campaign / Position" },
    { key: "shiftHours", label: "Shift Hours" },
    { key: "teamLeader", label: "Team Leader" },
    { key: "offDay1", label: "Off Day 1" },
    { key: "offDay2", label: "Off Day 2" },
    { key: "joinDate", label: "Join Date" },
    { key: "agentStatus", label: "Status" },
    { key: "phone", label: "Phone" },
    { key: "email", label: "Email" },
    { key: "dialerCredentials", label: "Dialer Credentials" },
  ] as const;
  type ExportColumnKey = typeof EXPORT_COLUMNS[number]["key"];
  const [showExportModal, setShowExportModal] = useState(false);
  const [selectedExportCols, setSelectedExportCols] = useState<Set<ExportColumnKey>>(
    new Set(["fullName", "alias", "crdts"] as ExportColumnKey[])
  );
  function toggleExportCol(key: ExportColumnKey) {
    setSelectedExportCols(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  function getAgentFieldValue(a: WorkforceAgent, key: ExportColumnKey): string {
    switch (key) {
      case "traineeCode": return a.traineeCode;
      case "fullName": return a.fullName;
      case "alias": return a.alias ?? "";
      case "crdts": return a.crdts ?? "";
      case "campaignName": return a.campaignName ?? "";
      case "shiftHours": return a.shiftHours ?? "";
      case "teamLeader": return a.teamLeader ?? "";
      case "offDay1": return a.offDay1 != null ? DAYS[a.offDay1] : "";
      case "offDay2": return a.offDay2 != null ? DAYS[a.offDay2] : "";
      case "joinDate": return a.joinDate ? new Date(a.joinDate).toLocaleDateString("en-US") : "";
      case "agentStatus": return a.agentStatus ?? "active";
      case "phone": return a.phone ?? "";
      case "email": return a.email ?? "";
      case "dialerCredentials": return a.dialerCredentials ?? "";
      default: return "";
    }
  }
  function runExport() {
    // Test accounts never leave the Hub in an export.
    const exportAgents = filteredAgents.filter(a => !a.isDemo);
    if (exportAgents.length === 0) { toast.error("No agents to export"); return; }
    if (selectedExportCols.size === 0) { toast.error("Select at least one column"); return; }
    const orderedCols = EXPORT_COLUMNS.filter(c => selectedExportCols.has(c.key));
    const headers = orderedCols.map(c => c.label);
    const rows = (exportAgents as WorkforceAgent[]).map(a => orderedCols.map(c => getAgentFieldValue(a, c.key)));
    const csv = toCsv([headers, ...rows]); // Batch 74 (S7): names and aliases are written as text, never run as formulas
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a2 = document.createElement("a");
    a2.href = url; a2.download = `agents-${new Date().toISOString().slice(0,10)}.csv`; a2.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${exportAgents.length} agents (${orderedCols.length} columns)`);
    setShowExportModal(false);
  }

  type AddAgentForm = { candidateId: string; traineeCode: string; fullName: string; alias: string; campaignId: string; shiftHours: string; teamLeader: string; offDay1: string; offDay2: string; dialerCredentials: string; jobTitle: string; };
  const EMPTY_ADD_FORM: AddAgentForm = { candidateId: '', traineeCode: '', fullName: '', alias: '', campaignId: '', shiftHours: '', teamLeader: '', offDay1: '', offDay2: '', dialerCredentials: '', jobTitle: '' };
  const [addAgentForm, setAddAgentForm] = useState<AddAgentForm>(EMPTY_ADD_FORM);
  // Client of the campaign picked in the Add Agent dialog (position-based → Position select, no Team Leader)
  const addClient = clientForPickerValue(addAgentForm.campaignId, clients as ClientItem[], campaigns as Campaign[]);
  const resolveCampaignId = useResolveCampaignId();
  const addIsPositionBased = !!addClient?.positionBased;
  const { data: addPositions = [] } = trpc.clients.positions.useQuery({ clientId: addClient?.id ?? 0 }, { enabled: addIsPositionBased });
  const { data: eligibleCandidates = [] } = trpc.workforce.getEligibleCandidates.useQuery(undefined, { enabled: addAgentDialog });
  const { data: nextTraineeCodeData, isLoading: nextCodeLoading } = trpc.workforce.nextTraineeCode.useQuery(
    undefined,
    { enabled: addAgentDialog, staleTime: 0 }
  );
  // Auto-fill traineeCode when dialog opens and no candidate pre-selected
  const prevNextCode = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (addAgentDialog && nextTraineeCodeData && nextTraineeCodeData !== prevNextCode.current) {
      prevNextCode.current = nextTraineeCodeData;
      setAddAgentForm(f => (f.traineeCode ? f : { ...f, traineeCode: nextTraineeCodeData }));
    }
    if (!addAgentDialog) { prevNextCode.current = undefined; }
  }, [addAgentDialog, nextTraineeCodeData]);
  const generateUniqueId = trpc.workforce.generateUniqueId.useMutation({
    onSuccess: (data) => {
      setAddAgentForm(f => ({ ...f, traineeCode: data.code }));
      toast.success(`Generated unique ID: ${data.code}`);
    },
    onError: (e) => toast.error(getErrorMessage(e)),
  });

  const createWorkforceAgent = trpc.workforce.create.useMutation({
    onSuccess: () => {
      utils.workforce.list.invalidate();
      toast.success('Agent added to Operations');
      setAddAgentDialog(false);
      setAddAgentForm(EMPTY_ADD_FORM);
    },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  // Bulk Generate Credentials
  const [bulkCredDialog, setBulkCredDialog] = useState(false);
  const [bulkCredResults, setBulkCredResults] = useState<Array<{ fullName: string; traineeCode: string; password: string }>>([]);
  const bulkGenerateCreds = trpc.workforce.bulkGenerateCredentials.useMutation({
    onSuccess: (data) => {
      setBulkCredResults(data.credentials);
      const skipped = (data as { skippedExisting?: number }).skippedExisting ?? 0;
      toast.success(`Generated credentials for ${data.generated} agent(s)${skipped ? ` — ${skipped} skipped (already have a login)` : ""}`);
    },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const downloadCredentialsCSV = () => {
    const header = "Agent Name,Agent Code,Password";
    const rows = bulkCredResults.map(r => `"${r.fullName}","${r.traineeCode}","${r.password}"`);
    const csv = [header, ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "tanis_agent_credentials.csv"; a.click();
    URL.revokeObjectURL(url);
  };


  const uniqueTLs = useMemo(() => {
    const tls = new Set<string>();
    (agents as WorkforceAgent[]).forEach(a => { if (a.teamLeader) tls.add(a.teamLeader); });
    return Array.from(tls).sort();
  }, [agents]);

  // Campaigns filtered by selected client
  const visibleCampaigns = clientFilter === "all"
    ? (campaigns as Campaign[])
    : (campaigns as Campaign[]).filter(c => c.clientId === clientFilter);
  const visibleCampaignIds = new Set(visibleCampaigns.map(c => c.id));
  // Position-based client (e.g. Quantum): one client, many positions — group by job title instead of campaign.
  const selectedClient = clientFilter === "all" ? null : (clients as ClientItem[]).find(c => c.id === clientFilter) ?? null;
  const positionMode = !!selectedClient?.positionBased;
  useEffect(() => {
    if (positionMode && (activeTab === "campaigns" || activeTab === "forecast")) setActiveTab("agents");
  }, [positionMode, activeTab]);
  // Switching client: drop any plan / break selection that belonged to the other client's campaigns.
  useEffect(() => { setPlanCampaignId(null); setBreakCampaignId(null); setBreakAgentCode(null); }, [clientFilter]);
  // Batch 32: picking a team points the break schedule at that team's campaign and clears the agent picked before.
  const selectedTeamId = selectedTeam?.id ?? null;
  const selectedTeamCampaignId = selectedTeam?.campaignId ?? null;
  useEffect(() => {
    if (selectedTeamId == null) return;
    if (selectedTeamCampaignId != null) setBreakCampaignId(selectedTeamCampaignId);
    setBreakAgentCode(null); setBreakEntries({});
  }, [selectedTeamId, selectedTeamCampaignId]);
  // Managed position list for the selected (position-based) client
  const { data: clientPositions = [], refetch: refetchPositions } = trpc.clients.positions.useQuery(
    { clientId: typeof clientFilter === "number" ? clientFilter : 0, includeInactive: true },
    { enabled: positionMode && typeof clientFilter === "number" }
  );
  const [managePositions, setManagePositions] = useState(false);
  const [newPositionName, setNewPositionName] = useState("");
  const createPosition = trpc.clients.createPosition.useMutation({
    onSuccess: (r) => { refetchPositions(); setNewPositionName(""); toast.success(r.reactivated ? "Position re-activated" : "Position added"); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const updatePosition = trpc.clients.updatePosition.useMutation({
    onSuccess: () => { refetchPositions(); utils.workforce.list.invalidate(); toast.success("Position updated"); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  // Cards: every ACTIVE managed position (even with 0 agents) + any title still in use that isn't in the list + "No position set".
  const positions = positionMode
    ? (() => {
        const inUse = headcountAgents
          .filter(a => a.isActive && a.campaignId != null && visibleCampaignIds.has(a.campaignId))
          .map(a => (a.jobTitle ?? "").trim() || "No position set");
        const managed = (clientPositions as Array<{ name: string; isActive: boolean }>).filter(p => p.isActive).map(p => p.name);
        const extra = Array.from(new Set(inUse)).filter(t => !managed.some(m => m.toLowerCase() === t.toLowerCase()));
        return [...managed, ...extra.filter(t => t !== "No position set").sort(), ...(extra.includes("No position set") ? ["No position set"] : [])];
      })()
    : [];

  /** Batch 50: ONE test for "is this agent in the team that is picked". Tanis (the default team) = no team, or a
   *  team that has been switched off — the same people its box counts. Used by the table, the cards and the totals. */
  const activeTeamIds = new Set(teamsList.filter(t => t.isActive).map(t => t.id));
  const inShownTeam = (a: { teamId?: number | null }) => teamFilter === "all" ? true
    : teamFilter === "none" ? (a.teamId == null || !activeTeamIds.has(a.teamId))
    : String(a.teamId ?? "") === teamFilter;
  /** The campaign cards under a picked team: that team's campaigns only (a team with no list has all of them). */
  const shownTeamCampaignIds = selectedTeam ? teamCampaignIds(selectedTeam) : [];
  const cardCampaigns = shownTeamCampaignIds.length ? visibleCampaigns.filter(c => shownTeamCampaignIds.includes(c.id)) : visibleCampaigns;
  const filteredAgents = (agents as WorkforceAgent[]).filter(a => {
    const q = search.toLowerCase();
    const matchesSearch = !q ||
      a.fullName.toLowerCase().includes(q) ||
      (a.jobTitle ?? "").toLowerCase().includes(q) ||
      a.traineeCode.toLowerCase().includes(q) ||
      (a.alias ?? "").toLowerCase().includes(q) ||
      (a.crdts ?? "").toLowerCase().includes(q);
    const matchesTL = tlFilter === "all" || a.teamLeader === tlFilter;
    const matchesTeam = inShownTeam(a);
    const status = a.agentStatus ?? "active";
    // Operations only shows active, frozen, or inactive agents — resigned/terminated go to Former Agents
    if (status === "resigned" || status === "terminated" || status === "blacklisted") return false;
    const matchesStatus = agentStatusFilter === "all" || status === agentStatusFilter;
    // Client filter: when "all campaigns" + a client is selected, restrict to that client's campaigns
    const matchesClient = clientFilter === "all" || selectedCampaignId !== "all"
      ? true
      : (a.campaignId != null && visibleCampaignIds.has(a.campaignId));
    const matchesPosition = !positionMode || selectedPosition === "all" || ((a.jobTitle ?? "").trim() || "No position set") === selectedPosition;
    return matchesSearch && matchesTL && matchesTeam && matchesStatus && matchesClient && matchesPosition;
  });

  // Former agents (resigned/terminated/blacklisted) still visible ONLY because salary isn't settled
  const pendingPayout = (agents as WorkforceAgent[]).filter(a =>
    (a.agentStatus === "resigned" || a.agentStatus === "terminated" || a.agentStatus === "blacklisted") && a.salarySettled === false
  );

  const openEditAgent = (agent: WorkforceAgent) => {
    setEditingAgent(agent);
    setEditForm({
      fullName: agent.fullName ?? "",
      alias: agent.alias ?? "",
      email: agent.email ?? "",
      phone: agent.phone ?? "",
      campaignId: agent.campaignId?.toString() ?? "",
      shiftHours: agent.shiftHours ?? "",
      teamLeader: agent.teamLeader ?? "",
      offDay1: agent.offDay1?.toString() ?? "",
      offDay2: agent.offDay2?.toString() ?? "",
      joinDateStr: agent.joinDate ? new Date(agent.joinDate).toISOString().slice(0, 10) : "",
      isActive: agent.isActive,
      crdts: agent.crdts ?? "",
      workLocation: agent.workLocation ?? "office",
      nationalId: agent.nationalId ?? "",
      nationalIdExpiry: agent.nationalIdExpiry ?? "",
      dateOfBirth: agent.dateOfBirth ?? "",
      gender: agent.gender ?? "",
      nationality: agent.nationality ?? "",
      maritalStatus: agent.maritalStatus ?? "",
      militaryStatus: agent.militaryStatus ?? "",
      city: agent.city ?? "",
      profileLocked: agent.profileLocked ?? false,
      jobTitle: agent.jobTitle ?? "",
      // Batch 10 (HR-03): these were shown but never loaded, so every save looked blank and nothing stuck.
      ...({
        contractEndDate: (agent as { contractEndDate?: string | null }).contractEndDate ?? "",
        probationEndDate: (agent as { probationEndDate?: string | null }).probationEndDate ?? "",
        isOnProbation: !!(agent as { isOnProbation?: boolean | null }).isOnProbation,
        rehireEligible: (agent as { rehireEligible?: boolean | null }).rehireEligible ?? true,
        rehireNote: (agent as { rehireNote?: string | null }).rehireNote ?? "",
      } as Record<string, unknown>),
    });
    setEditDialog(true);
  };

  const handleSaveAgent = async () => {
    if (!editingAgent) return;
    // Batch 9: a client picked before it had a campaign → create/get its campaign first.
    let resolvedCampaignId: number | undefined;
    try { resolvedCampaignId = await resolveCampaignId(String(editForm.campaignId ?? "")); }
    catch (e) { toast.error(getErrorMessage(e)); return; }
    // #5 — CRDTS reuse guard
    if (crdtsConflict) {
      if (!crdtsConflict.inactive) { toast.error("That CRDTS belongs to an active agent — free it up first."); return; }
      if (!crdtsOverride) { toast.error("Tick the reassign box to take this CRDTS from the previous (departed) holder."); return; }
      // Archive handover first — updateAgent fires only on success to avoid race condition
      const agentPayload = buildAgentPayload(resolvedCampaignId);
      archiveHandover.mutate(
        { crdts: (editForm.crdts ?? "").trim(), previousCode: (crdtsConflict as { holder: { traineeCode?: string } }).holder.traineeCode ?? undefined, newCode: editingAgent.traineeCode },
        { onSuccess: () => updateAgent.mutate(agentPayload) }
      );
      return;
    }
    updateAgent.mutate(buildAgentPayload(resolvedCampaignId));
  };

  const buildAgentPayload = (resolvedCampaignId?: number) => {
    if (!editingAgent) throw new Error("No editing agent");
    return {
      traineeCode: editingAgent.traineeCode,
      fullName: editForm.fullName || undefined,
      alias: editForm.alias || undefined,
      email: editForm.email || undefined,
      phone: editForm.phone || undefined,
      campaignId: editForm.campaignId ? resolvedCampaignId : undefined,
      shiftHours: editForm.shiftHours || undefined,
      teamLeader: editForm.teamLeader || undefined,
      offDay1: editForm.offDay1 !== "" && editForm.offDay1 !== undefined ? Number(editForm.offDay1) : undefined,
      offDay2: editForm.offDay2 !== "" && editForm.offDay2 !== undefined ? Number(editForm.offDay2) : undefined,
      joinDate: editForm.joinDateStr ? new Date(editForm.joinDateStr).getTime() : undefined,
      isActive: editForm.isActive,
      crdts: editForm.crdts || undefined,
      jobTitle: editForm.jobTitle !== undefined ? editForm.jobTitle.trim() : undefined, // "" clears the position
      workLocation: (editForm.workLocation as "office" | "wfh" | undefined) || undefined,
      nationalId: editForm.nationalId || undefined,
      nationalIdExpiry: editForm.nationalIdExpiry || undefined,
      // Batch 10 (HR-03): sent as typed ("" clears on the server) so contract / probation / rehire edits are saved.
      contractEndDate: (editForm as Record<string,unknown>).contractEndDate as string | undefined,
      probationEndDate: (editForm as Record<string,unknown>).probationEndDate as string | undefined,
      isOnProbation: (editForm as Record<string,unknown>).isOnProbation as boolean | undefined,
      rehireEligible: (editForm as Record<string,unknown>).rehireEligible as boolean | undefined,
      rehireNote: (editForm as Record<string,unknown>).rehireNote as string | undefined,
      dateOfBirth: editForm.dateOfBirth || undefined,
      gender: (editForm.gender as "male" | "female" | undefined) || undefined,
      nationality: editForm.nationality || undefined,
      maritalStatus: (editForm.maritalStatus as "single" | "married" | "divorced" | "widowed" | undefined) || undefined,
      militaryStatus: (editForm.militaryStatus as "completed" | "exempt" | "postponed" | "not_applicable" | undefined) || undefined,
      city: editForm.city || undefined,
      profileLocked: editForm.profileLocked,
    };
  };

  const handleSaveCampaign = () => {
    if (!campaignForm.name.trim()) { toast.error("Campaign name required"); return; }
    if (editingCampaign) {
      updateCampaign.mutate({ id: editingCampaign.id, name: campaignForm.name.trim(), minHeadcount: Number(campaignForm.minHeadcount), workDays: campaignForm.workDays, notes: campaignForm.notes || undefined });
    } else {
      // Batch 50: without a client the campaign was saved under nobody and disappeared from the page.
      if (!campaignForm.clientId) { toast.error("Choose the client this campaign belongs to"); return; }
      createCampaign.mutate({ name: campaignForm.name.trim(), clientId: Number(campaignForm.clientId), teamId: campaignForm.teamId ? Number(campaignForm.teamId) : null, minHeadcount: Number(campaignForm.minHeadcount), workDays: campaignForm.workDays, notes: campaignForm.notes || undefined });
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <Briefcase className="h-6 w-6 text-primary" />
            Operations
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {positionMode ? `Manage ${selectedClient?.name} agents by position` : "Manage active workforce agents, campaigns, and headcount coverage"}
          </p>
        </div>
        <div className="flex gap-2">
          {!positionMode && (
          <Button
            size="sm"
            className="gap-1.5"
            onClick={() => {
              setEditingCampaign(null);
              setCampaignForm(newCampaignDefaults());
              setCampaignDialog(true);
            }}
          >
            <Plus className="h-4 w-4" /> New Campaign
          </Button>
          )}
        </div>
      </div>

      {/* Client filter chips */}
      {(clients as ClientItem[]).length > 1 && (
        <div className="flex flex-wrap gap-2 mb-4">
          {(clients as ClientItem[]).filter(cl => cl.isActive).map(cl => (
            <button
              key={cl.id}
              onClick={() => { setClientFilter(cl.id); setSelectedCampaignId("all"); setSelectedPosition("all"); }}
              className={`px-3 py-1 rounded-full text-xs font-medium border transition-all ${
                clientFilter === cl.id
                  ? "text-white border-transparent"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
              style={clientFilter === cl.id ? { backgroundColor: cl.colorHex } : {}}
            >
              {cl.name}
            </button>
          ))}
        </div>
      )}

      {/* Position cards — position-based clients (Quantum) */}
      {positionMode && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          <div
            className={`rounded-xl border p-4 cursor-pointer transition-all ${selectedPosition === "all" ? "border-primary bg-primary/5 shadow-sm" : "hover:border-primary/40"}`}
            onClick={() => setSelectedPosition("all")}
          >
            <div className="flex items-center gap-2 mb-1">
              <Users className="h-4 w-4 text-muted-foreground" />
              <span className="text-xs font-medium text-muted-foreground">All positions · {selectedClient?.name}</span>
            </div>
            <div className="text-2xl font-bold">
              {headcountAgents.filter(a => a.isActive && a.campaignId != null && visibleCampaignIds.has(a.campaignId)).length}
            </div>
            <div className="text-xs text-muted-foreground">active agents</div>
          </div>
          {positions.map(pos => {
            const count = headcountAgents.filter(a => a.isActive && a.campaignId != null && visibleCampaignIds.has(a.campaignId) && (((a.jobTitle ?? "").trim() || "No position set").toLowerCase() === pos.toLowerCase())).length;
            const managed = (clientPositions as Array<{ name: string; isActive: boolean; targetHeadcount: number | null }>).find(p => p.name.toLowerCase() === pos.toLowerCase());
            const unmanaged = !managed && pos !== "No position set";
            return (
              <div
                key={pos}
                className={`rounded-xl border p-4 cursor-pointer transition-all ${selectedPosition === pos ? "border-primary bg-primary/5 shadow-sm" : "hover:border-primary/40"}`}
                onClick={() => setSelectedPosition(pos)}
                title={unmanaged ? "This title is not in the client's position list — add it or rename the agents" : undefined}
              >
                <span className={`text-xs font-medium truncate block mb-1 ${pos === "No position set" ? "text-amber-600" : unmanaged ? "text-amber-600" : "text-muted-foreground"}`}>{pos}{unmanaged ? " ⚠" : ""}</span>
                <div className="text-2xl font-bold">{count}{managed?.targetHeadcount != null && <span className="text-sm font-normal text-muted-foreground"> / {managed.targetHeadcount}</span>}</div>
                <div className="text-xs text-muted-foreground">{count === 1 ? "agent" : "agents"}{managed?.targetHeadcount != null && count < managed.targetHeadcount ? ` · ${managed.targetHeadcount - count} open` : ""}</div>
              </div>
            );
          })}
          <button
            className="rounded-xl border border-dashed p-4 text-left hover:border-primary/40 transition-colors"
            onClick={() => setManagePositions(v => !v)}
          >
            <div className="flex items-center gap-2 mb-1"><Settings className="h-4 w-4 text-muted-foreground" /><span className="text-xs font-medium text-muted-foreground">Manage positions</span></div>
            <div className="text-xs text-muted-foreground">{(clientPositions as Array<{ isActive: boolean }>).filter(p => p.isActive).length} defined · add, rename, set targets</div>
          </button>
        </div>
      )}

      {positionMode && managePositions && (
        <div className="rounded-xl border p-4 mb-6 bg-muted/20">
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <h3 className="text-sm font-semibold">Positions / roles · {selectedClient?.name}</h3>
            <p className="text-xs text-muted-foreground">Agents pick their position from this list. Renaming a position renames it for every agent holding it.</p>
            <div className="ml-auto flex items-center gap-2">
              <Input className="h-8 w-56 text-sm" placeholder="New position, e.g. Scheduler" value={newPositionName} onChange={e => setNewPositionName(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && newPositionName.trim() && typeof clientFilter === "number") createPosition.mutate({ clientId: clientFilter, name: newPositionName.trim() }); }} />
              <Button title={whoCan("clients.createPosition")} size="sm" disabled={!canDo("clients.createPosition") || !newPositionName.trim() || createPosition.isPending} onClick={() => typeof clientFilter === "number" && createPosition.mutate({ clientId: clientFilter, name: newPositionName.trim() })}><Plus className="h-3.5 w-3.5" /> Add</Button>
            </div>
          </div>
          <table className="w-full text-sm">
            <thead><tr className="text-xs text-muted-foreground border-b"><th className="text-left py-1.5 font-medium">Position</th><th className="text-right py-1.5 font-medium">Headcount</th><th className="text-right py-1.5 font-medium">Target</th><th className="text-right py-1.5 font-medium">Status</th><th className="py-1.5 w-40"></th></tr></thead>
            <tbody>
              {(clientPositions as Array<{ id: number; name: string; isActive: boolean; targetHeadcount: number | null; headcount: number }>).map(p => (
                <tr key={p.id} className={`border-b last:border-0 ${p.isActive ? "" : "opacity-50"}`}>
                  <td className="py-1.5">{p.name}</td>
                  <td className="py-1.5 text-right tabular-nums">{p.headcount}</td>
                  <td className="py-1.5 text-right">
                    <input title={whoCan("clients.updatePosition")} disabled={!canDo("clients.updatePosition")} type="number" min={0} className="h-7 w-16 rounded border bg-background px-1.5 text-right text-xs" defaultValue={p.targetHeadcount ?? ""} key={`t-${p.id}-${p.targetHeadcount}`}
                      onBlur={e => { const v = e.target.value.trim(); const n = v === "" ? null : Number(v); if (n !== p.targetHeadcount) updatePosition.mutate({ id: p.id, targetHeadcount: n }); }} />
                  </td>
                  <td className="py-1.5 text-right text-xs">{p.isActive ? <span className="text-emerald-600">active</span> : <span className="text-muted-foreground">retired</span>}</td>
                  <td className="py-1.5 text-right space-x-1">
                    <Button title={whoCan("clients.updatePosition")} disabled={!canDo("clients.updatePosition")} size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => { const n = prompt(`Rename "${p.name}" to:`, p.name); if (n && n.trim() && n.trim() !== p.name) updatePosition.mutate({ id: p.id, name: n.trim() }); }}>Rename</Button>
                    {p.isActive
                      ? <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-red-600" disabled={!canDo("clients.updatePosition") || p.headcount > 0} title={p.headcount > 0 ? "Move the agents to another position first" : "Retire this position"} onClick={() => updatePosition.mutate({ id: p.id, isActive: false })}>Retire</Button>
                      : <Button title={whoCan("clients.updatePosition")} disabled={!canDo("clients.updatePosition")} size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => updatePosition.mutate({ id: p.id, isActive: true })}>Restore</Button>}
                  </td>
                </tr>
              ))}
              {(clientPositions as unknown[]).length === 0 && <tr><td colSpan={5} className="py-4 text-center text-xs text-muted-foreground">No positions yet — add the first one above.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {/* Campaign summary cards */}
      <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6 ${positionMode ? "hidden" : ""}`}>
        <div
          className={`rounded-xl border p-4 cursor-pointer transition-all ${selectedCampaignId === "all" ? "border-primary bg-primary/5 shadow-sm" : "hover:border-primary/40"}`}
          onClick={() => setSelectedCampaignId("all")}
        >
          <div className="flex items-center gap-2 mb-1">
            <Users className="h-4 w-4 text-muted-foreground" />
            <span className="text-xs font-medium text-muted-foreground">All Campaigns</span>
          </div>
          <div className="text-2xl font-bold">
            {headcountAgents.filter(a => a.isActive && inShownTeam(a) && (clientFilter === "all" || (a.campaignId != null && visibleCampaignIds.has(a.campaignId)))).length}
          </div>
          <div className="text-xs text-muted-foreground">active agents</div>
        </div>
        {cardCampaigns.map(c => {
          const count = headcountAgents.filter(a => a.campaignId === c.id && a.isActive && inShownTeam(a)).length;
          return (
            <div
              key={c.id}
              className={`rounded-xl border p-4 cursor-pointer transition-all ${selectedCampaignId === c.id ? "border-primary bg-primary/5 shadow-sm" : "hover:border-primary/40"}`}
              onClick={() => setSelectedCampaignId(c.id)}
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-muted-foreground truncate">{c.name}</span>
                <button
                  className="p-0.5 rounded hover:bg-muted text-muted-foreground/50 hover:text-muted-foreground"
                  onClick={e => { e.stopPropagation(); setEditingCampaign(c); setCampaignForm({ ...EMPTY_CAMPAIGN, name: c.name, minHeadcount: c.minHeadcount.toString(), workDays: c.workDays, notes: c.notes ?? "" }); setCampaignDialog(true); }}
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="text-2xl font-bold">{count}</div>
              <div className="flex items-center gap-1.5 mt-1">
                <div className={`text-xs font-medium ${count >= c.minHeadcount ? "text-emerald-600" : "text-amber-600"}`}>
                  {count >= c.minHeadcount ? <CheckCircle2 className="h-3 w-3 inline mr-0.5" /> : <AlertTriangle className="h-3 w-3 inline mr-0.5" />}
                  min {c.minHeadcount}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Batch 41: the client's teams side by side — Tanis (default), HTG, MEM … */}
      {!positionMode && typeof clientFilter === "number" && (
        <>
          <TeamsOverview
            campaigns={(campaigns as Campaign[]).filter(c => c.clientId === clientFilter)}
            teams={teamsList}
            agents={(agents as WorkforceAgent[]).filter(a => a.isActive && a.agentStatus === "active" && !a.isDemo && (campaigns as Campaign[]).some(c => c.id === a.campaignId && c.clientId === clientFilter))}
            teamFilter={teamFilter}
            onPickTeam={setTeamFilter}
            canWrite={canWriteTeams}
            onAddTeam={openNewTeam}
            onEditTeam={openEditTeam}
            defaultTeam={defaultTeam}
            onEditDefault={() => setDefaultTeamDialog(true)}
          />
          <DefaultTeamDialog open={defaultTeamDialog && canWriteTeams} onOpenChange={setDefaultTeamDialog} clientId={clientFilter} teamName={DEFAULT_TEAM_NAME}
            current={defaultTeam}
            memberCount={(agents as WorkforceAgent[]).filter(a => a.isActive && a.agentStatus === "active" && !a.isDemo && (campaigns as Campaign[]).some(c => c.id === a.campaignId && c.clientId === clientFilter) && (a.teamId == null || !teamsList.some(t => t.id === a.teamId && t.isActive))).length}
            teamLeads={Array.from(new Set([...(tlDirectory as Array<{ name: string; isActive?: boolean | null }>).filter(t => t.isActive !== false).map(t => t.name), ...uniqueTLs]))} />
          {teamFilter !== "all" && (
            <div className="mb-4 -mt-1 rounded-xl border border-primary/30 bg-primary/5 px-4 py-2 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="text-sm"><span className="font-semibold">{selectedTeam?.name ?? DEFAULT_TEAM_NAME}</span> <span className="text-xs text-muted-foreground">· Agents, Headcount Forecast, Operation Plan and Break Schedule below show this team only.</span></span>
              <Button size="sm" variant="ghost" className="h-7 text-xs ml-auto" onClick={() => setTeamFilter("all")}>Show all teams ✕</Button>
            </div>
          )}
        </>
      )}

      {/* Batch 41: the team dialog lives at page level so the team boxes can open it from any tab */}
      <Dialog open={teamDialog && canWriteTeams} onOpenChange={setTeamDialog}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editingTeam ? "Edit Team" : "Create Team"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><label htmlFor="team-name" className="text-xs font-medium text-muted-foreground">Team Name</label>
              <Input id="team-name" value={teamForm.name} maxLength={255} onChange={event => setTeamForm(form => ({ ...form, name: event.target.value }))} /></div>
            <div>
              <p className="text-xs font-medium text-muted-foreground">Campaigns this team works on</p>
              <div className="mt-1 rounded-md border border-input p-2 max-h-36 overflow-y-auto space-y-1">
                {campaigns.filter(campaign => campaign.clientId === (editingTeam?.clientId ?? clientFilter)).map(campaign => (
                  <label key={campaign.id} className="flex items-center gap-2 text-sm cursor-pointer">
                    <input type="checkbox" checked={teamForm.campaignIds.includes(campaign.id)}
                      onChange={event => setTeamForm(form => ({ ...form, campaignIds: event.target.checked ? [...form.campaignIds, campaign.id] : form.campaignIds.filter(id => id !== campaign.id) }))} />
                    {campaign.name}
                  </label>
                ))}
                {campaigns.filter(campaign => campaign.clientId === (editingTeam?.clientId ?? clientFilter)).length === 0 && <p className="text-xs text-muted-foreground">This client has no campaigns yet.</p>}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">The team belongs to the client. Tick every campaign it covers; leave all unticked if it is not tied to one.</p>
            </div>
            <div><label htmlFor="team-headcount" className="text-xs font-medium text-muted-foreground">Min Headcount</label>
              <Input id="team-headcount" type="number" min="1" step="1" value={teamForm.minHeadcount} onChange={event => setTeamForm(form => ({ ...form, minHeadcount: event.target.value }))} /></div>
            <div><label htmlFor="team-lead" className="text-xs font-medium text-muted-foreground">Team lead</label>
              <select id="team-lead" className="w-full border border-input bg-background rounded-md px-3 py-2 text-sm mt-1" value={teamForm.teamLeader} onChange={event => setTeamForm(form => ({ ...form, teamLeader: event.target.value }))}>
                <option value="">Not set</option>
                {Array.from(new Set([...(tlDirectory as Array<{ name: string; isActive?: boolean | null }>).filter(t => t.isActive !== false).map(t => t.name), ...uniqueTLs, ...(teamForm.teamLeader ? [teamForm.teamLeader] : [])])).sort().map(name => <option key={name} value={name}>{name}</option>)}
              </select></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label htmlFor="team-off1" className="text-xs font-medium text-muted-foreground">Off day 1</label>
                <select id="team-off1" className="w-full border border-input bg-background rounded-md px-3 py-2 text-sm mt-1" value={teamForm.offDay1} onChange={event => setTeamForm(form => ({ ...form, offDay1: event.target.value, offDay2: event.target.value === "" ? "" : form.offDay2 }))}>
                  <option value="">Not set</option>
                  {DAY_FULL.map((day, index) => <option key={day} value={index}>{day}</option>)}
                </select></div>
              <div><label htmlFor="team-off2" className="text-xs font-medium text-muted-foreground">Off day 2</label>
                <select id="team-off2" disabled={teamForm.offDay1 === ""} className="w-full border border-input bg-background rounded-md px-3 py-2 text-sm mt-1 disabled:opacity-50" value={teamForm.offDay2} onChange={event => setTeamForm(form => ({ ...form, offDay2: event.target.value }))}>
                  <option value="">None</option>
                  {DAY_FULL.map((day, index) => String(index) === teamForm.offDay1 ? null : <option key={day} value={index}>{day}</option>)}
                </select></div>
            </div>
            {editingTeam && (
              <label className="flex items-start gap-2 text-xs cursor-pointer">
                <input type="checkbox" className="mt-0.5" checked={applyTeamToAgents} onChange={event => setApplyTeamToAgents(event.target.checked)} />
                <span>Also give this team lead and these off days to the agents already in the team. <span className="text-muted-foreground">New agents get them when they join.</span></span>
              </label>
            )}
            {editingTeam && (() => {
              // Batch 41: who is in the team — add from any campaign of this client, or take out.
              const members = teamRoster.filter(agent => agent.teamId === editingTeam.id);
              const clientCampaignIds = campaigns.filter(c => c.clientId === editingTeam.clientId).map(c => c.id);
              const eligible = teamRoster.filter(agent => agent.isActive && agent.agentStatus === "active" && !agent.isDemo && agent.teamId !== editingTeam.id && agent.campaignId != null && clientCampaignIds.includes(agent.campaignId));
              return (
                <div>
                  <p className="text-xs font-medium text-muted-foreground">Agents in this team ({members.length})</p>
                  {teamRosterLoading ? <p className="text-xs text-muted-foreground mt-1">Loading…</p> : teamRosterError ? <p className="text-xs text-destructive mt-1">{getErrorMessage(teamRosterError)}</p> : (
                    <>
                      <div className="flex flex-wrap gap-1 mt-1 max-h-28 overflow-y-auto">
                        {members.length === 0 && <span className="text-xs text-muted-foreground">Nobody yet.</span>}
                        {members.map(agent => (
                          <span key={agent.traineeCode} className="text-[11px] bg-muted px-1.5 py-0.5 rounded inline-flex items-center gap-1">
                            {agent.fullName} ({agent.traineeCode}){agent.agentStatus !== "active" ? ` — ${agent.agentStatus}` : ""}
                            <button type="button" disabled={!canDo("teams.assignAgent") || assignAgentTeamMut.isPending} aria-label={`Move ${agent.fullName} back to ${DEFAULT_TEAM_NAME}`} title={`Back to ${DEFAULT_TEAM_NAME}`} className="text-muted-foreground hover:text-destructive" onClick={() => assignAgentTeamMut.mutate({ traineeCode: agent.traineeCode, teamId: null })}>✕</button>
                          </span>
                        ))}
                      </div>
                      <select aria-label={`Add an agent to ${editingTeam.name}`} className="mt-2 w-full h-9 rounded-md border border-input bg-background px-2 text-sm" value="" disabled={assignAgentTeamMut.isPending}
                        onChange={event => { if (event.target.value) assignAgentTeamMut.mutate({ traineeCode: event.target.value, teamId: editingTeam.id }); }}>
                        <option value="">{eligible.length ? "Add an agent…" : "No other agents under this client"}</option>
                        {eligible.map(agent => <option key={agent.traineeCode} value={agent.traineeCode}>{agent.fullName} ({agent.traineeCode}) — {agent.teamId ? (teamsList.find(t => t.id === agent.teamId)?.name ?? "another team") : DEFAULT_TEAM_NAME}</option>)}
                      </select>
                    </>
                  )}
                </div>
              );
            })()}
            <div><label htmlFor="team-notes" className="text-xs font-medium text-muted-foreground">Notes</label>
              <textarea id="team-notes" maxLength={5000} className="w-full border border-input bg-background rounded-md px-3 py-2 text-sm mt-1" rows={2} value={teamForm.notes} onChange={event => setTeamForm(form => ({ ...form, notes: event.target.value }))} /></div>
          </div>
          <DialogFooter>
            {editingTeam && canDeleteTeams && (() => {
            const memberCount = teamRoster.filter(agent => agent.teamId === editingTeam.id).length;
            return (
              <Button variant="ghost" className="mr-auto text-red-600 hover:text-red-700" disabled={!canDo("teams.delete") || teamRosterLoading || memberCount > 0 || deleteTeamMut.isPending}
                title={memberCount > 0 ? `Move its ${memberCount} agent(s) back to ${DEFAULT_TEAM_NAME} first` : "Delete this team"}
                onClick={() => { if (confirm(`Delete team "${editingTeam.name}"?`)) { deleteTeamMut.mutate({ id: editingTeam.id }); setTeamDialog(false); setTeamFilter("all"); } }}>
                Delete team
              </Button>
            );
          })()}
          <Button variant="outline" disabled={createTeamMut.isPending || updateTeamMut.isPending} onClick={() => setTeamDialog(false)}>Cancel</Button>
            <Button disabled={!teamForm.name.trim() || createTeamMut.isPending || updateTeamMut.isPending} onClick={() => {
              const teamClientId = editingTeam?.clientId ?? (typeof clientFilter === "number" ? clientFilter : null);
              const minHeadcount = Number(teamForm.minHeadcount);
              if (!teamClientId) { toast.error("Pick a client first"); return; }
              if (!Number.isInteger(minHeadcount) || minHeadcount < 1) { toast.error("Min headcount must be a positive integer"); return; }
              const offDay1 = teamForm.offDay1 === "" ? null : Number(teamForm.offDay1);
              const offDay2 = offDay1 == null || teamForm.offDay2 === "" ? null : Number(teamForm.offDay2);
              const payload = { name: teamForm.name.trim(), clientId: teamClientId, campaignIds: teamForm.campaignIds, minHeadcount, notes: teamForm.notes.trim(), teamLeader: teamForm.teamLeader.trim() || null, offDay1, offDay2 };
              if (editingTeam) updateTeamMut.mutate({ id: editingTeam.id, ...payload });
              else createTeamMut.mutate(payload);
            }}>{createTeamMut.isPending || updateTeamMut.isPending ? "Saving..." : editingTeam ? "Save" : "Create"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tabs */}
      <div className="flex gap-1 mb-4 border-b">
        {[
          { id: "agents", label: "Agents", icon: Users },
          { id: "campaigns", label: "Campaigns", icon: Settings },
          { id: "forecast", label: "Headcount Forecast", icon: BarChart3 },
          { id: "plan", label: "Operation Plan", icon: Grid3X3 },
          { id: "breaks", label: "Break Schedule", icon: Clock },
        ].filter(tab => !(positionMode && (tab.id === "campaigns" || tab.id === "forecast"))).map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as typeof activeTab)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
              activeTab === tab.id
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <tab.icon className="h-4 w-4" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Highlight mode banner — shown when navigated from a dashboard attention card */}
      {isHighlightMode && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 flex items-center justify-between gap-3 mb-2">
          <p className="text-sm text-amber-800">
            <span className="font-semibold">⚠ Attention: </span>
            Showing {highlightCodes.size} agent{highlightCodes.size > 1 ? "s" : ""} that need action.
          </p>
          <button onClick={() => { sessionStorage.removeItem("ops_highlight"); window.history.replaceState({}, "", "/operations"); window.location.reload(); }}
            className="text-xs text-amber-700 hover:underline shrink-0">
            Show all agents ✕
          </button>
        </div>
      )}

      {/* Agents Tab */}
      {activeTab === "agents" && (
        <div>
          {/* Former agents awaiting final pay — stay visible until "Mark as settled" */}
          {pendingPayout.length > 0 && (
            <div className="rounded-xl border border-red-300 bg-red-50 p-3 mb-3 space-y-2">
              <p className="text-xs font-semibold text-red-800">💰 Former agents pending final payout ({pendingPayout.length}) — they leave Operations once settled</p>
              {pendingPayout.map(a => (
                <div key={a.traineeCode} className="flex items-center justify-between gap-2 rounded-lg bg-background border px-2.5 py-1.5">
                  <span className="text-sm"><span className="font-medium">{a.fullName}</span> <span className="text-muted-foreground">· {a.traineeCode}{a.crdts ? ` · ${a.crdts}` : ""}</span> <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 border border-red-200 ml-1">{a.agentStatus}</span></span>
                  <div className="flex gap-1.5">
                    <Button title={whoCan("exit.markSettled")} size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={() => markSettled.mutate({ traineeCode: a.traineeCode, settled: true })} disabled={!canDo("exit.markSettled") || markSettled.isPending}>
                      ✔ Mark settled
                    </Button>
                    <Button size="sm" variant="outline" className="text-blue-700 border-blue-300 hover:bg-blue-50" onClick={() => setExitAgent(a)}>
                      Exit checklist →
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Exit checklist banner — settled but not yet archived */}
          {pendingChecklistAgents.length > 0 && (
            <div className="rounded-xl border border-blue-300 bg-blue-50 p-3 mb-3 space-y-2">
              <p className="text-xs font-semibold text-blue-800">📋 Exit checklist pending ({pendingChecklistAgents.length}) — salary settled, complete checklist to archive</p>
              {pendingChecklistAgents.map(a => (
                <div key={a.traineeCode} className="flex items-center justify-between gap-2 rounded-lg bg-background border px-2.5 py-1.5">
                  <span className="text-sm"><span className="font-medium">{a.fullName}</span> <span className="text-muted-foreground">· {a.traineeCode}{a.crdts ? ` · ${a.crdts}` : ""}</span> <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700 border border-blue-200 ml-1">{a.agentStatus}</span></span>
                  <Button size="sm" variant="outline" className="text-blue-700 border-blue-300 hover:bg-blue-50" onClick={() => setExitAgent(a as unknown as WorkforceAgent)}>
                    Exit checklist →
                  </Button>
                </div>
              ))}
            </div>
          )}
          {exitAgent && <ExitProcessDialog agent={exitAgent} onClose={() => { setExitAgent(null); utils.exit.pendingChecklist.invalidate(); }} />}
          {/* Status filter tabs */}
          <div className="flex gap-1 mb-3">
            {([
              { value: "active", label: "Active", color: "text-emerald-700 bg-emerald-50 border-emerald-200" },
              { value: "all", label: "All Active", color: "text-foreground bg-muted/40 border-border" },
            ] as const).map(opt => {
              const count = headcountAgents.filter(a => opt.value === "all" || (a.agentStatus ?? "active") === opt.value).length;
              return (
                <button
                  key={opt.value}
                  onClick={() => setAgentStatusFilter(opt.value)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                    agentStatusFilter === opt.value ? opt.color + " ring-1 ring-offset-1 ring-current" : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {opt.label} <span className="ml-1 opacity-70">({count})</span>
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-3 mb-4">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder={positionMode ? "Search by name, ID, alias, or position..." : "Search by name, ID, alias, or CRDTS..."} className="pl-9" value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            {!positionMode && uniqueTLs.length > 0 && (
              <select
                className="h-9 rounded-md border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
                value={tlFilter}
                onChange={e => setTlFilter(e.target.value)}
              >
                <option value="all">All Team Leaders</option>
                {uniqueTLs.map(tl => <option key={tl} value={tl}>{tl}</option>)}
              </select>
            )}
            <select
              aria-label="Filter by team"
              className="h-9 rounded-md border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
              value={teamFilter}
              onChange={e => setTeamFilter(e.target.value)}
              disabled={!teamsLoaded || teamsFetching || !!teamsError}
            >
              <option value="all">All Teams</option>
              {teamsList.filter(team => team.isActive).map(team => (
                <option key={team.id} value={String(team.id)}>{team.name}</option>
              ))}
              <option value="none">{DEFAULT_TEAM_NAME}</option>
            </select>
            <span className="text-sm text-muted-foreground">{filteredAgents.length} agent{filteredAgents.length !== 1 ? "s" : ""}</span>
            <div className="ml-auto flex items-center gap-2">
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setShowExportModal(true)}>
                <Download className="h-3.5 w-3.5" /> Export...
              </Button>
              <EmployeeFileDownload />
              <ReusedNumbersCheck />
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => { setBulkCredResults([]); setBulkCredDialog(true); }}>
                <RefreshCw className="h-3.5 w-3.5" /> Generate Credentials
              </Button>
              <Button size="sm" className="gap-1.5" onClick={() => setAddAgentDialog(true)}>
                <UserPlus className="h-3.5 w-3.5" /> Add Agent
              </Button>
            </div>
          </div>

          {loadingAgents ? (
            <div className="space-y-2">
              {[1,2,3,4,5].map(i => <div key={i} className="h-14 rounded-lg bg-muted/40 animate-pulse" />)}
            </div>
          ) : filteredAgents.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground">
              <Briefcase className="h-10 w-10 mx-auto mb-3 opacity-25" />
              <p className="font-medium">No agents found</p>
              <p className="text-sm mt-1">Transfer agents from Training once they pass mock call</p>
            </div>
          ) : (
            <div className="rounded-xl border overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 border-b">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Agent</th>
                    <th className={`text-left px-4 py-3 font-medium text-muted-foreground ${positionMode ? "hidden" : "hidden sm:table-cell"}`}>CRDTS</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground hidden md:table-cell">{positionMode ? "Position / Role" : "Campaign"}</th>
                    <th className={`text-left px-4 py-3 font-medium text-muted-foreground ${positionMode ? "hidden" : "hidden lg:table-cell"}`}>Team Leader</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground hidden md:table-cell">Off Days</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground hidden sm:table-cell">Join Date</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Status</th>
                    <th className="px-4 py-3 w-10"></th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredAgents.map(agent => (
                    <tr key={agent.traineeCode ?? agent.crdts} className={`hover:bg-muted/20 transition-colors cursor-pointer${isHighlightMode && highlightCodes.has(agent.traineeCode) ? " bg-amber-50 border-l-4 border-l-amber-400" : ""}`} onClick={() => { const id = agent.traineeCode || agent.crdts; if (id) navigate(`/operations/agents/${encodeURIComponent(String(id))}`); else toast.error("Agent has no ID — edit the agent to assign a T-code or CRDTS first."); }}>
                      <td className="px-4 py-3">
                        <div className="font-medium flex items-center gap-1.5">{agent.fullName}{agent.isDemo && <span title="Test account — excluded from headcount and all reports" className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200 font-semibold">TEST</span>}</div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded text-muted-foreground">{agent.traineeCode}</span>
                          {agent.alias && <span className="text-xs text-muted-foreground">({agent.alias})</span>}
                        </div>
                      </td>
                      <td className={`px-4 py-3 ${positionMode ? "hidden" : "hidden sm:table-cell"}`}>
                        {agent.crdts ? (
                          <button
                            className="font-mono text-xs bg-muted hover:bg-muted/80 px-2 py-1 rounded cursor-pointer border border-transparent hover:border-border transition-colors"
                            title="Click to copy CRDTS"
                            onClick={e => { e.stopPropagation(); navigator.clipboard.writeText(String(agent.crdts)); toast.success("CRDTS copied!"); }}
                          >
                            {agent.crdts}
                          </button>
                        ) : <span className="text-muted-foreground text-xs">—</span>}
                      </td>
                      <td className="px-4 py-3 hidden md:table-cell">
                        {(() => {
                          const camp = (campaigns as Campaign[]).find(c => c.id === agent.campaignId);
                          const cl = camp ? (clients as ClientItem[]).find(c => c.id === camp.clientId) : null;
                          if (cl?.positionBased) {
                            return agent.jobTitle
                              ? <Badge variant="outline" className="text-xs">{agent.jobTitle}</Badge>
                              : <Badge variant="outline" className="text-xs text-amber-600 border-amber-300">position not set</Badge>;
                          }
                          return agent.campaignName
                            ? <Badge variant="outline" className="text-xs">{agent.campaignName}</Badge>
                            : <span className="text-muted-foreground text-xs">—</span>;
                        })()}
                      </td>
                      <td className={`px-4 py-3 text-muted-foreground text-xs ${positionMode ? "hidden" : "hidden lg:table-cell"}`}>{agent.teamLeader ?? "—"}</td>
                      <td className="px-4 py-3 hidden md:table-cell">
                        <div className="flex gap-1">
                          {agent.offDay1 !== null && agent.offDay1 !== undefined && (
                            <span className="text-xs bg-orange-50 text-orange-700 border border-orange-200 rounded px-1.5 py-0.5">{DAY_NAMES[agent.offDay1]}</span>
                          )}
                          {agent.offDay2 !== null && agent.offDay2 !== undefined && (
                            <span className="text-xs bg-orange-50 text-orange-700 border border-orange-200 rounded px-1.5 py-0.5">{DAY_NAMES[agent.offDay2]}</span>
                          )}
                          {(agent.offDay1 === null || agent.offDay1 === undefined) && (agent.offDay2 === null || agent.offDay2 === undefined) && (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 hidden sm:table-cell text-xs text-muted-foreground">
                        {agent.joinDate ? new Date(agent.joinDate).toLocaleDateString() : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1">
                          {(() => {
                            const s = agent.agentStatus ?? "active";
                            const STATUS_CONFIG: Record<string, { label: string; cls: string; icon: string }> = {
                              active:      { label: "Active",      cls: "bg-emerald-100 text-emerald-700 border-emerald-200", icon: "●" },
                              inactive:    { label: "Inactive",    cls: "bg-gray-100 text-gray-500 border-gray-200",         icon: "○" },
                              frozen:      { label: "Frozen",      cls: "bg-blue-100 text-blue-700 border-blue-200",         icon: "❄" },
                              resigned:    { label: "Resigned",    cls: "bg-orange-100 text-orange-700 border-orange-200",   icon: "↗" },
                              terminated:  { label: "Terminated",  cls: "bg-red-100 text-red-700 border-red-200",            icon: "✕" },
                              blacklisted: { label: "Blacklisted", cls: "bg-gray-900 text-white border-gray-800",            icon: "⊘" },
                            };
                            const cfg = STATUS_CONFIG[s] ?? STATUS_CONFIG.inactive;
                            return (
                              <Badge className={`text-xs ${cfg.cls}`} variant="outline">
                                <span className="mr-1 text-[10px]">{cfg.icon}</span>{cfg.label}
                              </Badge>
                            );
                          })()}
                          {agent.agentStatus !== "resigned" && agent.agentStatus !== "terminated" && agent.agentStatus !== "blacklisted" && (() => {
                            const joinedMs = agent.joinDate;
                            const isNesting = joinedMs && (Date.now() - joinedMs) < 14 * 24 * 60 * 60 * 1000;
                            if (isNesting) {
                              const daysLeft = Math.max(0, 14 - Math.floor((Date.now() - joinedMs!) / (24 * 60 * 60 * 1000)));
                              return (
                                <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-700 border-amber-200" title={`Nesting period — ${daysLeft} day${daysLeft !== 1 ? "s" : ""} remaining`}>
                                  🐣 Nesting {daysLeft > 0 ? `(${daysLeft}d)` : ""}
                                </Badge>
                              );
                            }
                            if (agent.nestingStatus && agent.nestingStatus !== "nesting") {
                              return (
                                <Badge variant="outline" className={`text-[10px] ${
                                  agent.nestingStatus === "senior" ? "bg-purple-50 text-purple-700 border-purple-200" :
                                  "bg-sky-50 text-sky-700 border-sky-200"
                                }`}>
                                  {agent.nestingStatus === "senior" ? "Senior" : "Active"}
                                </Badge>
                              );
                            }
                            return null;
                          })()}
                          {agent.workLocation === "wfh" && (
                            <Badge variant="outline" className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200">🏠 WFH</Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={(e) => { e.stopPropagation(); openEditAgent(agent); }}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Campaigns Tab */}
      {activeTab === "campaigns" && (
        <div className="space-y-3">
          {loadingCampaigns ? (
            <div className="space-y-2">{[1,2,3].map(i => <div key={i} className="h-20 rounded-xl bg-muted/40 animate-pulse" />)}</div>
          ) : (campaigns as Campaign[]).length === 0 ? (
            <div className="text-center py-16 text-muted-foreground">
              <Settings className="h-10 w-10 mx-auto mb-3 opacity-25" />
              <p className="font-medium">No campaigns yet</p>
              <Button className="mt-4 gap-1.5" onClick={() => { setEditingCampaign(null); setCampaignForm(newCampaignDefaults()); setCampaignDialog(true); }}>
                <Plus className="h-4 w-4" /> Create First Campaign
              </Button>
            </div>
          ) : (
            (campaigns as Campaign[]).map(c => {
              const agentCount = headcountAgents.filter(a => a.campaignId === c.id && a.isActive).length;
              return (
                <div key={c.id} className="rounded-xl border p-4 flex items-center justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-semibold">{c.name}</span>
                      <Badge variant="outline" className="text-xs">{c.workDays === "all" ? "7 days" : "Weekdays"}</Badge>
                    </div>
                    <div className="flex items-center gap-4 text-sm text-muted-foreground">
                      <span>Min headcount: <strong className="text-foreground">{c.minHeadcount}</strong></span>
                      <span>Active agents: <strong className={agentCount >= c.minHeadcount ? "text-emerald-600" : "text-amber-600"}>{agentCount}</strong></span>
                    </div>
                    {c.notes && <p className="text-xs text-muted-foreground mt-1 truncate">{c.notes}</p>}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5"
                      onClick={() => { setForecastCampaignId(c.id); setActiveTab("forecast"); }}
                    >
                      <BarChart3 className="h-3.5 w-3.5" /> Forecast
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0"
                      onClick={() => { setEditingCampaign(c); setCampaignForm({ ...EMPTY_CAMPAIGN, name: c.name, minHeadcount: c.minHeadcount.toString(), workDays: c.workDays, notes: c.notes ?? "" }); setCampaignDialog(true); }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button title={whoCan("campaigns.delete")} disabled={!canDo("campaigns.delete")}
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0 text-muted-foreground hover:text-red-600 hover:bg-red-50"
                      onClick={() => { if (confirm(`Delete campaign "${c.name}"?`)) deleteCampaign.mutate({ id: c.id }); }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Forecast Tab */}
      {activeTab === "forecast" && (
        <div>
          <div className="flex items-center gap-3 mb-4">
            {pickedTeamName && <span className="text-sm font-medium">Team {pickedTeamName}{pickedTeamMin != null ? <span className="text-muted-foreground font-normal"> · minimum {pickedTeamMin} per day</span> : null}</span>}
            {teamHasOneCampaign ? null : (
              <select
                className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                value={forecastCampaignId ?? ""}
                onChange={e => setForecastCampaignId(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">Select a campaign...</option>
                {(teamCampaigns.length ? visibleCampaigns.filter(c => teamCampaigns.includes(c.id)) : (campaigns as Campaign[])).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            {effForecastCampaignId != null && (
              <Button variant="outline" size="sm" className="gap-1.5" onClick={() => utils.campaigns.headcountForecast.invalidate()}>
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </Button>
            )}
          </div>

          {effForecastCampaignId == null ? (
            <div className="text-center py-16 text-muted-foreground">
              <BarChart3 className="h-10 w-10 mx-auto mb-3 opacity-25" />
              <p>Select a campaign to see the 30-day headcount forecast</p>
            </div>
          ) : loadingForecast ? (
            <div className="space-y-2">{[1,2,3,4,5].map(i => <div key={i} className="h-10 rounded-lg bg-muted/40 animate-pulse" />)}</div>
          ) : (
            <div className="rounded-xl border overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 border-b">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Date</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Day</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Scheduled</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Approved Leaves</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Projected</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Status</th>
                                      </tr>
                </thead>
                <tbody className="divide-y">
                  {(forecast as ForecastDay[]).map(day => {
                    const campaign = (campaigns as Campaign[]).find(c => c.id === effForecastCampaignId);
                    const min = pickedTeamMin ?? (campaign?.minHeadcount ?? 0);
                    const isUnder = day.projected < min;
                    return (
                      <tr key={day.date} className={`hover:bg-muted/20 transition-colors ${isUnder ? "bg-red-50/50" : ""}`}>
                        <td className="px-4 py-3 font-mono text-xs">{day.date}</td>
                        <td className="px-4 py-3 text-muted-foreground">{DAY_FULL[day.dayOfWeek]}</td>
                        <td className="px-4 py-3">{day.scheduled}</td>
                        <td className="px-4 py-3 text-amber-600">{day.approvedLeaves > 0 ? day.approvedLeaves : "—"}</td>
                        <td className="px-4 py-3">
                          <span className={`font-semibold ${isUnder ? "text-red-600" : "text-emerald-600"}`}>{day.projected}</span>
                        </td>
                        <td className="px-4 py-3">
                          {isUnder ? (
                            <Badge className="bg-red-100 text-red-700 border-red-200 text-xs gap-1" variant="outline">
                              <AlertTriangle className="h-3 w-3" /> Under {min - day.projected} short
                            </Badge>
                          ) : (
                            <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 text-xs" variant="outline">
                              <CheckCircle2 className="h-3 w-3 inline mr-0.5" /> OK
                            </Badge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Operation Plan Tab */}
      {activeTab === "plan" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            {pickedTeamName && <span className="text-sm font-medium">Team {pickedTeamName}{pickedTeamMin != null ? <span className="text-muted-foreground font-normal"> · minimum {pickedTeamMin} per day</span> : null}</span>}
            {teamHasOneCampaign ? null : (
              <select
                className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm min-w-[180px]"
                value={planCampaignId ?? ""}
                onChange={e => { setPlanCampaignId(e.target.value ? Number(e.target.value) : null); setPlanWeekOffset(0); }}
              >
                <option value="">{positionMode ? `Select ${selectedClient?.name ?? "client"} group...` : "Select campaign..."}</option>
                {(teamCampaigns.length ? visibleCampaigns.filter(c => teamCampaigns.includes(c.id)) : visibleCampaigns).map(c => <option key={c.id} value={c.id}>{positionMode ? (selectedClient?.name ?? c.name) : c.name}</option>)}
              </select>
            )}
            {effPlanCampaignId != null && (
              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => setPlanWeekOffset(o => o - 1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-sm font-medium px-2">
                  {operationPlan ? `Week of ${operationPlan.weekStart}` : `Week ${planWeekOffset >= 0 ? "+" : ""}${planWeekOffset}`}
                </span>
                <Button variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => setPlanWeekOffset(o => o + 1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setPlanWeekOffset(0)}>This Week</Button>
              </div>
            )}
          </div>

          {effPlanCampaignId == null ? (
            <div className="text-center py-16 text-muted-foreground">
              <Grid3X3 className="h-10 w-10 mx-auto mb-3 opacity-25" />
              <p className="font-medium">{selectedTeam ? "Select a campaign to view this team's operation plan" : "Select a campaign to view the operation plan"}</p>
            </div>
          ) : loadingPlan ? (
            <div className="space-y-2">{[1,2,3,4,5].map(i => <div key={i} className="h-10 rounded-lg bg-muted/40 animate-pulse" />)}</div>
          ) : !operationPlan || operationPlan.grid.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground">
              <Users className="h-10 w-10 mx-auto mb-3 opacity-25" />
              <p className="font-medium">{selectedTeam ? "No agents in this team yet" : "No agents in this campaign"}</p>
            </div>
          ) : (
            <div className="rounded-xl border overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-muted/40 border-b">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold text-sm sticky left-0 bg-muted/40 min-w-[160px]">Agent</th>
                      {operationPlan.weekDays.map(day => (
                        <th key={day.date} className="px-3 py-3 font-semibold text-center min-w-[72px]">
                          <div>{day.label}</div>
                          <div className="text-[10px] font-normal text-muted-foreground">{day.date.slice(5)}</div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {operationPlan.grid.map((agent, i) => (
                      <tr key={agent.traineeCode} className={i % 2 === 0 ? "bg-background" : "bg-muted/20"}>
                        <td className="px-4 py-2.5 sticky left-0 bg-inherit">
                          <div className="font-medium text-sm">{agent.alias ?? agent.fullName}</div>
                          <div className="text-[10px] text-muted-foreground font-mono">{agent.traineeCode}</div>
                        </td>
                        {agent.days.map(day => (
                          <td key={day.date} className="px-3 py-2.5 text-center">
                            <span
                              className="inline-flex items-center justify-center w-8 h-8 rounded-full text-xs font-semibold"
                              style={{
                                background: day.status === "off" ? "#ef444422" : day.overtime ? "#059669" : "#22c55e22",
                                color: day.status === "off" ? "#ef4444" : day.overtime ? "#ffffff" : "#22c55e",
                              }}
                              title={day.overtime ? "Approved overtime — working on a day off" : undefined}
                            >
                              {/* Batch 63: approved overtime = a day off that is worked */}
                              {day.status === "off" ? "Off" : day.overtime ? "OT" : "On"}
                            </span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t bg-muted/40">
                    <tr>
                      <td className="px-4 py-2.5 font-semibold text-sm sticky left-0 bg-muted/40">Daily Count</td>
                      {operationPlan.weekDays.map(day => {
                        const working = operationPlan.grid.filter(a => a.days.find(d => d.date === day.date)?.status === "work").length;
                        const min = pickedTeamMin ?? ((operationPlan.campaign as Campaign | null)?.minHeadcount ?? 0);
                        return (
                          <td key={day.date} className="px-3 py-2.5 text-center">
                            <span className={`font-bold text-sm ${working < min ? "text-red-600" : "text-emerald-600"}`}>{working}</span>
                          </td>
                        );
                      })}
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
      {/* Break Schedule Tab */}
      {activeTab === "breaks" && (
        <BreakScheduleTab
          campaigns={selectedTeam && teamCampaignIds(selectedTeam).length ? visibleCampaigns.filter(c => teamCampaignIds(selectedTeam).includes(c.id)) : visibleCampaigns}
          positionMode={positionMode}
          clientName={selectedClient?.name ?? null}
          agents={selectedTeam ? (agents as WorkforceAgent[]).filter(a => a.teamId === selectedTeam.id) : teamFilter === "none" ? (agents as WorkforceAgent[]).filter(a => a.teamId == null) : (agents as WorkforceAgent[])}
          breakCampaignId={breakCampaignId}
          setBreakCampaignId={setBreakCampaignId}
          breakAgentCode={breakAgentCode}
          setBreakAgentCode={setBreakAgentCode}
          breakWeekOffset={breakWeekOffset}
          setBreakWeekOffset={setBreakWeekOffset}
          breakEntries={breakEntries}
          setBreakEntries={setBreakEntries}
          quickFillStart={quickFillStart}
          setQuickFillStart={setQuickFillStart}
          quickFillEnd={quickFillEnd}
          setQuickFillEnd={setQuickFillEnd}
          upsertBreaks={upsertBreaks}
        />
      )}
      {/* Edit Agent Dialog */}
      <Dialog open={editDialog} onOpenChange={setEditDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Pencil className="h-4 w-4" /> Edit Agent — {editingAgent?.traineeCode}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Full Name</label>
              <Input value={editForm.fullName ?? ""} onChange={e => setEditForm(f => ({ ...f, fullName: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">English Alias</label>
              <Input value={editForm.alias ?? ""} onChange={e => setEditForm(f => ({ ...f, alias: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Client / Campaign</label>
              <ClientCampaignSelect
                value={String(editForm.campaignId ?? "")}
                onChange={v => setEditForm(f => ({ ...f, campaignId: v, ...(clientForPickerValue(v, clients as ClientItem[], campaigns as Campaign[])?.id !== editPickedClient?.id ? { jobTitle: "" } : {}) }))}
                clients={clients as ClientItem[]}
                campaigns={campaigns as Campaign[]}
                placeholder="No client"
              />
            </div>
            {editIsPositionBased && (
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Position / Role</label>
                <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={editForm.jobTitle ?? ""} onChange={e => setEditForm(f => ({ ...f, jobTitle: e.target.value }))}>
                  <option value="">— no position —</option>
                  {(editPositions as Array<{ id: number; name: string }>).map(p => <option key={p.id} value={p.name}>{p.name}</option>)}
                  {editForm.jobTitle && !(editPositions as Array<{ name: string }>).some(p => p.name === editForm.jobTitle) && <option value={editForm.jobTitle}>{editForm.jobTitle} (not in list)</option>}
                </select>
                <p className="text-[11px] text-muted-foreground mt-1">Positions are managed from the client's position cards → "Manage positions".</p>
              </div>
            )}
            <div className={editIsPositionBased ? "hidden" : ""}>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">CRDTS</label>
              <Input value={editForm.crdts ?? ""} onChange={e => { setEditForm(f => ({ ...f, crdts: e.target.value })); setCrdtsOverride(false); }} placeholder="Enter credentials" />
              {crdtsConflict && (
                <div className={`mt-2 rounded-lg border p-2.5 text-xs ${crdtsConflict.inactive ? "bg-amber-50 border-amber-300 text-amber-900" : "bg-red-50 border-red-300 text-red-800"}`}>
                  <p className="font-semibold">⚠ CRDTS already in use</p>
                  <p className="mt-0.5">
                    This CRDTS belongs to <strong>{crdtsConflict.holder.fullName || crdtsConflict.holder.alias || crdtsConflict.holder.traineeCode}</strong>
                    {crdtsConflict.holder.traineeCode ? ` (${crdtsConflict.holder.traineeCode})` : ""} — status: <strong>{crdtsConflict.holder.agentStatus}</strong>.
                  </p>
                  {crdtsConflict.inactive ? (
                    <>
                      <p className="mt-1">They've left, so you can reassign it. Their records are kept and archived — nothing is deleted.</p>
                      <label className="mt-1.5 flex items-center gap-1.5 font-medium cursor-pointer">
                        <input type="checkbox" checked={crdtsOverride} onChange={e => setCrdtsOverride(e.target.checked)} />
                        Reassign this CRDTS to this agent (archive the previous holder)
                      </label>
                    </>
                  ) : (
                    <p className="mt-1 font-medium">That agent is still active — reassigning is blocked. Free up the CRDTS first.</p>
                  )}
                </div>
              )}
            </div>
            <div className={editIsPositionBased ? "hidden" : ""}>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Team Leader</label>
              <Input value={editForm.teamLeader ?? ""} onChange={e => setEditForm(f => ({ ...f, teamLeader: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Work Location</label>
              <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={editForm.workLocation ?? "office"} onChange={e => setEditForm(f => ({ ...f, workLocation: e.target.value }))}>
                <option value="office">🏢 Office</option>
                <option value="wfh">🏠 WFH</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">National ID</label>
              <Input value={editForm.nationalId ?? ""} onChange={e => setEditForm(f => ({ ...f, nationalId: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">ID Expiry</label>
              <Input type="date" value={editForm.nationalIdExpiry ?? ""} onChange={e => setEditForm(f => ({ ...f, nationalIdExpiry: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Contract End Date</label>
              <Input type="date" value={(editForm as Record<string,unknown>).contractEndDate as string ?? ""} onChange={e => setEditForm(f => ({ ...f, contractEndDate: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Probation End Date</label>
              <Input type="date" value={(editForm as Record<string,unknown>).probationEndDate as string ?? ""} onChange={e => setEditForm(f => ({ ...f, probationEndDate: e.target.value }))} />
            </div>
            <div className="col-span-2 space-y-2">
              <label className="flex items-center gap-2 cursor-pointer text-sm">
                <input type="checkbox" checked={!!((editForm as Record<string,unknown>).isOnProbation)} onChange={e => setEditForm(f => ({ ...f, isOnProbation: e.target.checked }))} />
                <span className="text-muted-foreground">Currently on probation</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-sm">
                <input type="checkbox" checked={!!((editForm as Record<string,unknown>).rehireEligible ?? true)} onChange={e => setEditForm(f => ({ ...f, rehireEligible: e.target.checked }))} />
                <span className="text-muted-foreground">Eligible for rehire</span>
              </label>
              {(_opsRole === "owner" || _opsRole === "admin") && editingAgent && (
                <label className="flex items-center gap-2 cursor-pointer text-sm">
                  <input title={whoCan("timeTracking.setMustLogAux")} type="checkbox" checked={!!(editingAgent as Record<string,unknown>).mustLogAux}
                    disabled={!canDo("timeTracking.setMustLogAux") || setMustLogAux.isPending}
                    onChange={(e) => {
                      const val = e.target.checked;
                      setMustLogAux.mutate({ traineeCode: editingAgent.traineeCode, mustLogAux: val }, {
                        onSuccess: () => { (editingAgent as Record<string,unknown>).mustLogAux = val; setEditingAgent({ ...editingAgent }); },
                      });
                    }} />
                  <span className="text-muted-foreground">Must Log AUX (managed attendance)</span>
                </label>
              )}
              {!((editForm as Record<string,unknown>).rehireEligible ?? true) && (
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Reason (not eligible for rehire)</label>
                  <Input value={(editForm as Record<string,unknown>).rehireNote as string ?? ""} onChange={e => setEditForm(f => ({ ...f, rehireNote: e.target.value }))} placeholder="e.g. Performance issues, conduct..." />
                </div>
              )}
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Date of Birth</label>
              <Input type="date" value={editForm.dateOfBirth ?? ""} onChange={e => setEditForm(f => ({ ...f, dateOfBirth: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Gender</label>
              <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={editForm.gender ?? ""} onChange={e => setEditForm(f => ({ ...f, gender: e.target.value }))}>
                <option value="">—</option><option value="male">Male</option><option value="female">Female</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Nationality</label>
              <Input value={editForm.nationality ?? ""} onChange={e => setEditForm(f => ({ ...f, nationality: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Marital Status</label>
              <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={editForm.maritalStatus ?? ""} onChange={e => setEditForm(f => ({ ...f, maritalStatus: e.target.value }))}>
                <option value="">—</option><option value="single">Single</option><option value="married">Married</option><option value="divorced">Divorced</option><option value="widowed">Widowed</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Military Status</label>
              <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={editForm.militaryStatus ?? ""} onChange={e => setEditForm(f => ({ ...f, militaryStatus: e.target.value }))}>
                <option value="">—</option><option value="completed">Completed</option><option value="exempt">Exempt</option><option value="postponed">Postponed</option><option value="not_applicable">Not applicable</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">City</label>
              <Input value={editForm.city ?? ""} onChange={e => setEditForm(f => ({ ...f, city: e.target.value }))} />
            </div>
            <div className="flex items-center gap-2 pt-1">
              <input type="checkbox" id="profileLocked" checked={editForm.profileLocked === true} onChange={e => setEditForm(f => ({ ...f, profileLocked: e.target.checked }))} />
              <label htmlFor="profileLocked" className="text-xs font-medium text-muted-foreground">Profile locked (uncheck to let the agent edit again)</label>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Join Date</label>
              <Input type="date" value={editForm.joinDateStr ?? ""} onChange={e => setEditForm(f => ({ ...f, joinDateStr: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Off Day 1</label>
              <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={editForm.offDay1 ?? ""} onChange={e => setEditForm(f => ({ ...f, offDay1: e.target.value }))}>
                <option value="">None</option>
                {DAY_FULL.map((d, i) => <option key={i} value={i}>{d}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Off Day 2</label>
              <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={editForm.offDay2 ?? ""} onChange={e => setEditForm(f => ({ ...f, offDay2: e.target.value }))}>
                <option value="">None</option>
                {DAY_FULL.map((d, i) => <option key={i} value={i}>{d}</option>)}
              </select>
            </div>
            <div className="col-span-2 flex items-center gap-2">
              <input
                type="checkbox"
                id="isActive"
                checked={editForm.isActive ?? true}
                onChange={e => setEditForm(f => ({ ...f, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-input"
              />
              <label htmlFor="isActive" className="text-sm font-medium">Active (working in operations)</label>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setEditDialog(false)}>Cancel</Button>
            <Button onClick={handleSaveAgent} disabled={updateAgent.isPending}>Save Changes</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Campaign Dialog */}
      <Dialog open={campaignDialog} onOpenChange={setCampaignDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingCampaign ? "Edit Campaign" : "New Campaign"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Campaign Name</label>
              <Input placeholder="e.g. CMPN-100" value={campaignForm.name} onChange={e => setCampaignForm(f => ({ ...f, name: e.target.value }))} />
            </div>
            {!editingCampaign && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="new-campaign-client" className="text-xs font-medium text-muted-foreground mb-1 block">Client</label>
                  <select id="new-campaign-client" className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm" value={campaignForm.clientId}
                    onChange={e => setCampaignForm(f => ({ ...f, clientId: e.target.value, teamId: "" }))}>
                    <option value="">Choose a client…</option>
                    {(clients as ClientItem[]).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="new-campaign-team" className="text-xs font-medium text-muted-foreground mb-1 block">Team that gets it</label>
                  <select id="new-campaign-team" className="w-full h-9 rounded-md border border-input bg-background px-2 text-sm disabled:opacity-50" value={campaignForm.teamId} disabled={!campaignForm.clientId}
                    onChange={e => setCampaignForm(f => ({ ...f, teamId: e.target.value }))}>
                    <option value="">{DEFAULT_TEAM_NAME} (default team)</option>
                    {newCampaignTeams.filter(t => t.isActive).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>
                <p className="col-span-2 text-[11px] text-muted-foreground -mt-1">After saving you land on the new campaign: add its agents (Add Agent, or move them in), then set working hours in the Operation Plan.</p>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Min Headcount / Day</label>
                <Input type="number" min={1} value={campaignForm.minHeadcount} onChange={e => setCampaignForm(f => ({ ...f, minHeadcount: e.target.value }))} />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Work Days</label>
                <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={campaignForm.workDays} onChange={e => setCampaignForm(f => ({ ...f, workDays: e.target.value as "all" | "weekdays" }))}>
                  <option value="all">All 7 days</option>
                  <option value="weekdays">Weekdays only</option>
                </select>
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Notes (optional)</label>
              <Input placeholder="Any notes about this campaign..." value={campaignForm.notes} onChange={e => setCampaignForm(f => ({ ...f, notes: e.target.value }))} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCampaignDialog(false)}>Cancel</Button>
            <Button onClick={handleSaveCampaign} disabled={createCampaign.isPending || updateCampaign.isPending}>
              {editingCampaign ? "Update" : "Create"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Add Agent to Operations Dialog */}
      <Dialog open={addAgentDialog} onOpenChange={(o) => { setAddAgentDialog(o); if (!o) setAddAgentForm(EMPTY_ADD_FORM); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><UserPlus className="h-5 w-5 text-emerald-600" /> Add Agent to Operations</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {/* Info banner */}
            <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950/40 px-3 py-2.5 text-xs text-blue-800 dark:text-blue-300">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 mt-0.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
              <span>Only candidates with <strong>Accepted</strong> status appear here. To add an agent, go to the <strong>Candidates</strong> tab, find the candidate, and set their status to <em>Accepted</em> first.</span>
            </div>
            {/* Empty state when no eligible candidates */}
            {(eligibleCandidates as Array<{candidateId: number; traineeCode: string | null; name: string; phone: string | null; source: string}>).length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-md border border-dashed border-muted-foreground/30 bg-muted/30 px-4 py-6 text-center">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-muted-foreground/50" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}><path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                <p className="text-sm font-medium text-muted-foreground">No accepted candidates available</p>
                <p className="text-xs text-muted-foreground/70">Go to the <strong>Candidates</strong> tab and accept a candidate first, then they will appear here.</p>
              </div>
            ) : (
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Select Candidate</label>
              <select
                className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                value={addAgentForm.candidateId}
                onChange={(e) => {
                  const candidateId = e.target.value;
                  const selected = (eligibleCandidates as Array<{candidateId: number; traineeCode: string | null; name: string; phone: string | null; source: string}>).find(c => String(c.candidateId) === candidateId);
                  if (selected) {
                    setAddAgentForm(f => ({
                      ...f,
                      candidateId: String(selected.candidateId),
                      traineeCode: selected.traineeCode ?? "",
                      fullName: selected.name,
                    }));
                  } else {
                    setAddAgentForm(f => ({ ...f, candidateId: "", traineeCode: "", fullName: "" }));
                  }
                }}
              >
                <option value="">Select candidate...</option>
                {(eligibleCandidates as Array<{candidateId: number; traineeCode: string | null; name: string; phone: string | null; source: string}>).map(c => (
                  <option key={c.candidateId} value={c.candidateId}>
                    {c.name}{c.traineeCode ? ` (${c.traineeCode})` : ""}
                  </option>
                ))}
              </select>
            </div>
            )}
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
              <p className="text-xs font-medium text-amber-800">T-Code assigned in Training</p>
              <p className="text-xs text-amber-700 mt-0.5">The T-ID (trainee code) is assigned from the Training page once the agent is added to a batch. You don't need to set it here.</p>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Full Name</label>
              <Input placeholder="Full name" value={addAgentForm.fullName} onChange={e => setAddAgentForm(f => ({ ...f, fullName: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">English Alias (optional)</label>
              <Input placeholder="e.g. Jordan" value={addAgentForm.alias} onChange={e => setAddAgentForm(f => ({ ...f, alias: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Client / Campaign</label>
              <ClientCampaignSelect
                value={addAgentForm.campaignId}
                onChange={v => setAddAgentForm(f => ({ ...f, campaignId: v, jobTitle: "" }))}
                clients={clients as ClientItem[]}
                campaigns={campaigns as Campaign[]}
              />
            </div>
            {addIsPositionBased && (
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Position / Role</label>
                <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={addAgentForm.jobTitle} onChange={e => setAddAgentForm(f => ({ ...f, jobTitle: e.target.value }))}>
                  <option value="">Select position...</option>
                  {(addPositions as Array<{ id: number; name: string }>).map(p => <option key={p.id} value={p.name}>{p.name}</option>)}
                </select>
                {(addPositions as unknown[]).length === 0 && <p className="text-[11px] text-amber-600 mt-1">No positions defined for {addClient?.name} — add them from the position cards → Manage positions.</p>}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Shift Hours{addIsPositionBased ? " (ET)" : ""}</label>
                <Input placeholder="e.g. 9:00 AM - 5:00 PM" value={addAgentForm.shiftHours} onChange={e => setAddAgentForm(f => ({ ...f, shiftHours: e.target.value }))} />
              </div>
              <div className={addIsPositionBased ? "hidden" : ""}>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Team Leader</label>
                <Input placeholder="Team leader name" value={addAgentForm.teamLeader} onChange={e => setAddAgentForm(f => ({ ...f, teamLeader: e.target.value }))} />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Credentials</label>
              <Input placeholder="Dialer / hub credentials" value={addAgentForm.dialerCredentials} onChange={e => setAddAgentForm(f => ({ ...f, dialerCredentials: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Off Day 1</label>
                <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={addAgentForm.offDay1} onChange={e => setAddAgentForm(f => ({ ...f, offDay1: e.target.value }))}>
                  <option value="">Select day...</option>
                  {DAY_NAMES.map((d, i) => <option key={i} value={i}>{d}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1 block">Off Day 2</label>
                <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm" value={addAgentForm.offDay2} onChange={e => setAddAgentForm(f => ({ ...f, offDay2: e.target.value }))}>
                  <option value="">Select day...</option>
                  {DAY_NAMES.map((d, i) => <option key={i} value={i}>{d}</option>)}
                </select>
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setAddAgentDialog(false)}>Cancel</Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
              disabled={createWorkforceAgent.isPending || !addAgentForm.traineeCode || !addAgentForm.fullName || !addAgentForm.candidateId}
              onClick={async () => {
                if (!addAgentForm.traineeCode.trim()) { toast.error("Trainee code required"); return; }
                if (!addAgentForm.fullName.trim()) { toast.error("Full name required"); return; }
                if (!addAgentForm.candidateId) { toast.error("Please select a candidate"); return; }
                if (addIsPositionBased && !addAgentForm.jobTitle) { toast.error("Pick a position for this agent"); return; }
                let addCampaignId: number | undefined;
                try { addCampaignId = await resolveCampaignId(addAgentForm.campaignId); }
                catch (e) { toast.error(getErrorMessage(e)); return; }
                createWorkforceAgent.mutate({
                  traineeCode: addAgentForm.traineeCode.trim(),
                  candidateId: Number(addAgentForm.candidateId),
                  fullName: addAgentForm.fullName.trim(),
                  alias: addAgentForm.alias || undefined,
                  campaignId: addCampaignId,
                  shiftHours: addAgentForm.shiftHours || undefined,
                  teamLeader: addIsPositionBased ? undefined : (addAgentForm.teamLeader || undefined),
                  jobTitle: addIsPositionBased ? (addAgentForm.jobTitle || undefined) : undefined,
                  offDay1: addAgentForm.offDay1 !== "" ? Number(addAgentForm.offDay1) : undefined,
                  offDay2: addAgentForm.offDay2 !== "" ? Number(addAgentForm.offDay2) : undefined,
                  joinDate: Date.now(),
                  dialerCredentials: addAgentForm.dialerCredentials || undefined,
                });
              }}
            >
              <UserPlus className="h-4 w-4" /> Add to Operations
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {/* Bulk Generate Credentials Dialog */}
      <Dialog open={bulkCredDialog} onOpenChange={(o) => { setBulkCredDialog(o); if (!o) setBulkCredResults([]); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><RefreshCw className="h-5 w-5 text-blue-600" /> Generate Agent Credentials</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">This will generate a unique one-time portal password for every Operations agent and export them as CSV. Agents must change their password on first login.</p>
            <div className="flex items-center gap-3">
              <select
                className="flex-1 h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                defaultValue=""
                id="bulk-cred-campaign"
              >
                <option value="">All campaigns</option>
                {(campaigns as Campaign[]).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <Button title={whoCan("workforce.bulkGenerateCredentials")}
                onClick={() => {
                  const sel = document.getElementById('bulk-cred-campaign') as HTMLSelectElement;
                  const cid = sel.value ? parseInt(sel.value) : undefined;
                  if (!confirm("Generate portal credentials for every agent WITHOUT a login" + (cid ? " in this campaign" : "") + "? Agents who already have one are skipped.")) return;
                  bulkGenerateCreds.mutate({ campaignId: cid });
                }}
                disabled={!canDo("workforce.bulkGenerateCredentials") || bulkGenerateCreds.isPending}
                className="gap-1.5"
              >
                <RefreshCw className={`h-4 w-4 ${bulkGenerateCreds.isPending ? 'animate-spin' : ''}`} />
                {bulkGenerateCreds.isPending ? 'Generating...' : 'Generate'}
              </Button>
            </div>
            {bulkCredResults.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">{bulkCredResults.length} credential(s) generated</span>
                  <Button size="sm" variant="outline" className="gap-1.5" onClick={downloadCredentialsCSV}>
                    <ExternalLink className="h-3.5 w-3.5" /> Download CSV
                  </Button>
                </div>
                <div className="rounded-lg border overflow-hidden max-h-60 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/40 border-b">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Agent Name</th>
                        <th className="text-left px-3 py-2 font-medium">Code</th>
                        <th className="text-left px-3 py-2 font-medium">Password</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {bulkCredResults.map(r => (
                        <tr key={r.traineeCode}>
                          <td className="px-3 py-2">{r.fullName}</td>
                          <td className="px-3 py-2 font-mono">{r.traineeCode}</td>
                          <td className="px-3 py-2 font-mono">{r.password}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setBulkCredDialog(false)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Export Modal ── */}
      <Dialog open={showExportModal} onOpenChange={setShowExportModal}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Export Agents</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Select the columns to include. Exports <strong>{filteredAgents.length}</strong> agent{filteredAgents.length !== 1 ? "s" : ""} matching current filters.
            </p>
            {/* Select All / Clear All */}
            <div className="flex gap-2">
              <button
                className="text-xs text-primary underline-offset-2 hover:underline"
                onClick={() => setSelectedExportCols(new Set(EXPORT_COLUMNS.map(c => c.key)))}
              >Select All</button>
              <span className="text-muted-foreground text-xs">·</span>
              <button
                className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                onClick={() => setSelectedExportCols(new Set())}
              >Clear All</button>
            </div>
            {/* Column checkboxes */}
            <div className="grid grid-cols-2 gap-2">
              {EXPORT_COLUMNS.map(col => (
                <label key={col.key} className="flex items-center gap-2 cursor-pointer select-none">
                  <Checkbox
                    checked={selectedExportCols.has(col.key)}
                    onCheckedChange={() => toggleExportCol(col.key)}
                  />
                  <span className="text-sm">{col.label}</span>
                </label>
              ))}
            </div>
            {/* Preview */}
            {selectedExportCols.size > 0 && (
              <p className="text-xs text-muted-foreground">
                Preview columns: {EXPORT_COLUMNS.filter(c => selectedExportCols.has(c.key)).map(c => c.label).join(", ")}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" size="sm" onClick={() => setShowExportModal(false)}>Cancel</Button>
              <Button size="sm" className="gap-1.5" onClick={runExport} disabled={selectedExportCols.size === 0}>
                <Download className="h-3.5 w-3.5" /> Export CSV
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}


// ── Exit Process dialog: checklist REQUIRED before settle & archive ──────────
function ExitProcessDialog({ agent, onClose }: { agent: { traineeCode: string; fullName: string | null; agentStatus?: string | null }; onClose: () => void }) {
  const utils = trpc.useUtils();
  const { data: existing } = trpc.exit.get.useQuery({ traineeCode: agent.traineeCode });
  const [f, setF] = useState<{ exitType: string; exitInterview: boolean; clearance: boolean; assetsReturned: boolean; lastWorkingDay: string; notes: string } | null>(null);
  useEffect(() => {
    if (f === null && existing !== undefined) {
      setF({
        exitType: (existing?.exitType as string) ?? (agent.agentStatus === "terminated" ? "termination" : "resignation"),
        exitInterview: existing?.exitInterview ?? false,
        clearance: existing?.clearance ?? false,
        assetsReturned: existing?.assetsReturned ?? false,
        lastWorkingDay: existing?.lastWorkingDay ?? "",
        notes: existing?.notes ?? "",
      });
    }
  }, [existing, f, agent.agentStatus]);
  const save = trpc.exit.upsert.useMutation({ onError: (e) => toast.error(e.message) });
  const archive = trpc.exit.archive.useMutation({
    onSuccess: () => { toast.success("Agent archived — exit checklist complete"); utils.workforce.list.invalidate(); onClose(); },
    onError: (e) => toast.error(e.message),
  });
  if (!f) return <Dialog open onOpenChange={onClose}><DialogContent className="max-w-md"><p className="text-sm text-muted-foreground p-4">Loading…</p></DialogContent></Dialog>;
  const isSettled = existing?.settlementDone ?? false;
  const checklistComplete = !!f.exitType && f.exitInterview && f.clearance && f.assetsReturned && !!f.lastWorkingDay;
  const canArchive = isSettled && checklistComplete;
  const CheckRow = ({ label, k }: { label: string; k: "exitInterview" | "clearance" | "assetsReturned" }) => (
    <label className="flex items-center gap-2 text-sm cursor-pointer">
      <input type="checkbox" checked={f[k]} onChange={e => setF({ ...f, [k]: e.target.checked })} /> {label}
    </label>
  );
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Exit checklist — {agent.fullName || agent.traineeCode}</DialogTitle></DialogHeader>
        {/* Step 1 status: settlement (done via Mark Settled in the pending list) */}
        <div className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${isSettled ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-amber-50 border-amber-200 text-amber-800"}`}>
          <span className="text-base">{isSettled ? "✅" : "⏳"}</span>
          <span className="font-medium">{isSettled ? "Salary settled" : "Salary not yet settled — use “Mark settled” in the pending list first"}</span>
        </div>
        <p className="text-xs text-muted-foreground">Complete the checklist below. Archiving requires salary settled + all items done.</p>
        {/* Batch 67: said up front, so nobody presses a button that is not theirs */}
        {(!canDo("exit.upsert") || !canDo("exit.markSettled") || !canDo("exit.archive")) && (
          <p role="note" data-testid="exit-who-does-what" className="text-xs rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">
            {!canDo("exit.upsert") ? "You can read this checklist. It is filled in and saved by HR or a manager." : "You can fill in and save this checklist."}{!canDo("exit.markSettled") ? " Marking the salary as settled is done by Finance, HR or a manager." : ""}{!canDo("exit.archive") ? " Archiving is done by HR or a manager once everything is complete." : ""}
          </p>
        )}
        <div className="space-y-2.5">
          <div>
            <label className="text-xs font-medium block mb-1">Exit type</label>
            <select className="border rounded-md px-2 py-2 text-sm bg-background w-full" value={f.exitType} onChange={e => setF({ ...f, exitType: e.target.value })}>
              <option value="resignation">استقالة (Resignation)</option>
              <option value="termination">فصل (Termination)</option>
              <option value="contract_end">انتهاء عقد (Contract end)</option>
            </select>
          </div>
          <CheckRow label="Exit interview done" k="exitInterview" />
          <CheckRow label="Clearance complete" k="clearance" />
          <CheckRow label="استلام العهد — company property returned" k="assetsReturned" />
          <div>
            <label className="text-xs font-medium block mb-1">آخر يوم عمل (last working day)</label>
            <Input type="date" value={f.lastWorkingDay} onChange={e => setF({ ...f, lastWorkingDay: e.target.value })} />
          </div>
          <Input placeholder="Notes (optional)" value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} />
        </div>
        <DialogFooter className="gap-2">
          <Button title={whoCan("exit.upsert")} variant="outline" onClick={async () => { await save.mutateAsync({ traineeCode: agent.traineeCode, exitType: f.exitType as "resignation" | "termination" | "contract_end", exitInterview: f.exitInterview, clearance: f.clearance, assetsReturned: f.assetsReturned, lastWorkingDay: f.lastWorkingDay || undefined, notes: f.notes || undefined }); toast.success("Progress saved"); }} disabled={!canDo("exit.upsert") || save.isPending}>Save progress</Button>
          <Button title={whoCan("exit.archive") ?? whoCan("exit.upsert")} style={{ background: canArchive ? "#059669" : "#9CA3AF" }} className="text-white" disabled={!canDo("exit.archive") || !canDo("exit.upsert") || !canArchive || archive.isPending}
            onClick={async () => { await save.mutateAsync({ traineeCode: agent.traineeCode, exitType: f.exitType as "resignation" | "termination" | "contract_end", exitInterview: f.exitInterview, clearance: f.clearance, assetsReturned: f.assetsReturned, lastWorkingDay: f.lastWorkingDay || undefined, notes: f.notes || undefined }); archive.mutate({ traineeCode: agent.traineeCode }); }}>
            {archive.isPending ? "Archiving…" : "Archive agent"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
