import { canDo, whoCan } from "@/lib/access";
import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  ArrowLeft, User, FileText, CreditCard, MessageSquare,
  Plus, Trash2, ExternalLink, CheckCircle2, AlertTriangle, Info,
  Star, Building2, Phone, Mail, Calendar, Clock, Shield,
  LogOut, XCircle, KeyRound, MoreVertical, Pencil, GraduationCap, History,
  Briefcase, Wallet, TrendingUp, ArrowRightLeft,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { EmployeeFileDownload } from "@/components/EmployeeFileDownload";
import { IssueWarningForm, PolicyLine } from "@/components/IssueWarningForm";
import { useAuth } from "@/_core/hooks/useAuth";
import { Eye } from "lucide-react";
import { DecisionReasonSelect } from "@/components/DecisionReasonSelect";
import { decisionProblem } from "@shared/decisionReasons";

const BRAND = "#8B1A1A";

const moneyEGP = (v: unknown) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return isNaN(n) || n === 0 ? "—" : `EGP ${n.toLocaleString("en-EG", { maximumFractionDigits: 0 })}`;
};
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type Tab = "recruitment" | "payroll" | "commission" | "documents" | "payment" | "comments" | "coaching" | "history" | "warnings";

const TAG_CONFIG = {
  note:     { label: "Note",     icon: Info,          color: "bg-blue-100 text-blue-700 border-blue-200" },
  warning:  { label: "Warning",  icon: AlertTriangle,  color: "bg-amber-100 text-amber-700 border-amber-200" },
  resolved: { label: "Resolved", icon: CheckCircle2,  color: "bg-emerald-100 text-emerald-700 border-emerald-200" },
};

const DOC_TYPE_LABELS: Record<string, string> = {
  criminal_record: "Criminal Record",
  military_status: "Military Status",
  insurance_status: "Insurance Status",
  national_id: "National ID",
  certificate: "Certificate",
  cv: "CV / Resume",
  contract: "Contract",
  photo: "Photo",
  other: "Other",
};

const PAYMENT_TYPE_LABELS: Record<string, string> = {
  wallet: "Mobile Wallet",
  bank: "Bank Transfer",
};

const WALLET_PROVIDER_LABELS: Record<string, string> = {
  vodafone_cash: "Vodafone Cash",
  orange_cash: "Orange Cash",
};

export default function AgentProfilePage() {
  const params = useParams<{ code: string }>();
  const traineeCode = params.code ?? "";
  const [location, navigate] = useLocation();
  // Batch 49: the same profile opens from Operations and from HR's Agent Profiles — "Back" returns to where you came from.
  const backTo = location.startsWith("/agent-profiles") ? "/agent-profiles" : "/operations";
  const [activeTab, setActiveTab] = useState<Tab>("documents");

  // Data
  const { data: profile, isLoading, isError: profileFailed, error: profileError, refetch } = trpc.workforce.getAgentFullProfile.useQuery(
    { traineeCode },
    { enabled: !!traineeCode }
  );
  const { data: campaigns = [] } = trpc.campaigns.list.useQuery();
  const { data: teamLeaders = [] } = trpc.settings.listTeamLeaders.useQuery();
  const utils = trpc.useUtils();
  // Batch 38: how many formal warnings this person has — shown beside the name and on the Warnings tab.
  const warningsFor = (profile as { agent?: { traineeCode?: string } } | undefined)?.agent?.traineeCode ?? "";
  const { data: warningCount } = trpc.warnings.countFor.useQuery({ traineeCode: warningsFor }, { enabled: !!warningsFor });
  const { data: pendingSep } = trpc.separation.getPendingForAgent.useQuery({ agentCode: traineeCode }, { enabled: !!traineeCode });

  // ── Separation dialogs ────────────────────────────────────────────────────
  const [separationDialog, setSeparationDialog] = useState<"resign" | "terminate" | null>(null);
  // Batch 32: withdraw a resignation that is scheduled but has not taken effect yet.
  const [withdrawDialog, setWithdrawDialog] = useState(false);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [separationReason, setSeparationReason] = useState("");
  const [separationCode, setSeparationCode] = useState(""); // Batch 48: reason from the list, required with the notes
  const [separationEffectiveDate, setSeparationEffectiveDate] = useState("");
  const [deleteDialog, setDeleteDialog] = useState(false);
  // Batch 7: permanent delete is allowed for owner/admin, HR, managers and ops managers (server-enforced).
  const { user: _me } = useAuth();
  const myRole = (_me as { role?: string } | null)?.role ?? "";
  const canForceDelete = ["owner", "admin", "hr", "manager", "ops_manager"].includes(myRole);
  // Agent-profile audit AP-03: offer only what this login can actually do (the server refuses the rest anyway).
  const canPromote = ["owner", "admin"].includes(myRole);
  const canTransfer = ["owner", "admin", "hr"].includes(myRole);
  const canSeparate = ["owner", "admin", "hr", "manager", "ops_manager"].includes(myRole);
  const canResetPassword = ["owner", "admin", "hr", "manager"].includes(myRole);
  const canDeleteWarning = ["owner", "admin"].includes(myRole);
  // Batch 50: a one-time link from the server opens the employee's portal in a new tab, read only, for 30 minutes.
  const openHub = trpc.agent.openAsOwner.useMutation({
    onSuccess: (res) => {
      // The link works once and for one minute. A blocked pop-up opens it in this tab instead.
      const tab = window.open(res.url, "_blank");
      if (tab) tab.opener = null; else window.location.assign(res.url);
      toast.success(`Opening ${res.name}'s hub — view only, ${res.minutes} minutes`);
    },
    onError: (e) => toast.error(e.message),
  });
  const [resetPwDialog, setResetPwDialog] = useState(false);
  const [newPwResult, setNewPwResult] = useState<string | null>(null);

  // ── Transfer ──────────────────────────────────────────────────────────────
  const [transferDialog, setTransferDialog] = useState(false);
  const [transferClientId, setTransferClientId] = useState<number | null>(null);
  const [transferCampaignId, setTransferCampaignId] = useState<number | null>(null);
  const [transferJobTitle, setTransferJobTitle] = useState("");

  const { data: allClients = [] } = trpc.clients.list.useQuery();


  const transferCampaign = trpc.exit.transferCampaign.useMutation({
    onSuccess: (res) => {
      toast.success("Agent transferred successfully");
      for (const w of (res?.warnings ?? [])) toast.warning(w, { duration: Infinity, closeButton: true }); // Batch 52
      setTransferDialog(false);
      setTransferClientId(null);
      setTransferCampaignId(null);
      setTransferJobTitle("");
      refetch();
      utils.workforce.list.invalidate();
    },
    onError: (e: { message: string }) => toast.error(e.message),
  });

  function openTransferDialog() {
    setTransferClientId(null);
    setTransferCampaignId(null);
    setTransferJobTitle("");
    setTransferDialog(true);
  }

  const transferTargetClient = (allClients as Array<{ id: number; name: string; timeTrackingEnabled?: boolean; positionBased?: boolean }>).find(c => c.id === transferClientId);
  // Position-based clients (Quantum) take a position from the client's managed list instead of a campaign.
  const isTransferTargetQuantum = transferTargetClient?.positionBased ?? transferTargetClient?.timeTrackingEnabled ?? false;
  const { data: transferPositions = [] } = trpc.clients.positions.useQuery({ clientId: transferClientId ?? 0 }, { enabled: !!transferClientId && isTransferTargetQuantum });

  // This agent's client: position-based → show Position instead of Campaign / Team Leader everywhere on this page.
  const agentCampaignRow = (campaigns as Array<{ id: number; clientId: number | null }>).find(c => c.id === profile?.agent?.campaignId);
  const agentClient = (allClients as Array<{ id: number; name: string; positionBased?: boolean }>).find(c => c.id === agentCampaignRow?.clientId);
  const agentIsPositionBased = !!agentClient?.positionBased;
  const { data: agentClientPositions = [] } = trpc.clients.positions.useQuery({ clientId: agentClient?.id ?? 0 }, { enabled: agentIsPositionBased });
  const campaignsForClient = (campaigns as Array<{ id: number; name: string; clientId: number | null; clientName: string | null }>)
    .filter(c => c.clientId === transferClientId);

  // Auto-select the first campaign when switching to a Quantum-style client
  useEffect(() => {
    if (campaignsForClient.length > 0 && transferCampaignId === null) {
      setTransferCampaignId(campaignsForClient[0].id);
    }
  }, [campaignsForClient, transferCampaignId]);

  // ── Promote to Hub ────────────────────────────────────────────────────────
  const [promoteDialog, setPromoteDialog] = useState(false);
  const [promoteRole, setPromoteRole] = useState<"team_lead" | "manager" | "hr" | "ops_manager" | "finance" | "admin">("team_lead");
  const [promoteEmail, setPromoteEmail] = useState("");
  const [promoteResult, setPromoteResult] = useState<{ hubUserFound: boolean; hubUserEmail: string | null } | null>(null);

  const resignOnSpot = trpc.separation.resignOnSpot.useMutation({
    onSuccess: () => {
      toast.success("Agent marked as resigned and removed from system");
      setSeparationDialog(null);
      setSeparationReason("");
      utils.workforce.list.invalidate();
      navigate(backTo);
    },
    onError: (e) => toast.error(e.message),
  });

  const terminateAgent = trpc.separation.terminate.useMutation({
    onSuccess: () => {
      toast.success("Agent terminated and removed from system");
      setSeparationDialog(null);
      setSeparationReason("");
      utils.workforce.list.invalidate();
      navigate(backTo);
    },
    onError: (e) => toast.error(e.message),
  });

  const scheduleResignationMut = trpc.separation.scheduleResignation.useMutation({
    onSuccess: () => {
      toast.success("Resignation scheduled — agent stays active until the effective date");
      setSeparationDialog(null); setSeparationReason(""); setSeparationEffectiveDate("");
      utils.separation.getPendingForAgent.invalidate({ agentCode: traineeCode });
      utils.workforce.list.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const cancelScheduledMut = trpc.separation.cancelScheduled.useMutation({
    onSuccess: () => {
      toast.success("Scheduled resignation cancelled");
      utils.separation.getPendingForAgent.invalidate({ agentCode: traineeCode });
      utils.workforce.list.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const withdrawResignationMut = trpc.separation.withdrawResignation.useMutation({
    onSuccess: () => {
      toast.success("Resignation withdrawn — the agent stays employed");
      setWithdrawDialog(false); setWithdrawReason("");
      utils.separation.getPendingForAgent.invalidate({ agentCode: traineeCode });
      utils.workforce.list.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  const forceDelete = trpc.workforce.forceDelete.useMutation({
    onSuccess: () => {
      toast.success("Agent and candidate record permanently deleted");
      setDeleteDialog(false);
      utils.workforce.list.invalidate();
      navigate(backTo);
    },
    onError: (e) => toast.error(e.message),
  });

  const resetPassword = trpc.agent.resetPassword.useMutation({
    onSuccess: (data) => {
      setNewPwResult(data.password);
      setResetPwDialog(true);
    },
    onError: (e) => toast.error(e.message),
  });

  const promoteToHub = trpc.workforce.promoteToHub.useMutation({
    onSuccess: (result) => {
      setPromoteResult(result);
      utils.workforce.list.invalidate();
      refetch();
    },
    onError: (e) => toast.error(e.message),
  });

  // ── Edit Info ─────────────────────────────────────────────────────────────
  const [editDialog, setEditDialog] = useState(false);
  const [editForm, setEditForm] = useState<{
    teamLeader: string; nestingStatus: "nesting" | "active" | "senior"; shiftHours: string; jobTitle: string;
  }>({ teamLeader: "", nestingStatus: "active", shiftHours: "", jobTitle: "" });

  const updateAgent = trpc.workforce.update.useMutation({
    onSuccess: (res) => {
      refetch(); toast.success("Agent info updated"); setEditDialog(false);
      for (const w of ((res as { warnings?: string[] } | undefined)?.warnings ?? [])) toast.warning(w, { duration: Infinity, closeButton: true }); // Batch 52
    },
    onError: (e) => toast.error(e.message),
  });

  function openEditInfo() {
    if (!profile) return;
    setEditForm({
      teamLeader: profile.agent?.teamLeader ?? "",
      nestingStatus: ((profile.agent as any)?.nestingStatus as "nesting" | "active" | "senior") ?? "active",
      shiftHours: profile.agent?.shiftHours ?? "",
      jobTitle: (profile.agent as { jobTitle?: string | null } | undefined)?.jobTitle ?? "",
    });
    setEditDialog(true);
  }

  // ── Comments ──────────────────────────────────────────────────────────────
  const [commentDialog, setCommentDialog] = useState(false);
  const [commentForm, setCommentForm] = useState({ content: "", tag: "note" as "note" | "warning" | "resolved" });
  const addComment = trpc.agentComments.add.useMutation({
    onSuccess: () => { refetch(); toast.success("Comment added"); setCommentDialog(false); setCommentForm({ content: "", tag: "note" }); },
    onError: (e) => toast.error(e.message),
  });
  const deleteComment = trpc.agentComments.delete.useMutation({
    onSuccess: () => { refetch(); toast.success("Comment deleted"); },
    onError: (e) => toast.error(e.message),
  });

  // ── Payment Methods ───────────────────────────────────────────────────────
  const [payDialog, setPayDialog] = useState(false);
  const [payForm, setPayForm] = useState<{
    id?: number; type: "wallet" | "bank";
    walletProvider?: "vodafone_cash" | "orange_cash"; walletPhone?: string; walletName?: string;
    bankName?: string; bankAccountOrPhone?: string; bankFullName?: string; isPreferred?: boolean;
  }>({ type: "wallet" });
  const upsertPayment = trpc.paymentMethods.adminUpsert.useMutation({
    onSuccess: () => { refetch(); toast.success("Payment method saved"); setPayDialog(false); },
    onError: (e) => toast.error(e.message),
  });
  const deletePayment = trpc.paymentMethods.adminDelete.useMutation({
    onSuccess: (out) => { refetch(); toast.success("Payment method deleted"); for (const w of (out as { warnings?: string[] } | undefined)?.warnings ?? []) toast.warning(w, { duration: Infinity, closeButton: true }); },
    onError: (e) => toast.error(e.message),
  });
  const setPreferred = trpc.paymentMethods.adminSetPreferred.useMutation({
    onSuccess: () => { refetch(); toast.success("Preferred payment updated"); },
    onError: (e) => toast.error(e.message),
  });

  function openAddPayment() { setPayForm({ type: "wallet" }); setPayDialog(true); }
  function openEditPayment(pm: NonNullable<typeof profile>["paymentMethods"][number]) {
    setPayForm({
      id: pm.id, type: pm.type,
      walletProvider: pm.walletProvider ?? undefined,
      walletPhone: pm.walletPhone ?? undefined,
      walletName: pm.walletName ?? undefined,
      bankName: pm.bankName ?? undefined,
      bankAccountOrPhone: pm.bankAccountOrPhone ?? undefined,
      bankFullName: pm.bankFullName ?? undefined,
      isPreferred: pm.isPreferred,
    });
    setPayDialog(true);
  }

  if (isLoading) {
    return (
      <div className="p-8 space-y-4">
        {[1,2,3].map(i => <div key={i} className="h-16 rounded-xl bg-muted/40 animate-pulse" />)}
      </div>
    );
  }

  if (profileFailed) {
    // AP-10: a failed load is not "agent not found".
    return (
      <div role="alert" className="p-8 text-center space-y-3">
        <p className="font-semibold text-foreground">This profile could not be loaded</p>
        <p className="text-sm text-muted-foreground">{profileError?.message || "Please try again."}</p>
        <div className="flex justify-center gap-2">
          <Button variant="outline" onClick={() => refetch()}>Try again</Button>
          <Button variant="outline" onClick={() => navigate(backTo)}><ArrowLeft className="h-4 w-4 mr-2" /> Back</Button>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="p-8 text-center space-y-3">
        <p className="font-semibold text-foreground">Agent not found</p>
        <p className="text-sm text-muted-foreground">
          No agent record found for ID: <code className="bg-muted px-1.5 py-0.5 rounded text-xs font-mono">{traineeCode}</code>
        </p>
        <p className="text-xs text-muted-foreground">
          This can happen if the agent has no T-code assigned yet, or was recently added. Try editing the agent in Operations to assign a T-code or CRDTS.
        </p>
        <Button variant="outline" className="mt-4" onClick={() => navigate(backTo)}>
          <ArrowLeft className="h-4 w-4 mr-2" /> Back
        </Button>
      </div>
    );
  }

  const { agent, documents, paymentMethods, comments, candidate, payroll, adjustments = [] } = profile as typeof profile & { adjustments?: Array<{ id: number; crdts: string; month: string; type: string; amount: string; label: string | null; createdAt: number; createdBy: string | null }> };
  const campaign = (campaigns as Array<{id: number; name: string}>).find(c => c.id === agent.campaignId);
  const offDays = [agent.offDay1, agent.offDay2].filter(d => d !== null && d !== undefined) as number[];
  // AP-08: "still employed" comes from the status. A leaver never gets the employment actions.
  const hasLeft = ["resigned", "terminated", "blacklisted"].includes(agent.agentStatus ?? "");
  const isActive = !hasLeft;
  const nestingStatus = (agent as any).nestingStatus as string | undefined;

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-6">
      {/* Back button — and, Batch 71, this employee's whole file as one download */}
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" size="sm" className="gap-1.5 -ml-2 text-muted-foreground hover:text-foreground" onClick={() => navigate(backTo)}>
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>
        <EmployeeFileDownload traineeCode={agent.traineeCode} employeeName={agent.fullName} />
      </div>

      {/* Profile Header Card */}
      <Card className="border-0 shadow-sm">
        <CardContent className="p-6">
          <div className="flex items-start gap-5">
            {agent.avatarUrl ? (
              <img src={agent.avatarUrl} alt={agent.fullName}
                className="w-16 h-16 rounded-2xl object-cover flex-shrink-0" />
            ) : (
              <div className="w-16 h-16 rounded-2xl flex items-center justify-center text-white text-2xl font-bold flex-shrink-0"
                style={{ background: BRAND }}>
                {agent.fullName.charAt(0).toUpperCase()}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-xl font-bold text-foreground">{agent.fullName}</h1>
                {agent.alias && <span className="text-muted-foreground text-sm">({agent.alias})</span>}
                {(warningCount?.total ?? 0) > 0 && (
                  <button type="button" onClick={() => setActiveTab("warnings")} title="Open the Warnings tab">
                    <Badge className="bg-amber-100 text-amber-800 border-amber-300" variant="outline">
                      ⚠ {warningCount!.total} {warningCount!.total === 1 ? "warning" : "warnings"}{warningCount!.unacknowledged ? ` · ${warningCount!.unacknowledged} not acknowledged` : ""}
                    </Badge>
                  </button>
                )}
                {agent.agentStatus === "resigned" ? (
                  <Badge className="bg-red-100 text-red-700 border-red-200" variant="outline">Resigned</Badge>
                ) : agent.agentStatus === "terminated" ? (
                  <Badge className="bg-orange-100 text-orange-700 border-orange-200" variant="outline">Terminated</Badge>
                ) : agent.agentStatus === "blacklisted" ? (
                  <Badge className="bg-gray-900 text-white border-gray-800" variant="outline">Blacklisted</Badge>
                ) : agent.agentStatus === "frozen" ? (
                  <Badge className="bg-sky-100 text-sky-700 border-sky-200" variant="outline">Frozen</Badge>
                ) : agent.agentStatus === "active" && agent.isActive ? (
                  <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200" variant="outline">Active</Badge>
                ) : (
                  <Badge variant="secondary">Inactive</Badge>
                )}
                {pendingSep && (
                  <Badge className="bg-amber-100 text-amber-700 border-amber-200" variant="outline">Leaving {pendingSep.lastWorkingDay ?? ""}</Badge>
                )}
                {nestingStatus === "senior" && (
                  <Badge className="bg-purple-100 text-purple-700 border-purple-200" variant="outline">Senior</Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground mt-0.5 font-mono">{agent.traineeCode}</p>
              <div className="mt-3 flex flex-wrap gap-4 text-sm text-muted-foreground">
                {agentIsPositionBased ? (
                  <span className="flex items-center gap-1.5"><Building2 className="h-3.5 w-3.5" />{agentClient?.name}{(agent as { jobTitle?: string | null }).jobTitle ? ` · ${(agent as { jobTitle?: string | null }).jobTitle}` : <span className="text-amber-600"> · position not set</span>}</span>
                ) : campaign && (
                  <span className="flex items-center gap-1.5"><Building2 className="h-3.5 w-3.5" />{campaign.name}</span>
                )}
                {agent.shiftHours && (
                  <span className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" />{agent.shiftHours}{agentIsPositionBased ? " ET" : ""}</span>
                )}
                {!agentIsPositionBased && agent.teamLeader && (
                  <span className="flex items-center gap-1.5"><Shield className="h-3.5 w-3.5" />TL: {agent.teamLeader}</span>
                )}
                {agent.phone && (
                  <span className="flex items-center gap-1.5"><Phone className="h-3.5 w-3.5" />{agent.phone}</span>
                )}
                {agent.email && (
                  <span className="flex items-center gap-1.5"><Mail className="h-3.5 w-3.5" />{agent.email}</span>
                )}
                {offDays.length > 0 && (
                  <span className="flex items-center gap-1.5"><Calendar className="h-3.5 w-3.5" />Off: {offDays.map(d => DAY_NAMES[d]).join(", ")}</span>
                )}
                {agent.joinDate && (
                  <span className="flex items-center gap-1.5">
                    <User className="h-3.5 w-3.5" />
                    Joined {new Date(agent.joinDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </span>
                )}
              </div>
            </div>

            {/* ── Action Buttons ── */}
            <div className="flex items-center gap-2 flex-shrink-0">
              {/* Edit Info */}
              <Button variant="outline" size="sm" className="gap-1.5" onClick={openEditInfo}>
                <Pencil className="h-3.5 w-3.5" /> Edit Info
              </Button>
              {/* Batch 50 (owner decision 27 Nov 2026): the owner opens this employee's hub, view only. */}
              {myRole === "owner" && !hasLeft && (
                <Button variant="outline" size="sm" className="gap-1.5" disabled={openHub.isPending} onClick={() => openHub.mutate({ traineeCode: agent.traineeCode ?? traineeCode })}>
                  <Eye className="h-3.5 w-3.5" /> {openHub.isPending ? "Opening…" : "Open their hub"}
                </Button>
              )}
              {/* Reset Password — AP-08: asks first (it signs the agent out), and never for someone who has left */}
              {canResetPassword && !hasLeft && <Button title={whoCan("agent.resetPassword")}
                variant="outline"
                size="sm"
                className="gap-1.5 text-amber-700 border-amber-300 hover:bg-amber-50"
                onClick={() => { if (confirm(`Reset the portal password of ${agent.fullName}? Their current password stops working and they are signed out.`)) resetPassword.mutate({ candidateId: agent.candidateId, traineeCode: agent.traineeCode ?? undefined, crdts: agent.crdts ?? undefined }); }}
                disabled={!canDo("agent.resetPassword") || resetPassword.isPending}
              >
                <KeyRound className="h-3.5 w-3.5" />
                {resetPassword.isPending ? "Resetting…" : "Reset Password"}
              </Button>}
              {/* More actions dropdown */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5">
                    <MoreVertical className="h-4 w-4" /> Actions
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  {isActive && (
                    <>
                      {canPromote && <DropdownMenuItem
                        className="gap-2 text-emerald-700 focus:text-emerald-700 focus:bg-emerald-50"
                        onClick={() => {
                          setPromoteEmail(agent.email ?? "");
                          setPromoteRole("team_lead");
                          setPromoteResult(null);
                          setPromoteDialog(true);
                        }}
                      >
                        <TrendingUp className="h-4 w-4" /> Promote to Hub
                      </DropdownMenuItem>}
                      {canTransfer && <DropdownMenuItem
                        className="gap-2 text-blue-700 focus:text-blue-700 focus:bg-blue-50"
                        onClick={openTransferDialog}
                      >
                        <ArrowRightLeft className="h-4 w-4" /> Transfer to Client / Position
                      </DropdownMenuItem>}
                      {(canPromote || canTransfer) && canSeparate && <DropdownMenuSeparator />}
                      {canSeparate && <DropdownMenuItem
                        className="gap-2 text-amber-700 focus:text-amber-700 focus:bg-amber-50"
                        onClick={() => { setSeparationReason(""); setSeparationCode(""); setSeparationEffectiveDate(""); setSeparationDialog("resign"); }}
                      >
                        <LogOut className="h-4 w-4" /> Mark as Resigned
                      </DropdownMenuItem>}
                      {canSeparate && <DropdownMenuItem
                        className="gap-2 text-red-700 focus:text-red-700 focus:bg-red-50"
                        onClick={() => { setSeparationReason(""); setSeparationCode(""); setSeparationDialog("terminate"); }}
                      >
                        <XCircle className="h-4 w-4" /> Terminate Agent
                      </DropdownMenuItem>}
                      {canSeparate && pendingSep && (pendingSep.type === "resignation_request" ? (
                        <DropdownMenuItem
                          className="gap-2 text-emerald-700 focus:text-emerald-700 focus:bg-emerald-50"
                          onClick={() => { setWithdrawReason(""); setWithdrawDialog(true); }}
                        >
                          <LogOut className="h-4 w-4" /> Withdraw resignation
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem title={whoCan("separation.cancelScheduled")} disabled={!canDo("separation.cancelScheduled")}
                          className="gap-2 text-amber-700 focus:text-amber-700 focus:bg-amber-50"
                          onClick={() => { if (confirm(`Cancel the scheduled separation of ${agent.fullName}? They stay employed.`)) cancelScheduledMut.mutate({ agentCode: traineeCode }); }}
                        >
                          <LogOut className="h-4 w-4" /> Cancel scheduled separation
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator />
                    </>
                  )}
                  {canForceDelete && (
                  <DropdownMenuItem
                    className="gap-2 text-destructive focus:text-destructive focus:bg-destructive/10"
                    onClick={() => setDeleteDialog(true)}
                  >
                    <Trash2 className="h-4 w-4" /> Force Delete (Permanent)
                  </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Personal Information (HR profile) */}
      <Card className="border-0 shadow-sm">
        <CardContent className="p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-foreground">Personal Information</h2>
            {agent.profileLocked
              ? <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">🔒 Submitted by agent</span>
              : <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700">Awaiting agent</span>}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 text-sm">
            {([
              ["National ID", agent.nationalId],
              ["ID Expiry", agent.nationalIdExpiry],
              ["Date of Birth", agent.dateOfBirth],
              ["Age", agent.dateOfBirth ? Math.floor((Date.now() - new Date(agent.dateOfBirth).getTime()) / 31557600000) + " yrs" : ""],
              ["Gender", agent.gender ? agent.gender.charAt(0).toUpperCase() + agent.gender.slice(1) : ""],
              ["Nationality", agent.nationality],
              ["Marital Status", agent.maritalStatus ? agent.maritalStatus.charAt(0).toUpperCase() + agent.maritalStatus.slice(1) : ""],
              ["Military Status", agent.militaryStatus ? agent.militaryStatus.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : ""],
              // Job Title removed
              ["City", agent.city],
              // AP-11: collected from every agent, but only ever shown after they had left.
              ["Address", (agent as { address?: string | null }).address],
              ["Emergency Contact", [(agent as { emergencyContactName?: string | null }).emergencyContactName, (agent as { emergencyContactRelation?: string | null }).emergencyContactRelation ? `(${(agent as { emergencyContactRelation?: string | null }).emergencyContactRelation})` : ""].filter(Boolean).join(" ")],
              ["Emergency Phone", (agent as { emergencyContactPhone?: string | null }).emergencyContactPhone],
            ] as [string, string | null | undefined][]).map(([label, value]) => (
              <div key={label}>
                <p className="text-[11px] uppercase tracking-wider text-muted-foreground mb-0.5">{label}</p>
                <p className="font-medium text-foreground">{value || "—"}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Quick status cards — Documents + Payment */}
      <div className="grid grid-cols-2 gap-4">
        {/* Document completion */}
        <Card className="border-0 shadow-sm cursor-pointer hover:shadow-md transition-shadow" onClick={() => setActiveTab("documents")}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Documents</p>
              <FileText className="h-4 w-4 text-muted-foreground" />
            </div>
            {(() => {
              const REQUIRED = ["national_id","criminal_record","military_status","insurance_status","contract"];
              const submitted = new Set((documents as Array<{docType: string}>).map(d => d.docType));
              const missing = REQUIRED.filter(r => !submitted.has(r));
              const pct = Math.round((REQUIRED.filter(r => submitted.has(r)).length / REQUIRED.length) * 100);
              const pending = (documents as Array<{status: string}>).filter(d => d.status === "pending").length;
              return (
                <>
                  <div className="flex items-center gap-2 mb-2">
                    <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
                      <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: pct === 100 ? "#16a34a" : pct >= 60 ? "#f59e0b" : "#ef4444" }} />
                    </div>
                    <span className="text-sm font-bold">{pct}%</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {missing.length === 0 ? "All required docs submitted ✓" : `${missing.length} required doc${missing.length !== 1 ? "s" : ""} missing`}
                    {pending > 0 && ` · ${pending} pending review`}
                  </p>
                </>
              );
            })()}
          </CardContent>
        </Card>

        {/* Payment method */}
        <Card className="border-0 shadow-sm cursor-pointer hover:shadow-md transition-shadow" onClick={() => setActiveTab("payment")}>
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Payment Preferences</p>
              <CreditCard className="h-4 w-4 text-muted-foreground" />
            </div>
            {(paymentMethods as unknown[]).length === 0 ? (
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-red-500" />
                <p className="text-sm text-red-600 font-medium">No payment method added</p>
              </div>
            ) : (
              (paymentMethods as Array<Record<string,unknown>>).slice(0, 2).map((pm, i) => (
                <div key={i} className="flex items-center gap-2 mb-1">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  <p className="text-sm font-medium">
                    {pm.type === "wallet" ? `${WALLET_PROVIDER_LABELS[String(pm.walletProvider ?? "")] ?? "Wallet"} · ${pm.walletPhone ?? ""}` : `Bank · ${pm.bankName ?? ""}`}
                    {pm.isPreferred ? <span className="ml-1.5 text-[10px] text-muted-foreground">(preferred)</span> : null}
                  </p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Tab Navigation */}
      <div className="flex gap-1 border-b overflow-x-auto">
        {([
          { id: "recruitment", label: "Recruitment", icon: Briefcase, count: 0 },
          { id: "payroll",     label: "Payroll", icon: Wallet, count: payroll.length },
          { id: "commission",  label: "Commission", icon: TrendingUp, count: 0 },
          { id: "documents", label: "Documents", icon: FileText, count: documents.length },
          { id: "payment",   label: "Payment Preferences", icon: CreditCard, count: paymentMethods.length },
          { id: "comments",  label: "Comments / Issues", icon: MessageSquare, count: comments.length },
          { id: "coaching",  label: "Coaching", icon: GraduationCap, count: 0 },
          { id: "warnings",  label: "Warnings", icon: AlertTriangle, count: warningCount?.total ?? 0 },
          { id: "history",   label: "History",  icon: History, count: 0 },
        ] as const).map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px whitespace-nowrap flex-shrink-0 ${
              activeTab === tab.id
                ? "border-[#8B1A1A] text-[#8B1A1A]"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <tab.icon className="h-4 w-4" />
            {tab.label}
            {tab.count > 0 && (
              <span className={`text-xs rounded-full px-1.5 py-0.5 ${
                activeTab === tab.id ? "bg-[#8B1A1A]/10 text-[#8B1A1A]" : "bg-muted text-muted-foreground"
              }`}>{tab.count}</span>
            )}
          </button>
        ))}
      </div>

      {/* ── Documents Tab ─────────────────────────────────────────────────── */}
      {activeTab === "documents" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs text-muted-foreground">{documents.length} document{documents.length !== 1 ? "s" : ""}</p>
            <Button size="sm" variant="outline" className="gap-1.5 text-xs h-8"
              onClick={() => navigate("/all-documents")}>
              <FileText className="h-3 w-3" /> Upload in Documents
            </Button>
          </div>
          {documents.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <FileText className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="text-sm">No documents uploaded yet.</p>
              <p className="text-xs mt-1">Upload them for this agent from the Documents page, or the agent uploads them in the portal.</p>
            </div>
          ) : (
            documents.map(doc => (
              <Card key={doc.id} className="border-0 shadow-sm">
                <CardContent className="p-4 flex items-center gap-4">
                  <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
                    <FileText className="h-5 w-5 text-muted-foreground" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium flex items-center gap-2 flex-wrap">{DOC_TYPE_LABELS[doc.docType] ?? doc.docType}
                      {(doc as { status?: string | null }).status && (
                        <span className={`text-[10px] font-medium rounded-full px-2 py-0.5 capitalize ${(doc as { status?: string }).status === "approved" ? "bg-emerald-100 text-emerald-700" : (doc as { status?: string }).status === "rejected" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}`}>{(doc as { status?: string }).status === "pending" ? "Pending review" : (doc as { status?: string }).status}</span>
                      )}
                    </p>
                    {doc.adminComment && <p className="text-xs text-muted-foreground mt-0.5">{doc.adminComment}</p>}
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {new Date(doc.uploadedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" asChild>
                    <a href={doc.fileUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="h-3.5 w-3.5" /> View
                    </a>
                  </Button>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      )}

      {/* ── Payment Tab ───────────────────────────────────────────────────── */}
      {activeTab === "payment" && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button size="sm" className="gap-1.5 text-white" style={{ background: BRAND }} onClick={openAddPayment}>
              <Plus className="h-4 w-4" /> Add Payment Method
            </Button>
          </div>
          {paymentMethods.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <CreditCard className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="text-sm">No payment methods added yet.</p>
            </div>
          ) : (
            paymentMethods.map(pm => (
              <Card key={pm.id} className={`border shadow-sm ${pm.isPreferred ? "border-[#8B1A1A]/30 bg-[#8B1A1A]/5" : ""}`}>
                <CardContent className="p-4 flex items-center gap-4">
                  <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center flex-shrink-0">
                    <CreditCard className="h-5 w-5 text-muted-foreground" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium">{PAYMENT_TYPE_LABELS[pm.type]}</p>
                      {pm.isPreferred && <Badge className="text-xs bg-[#8B1A1A]/10 text-[#8B1A1A] border-[#8B1A1A]/20" variant="outline"><Star className="h-2.5 w-2.5 mr-1" />Preferred</Badge>}
                    </div>
                    {pm.type === "wallet" && (
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {pm.walletProvider ? WALLET_PROVIDER_LABELS[pm.walletProvider] : ""} {pm.walletPhone && `· ${pm.walletPhone}`} {pm.walletName && `· ${pm.walletName}`}
                      </p>
                    )}
                    {pm.type === "bank" && (
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {pm.bankName} {pm.bankAccountOrPhone && `· ${pm.bankAccountOrPhone}`} {pm.bankFullName && `· ${pm.bankFullName}`}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {!pm.isPreferred && (
                      <Button title={whoCan("paymentMethods.adminSetPreferred")} disabled={!canDo("paymentMethods.adminSetPreferred")} variant="ghost" size="sm" className="h-8 text-xs gap-1" onClick={() => setPreferred.mutate({ id: pm.id, traineeCode })}>
                        <Star className="h-3.5 w-3.5" /> Set Preferred
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEditPayment(pm)}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button title={whoCan("paymentMethods.adminDelete")} disabled={!canDo("paymentMethods.adminDelete")} variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive" onClick={() => { if (confirm("Delete this payment method? Payroll will have one less place to pay this person.")) deletePayment.mutate({ id: pm.id }); }}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      )}

      {/* ── Comments Tab ──────────────────────────────────────────────────── */}
      {activeTab === "comments" && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button size="sm" className="gap-1.5 text-white" style={{ background: BRAND }} onClick={() => setCommentDialog(true)}>
              <Plus className="h-4 w-4" /> Add Comment
            </Button>
          </div>
          {comments.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <MessageSquare className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="text-sm">No comments or issues recorded yet.</p>
            </div>
          ) : (
            comments.map(c => {
              const cfg = TAG_CONFIG[c.tag as keyof typeof TAG_CONFIG] ?? TAG_CONFIG.note;
              const CfgIcon = cfg.icon;
              return (
                <Card key={c.id} className="border-0 shadow-sm">
                  <CardContent className="p-4">
                    <div className="flex items-start gap-3">
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${cfg.color}`}>
                        <CfgIcon className="h-4 w-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <Badge className={`text-xs ${cfg.color}`} variant="outline">{cfg.label}</Badge>
                          <span className="text-xs text-muted-foreground">
                            {new Date(c.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                          </span>
                        </div>
                        <p className="text-sm">{c.content}</p>
                      </div>
                      <Button title={whoCan("agentComments.delete")} disabled={!canDo("agentComments.delete")} variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive flex-shrink-0"
                        onClick={() => { if (confirm("Delete this comment? It is removed from the agent's record.")) deleteComment.mutate({ id: c.id }); }}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })
          )}
        </div>
      )}

      {/* ── Coaching Tab ──────────────────────────────────────────────────── */}
      {activeTab === "coaching" && (
        <CoachingTab crdts={agent.crdts ?? ""} traineeCode={agent.traineeCode ?? ""} navigate={navigate} />
      )}

      {/* ── Warnings Tab ─────────────────────────────────────────────────── */}
      {activeTab === "warnings" && (
        <WarningsTab traineeCode={agent.traineeCode ?? ""} agentName={agent.alias || agent.fullName || agent.traineeCode || ""} canDelete={canDeleteWarning} />
      )}

      {/* ── History Tab ───────────────────────────────────────────────────────────────────── */}
      {activeTab === "history" && (
        <AgentHistoryTab crdts={agent.crdts ?? ""} traineeCode={agent.traineeCode ?? ""} />
      )}

      {/* ── Recruitment Tab ── */}
      {activeTab === "recruitment" && (
        <Card className="border-0 shadow-sm">
          <CardContent className="p-6">
            {candidate ? (
              <div className="space-y-5">
                <h3 className="text-sm font-semibold text-foreground">Recruitment record</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2.5 text-sm">
                  {([
                    ["Position applied", candidate.positionApplied],
                    ["Source", candidate.source],
                    ["Status", candidate.status],
                    ["Wave", candidate.wave],
                    ["Location", candidate.location],
                    ["Age", candidate.age != null ? String(candidate.age) : ""],
                    ["Applied", candidate.appliedAt ? new Date(Number(candidate.appliedAt)).toLocaleDateString() : ""],
                    ["Accepted", candidate.acceptedAt ? new Date(Number(candidate.acceptedAt)).toLocaleDateString() : ""],
                  ] as [string, string | null | undefined][]).map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-4 border-b border-border/50 pb-1.5">
                      <span className="text-muted-foreground">{k}</span>
                      <span className="font-medium text-foreground text-right">{v || "—"}</span>
                    </div>
                  ))}
                </div>
                {candidate.screeningNotes && (
                  <div>
                    <p className="text-xs uppercase tracking-wider text-muted-foreground mb-1">Screening notes</p>
                    <p className="text-sm text-foreground whitespace-pre-wrap">{candidate.screeningNotes}</p>
                  </div>
                )}
                {candidate.cvUrl && (
                  <a href={candidate.cvUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm" style={{ color: BRAND }}>
                    <ExternalLink className="h-4 w-4" /> View CV{candidate.cvFileName ? ` (${candidate.cvFileName})` : ""}
                  </a>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No recruitment record linked to this employee.</p>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── Payroll Tab ── */}
      {activeTab === "payroll" && (
        <Card className="border-0 shadow-sm">
          <CardContent className="p-6">
            {payroll.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                      <th className="py-2 pr-4">Month</th>
                      <th className="py-2 pr-4 text-right">Base</th>
                      <th className="py-2 pr-4 text-right">Commission</th>
                      <th className="py-2 pr-4 text-right">Deductions</th>
                      <th className="py-2 pr-4 text-right">Net Pay</th>
                      <th className="py-2 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(payroll as Array<Record<string, unknown>>).map((p, i) => (
                      <tr key={i} className="border-b border-border/50">
                        <td className="py-2 pr-4 font-medium text-foreground">{String(p.month ?? "")}</td>
                        <td className="py-2 pr-4 text-right">{moneyEGP(p.baseSalary)}</td>
                        <td className="py-2 pr-4 text-right text-green-700">{moneyEGP(p.commissionEgp ?? p.commission)}</td>
                        <td className="py-2 pr-4 text-right text-red-600">{moneyEGP(p.totalDeductions)}</td>
                        <td className="py-2 pr-4 text-right font-semibold text-foreground">{moneyEGP(p.netPay)}</td>
                        <td className="py-2 text-right">
                          <span className="text-xs rounded-full px-2 py-0.5 bg-muted text-muted-foreground">{String(p.paymentStatus ?? p.status ?? "—")}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : profile?.payIncomplete ? null : (
              <p className="text-sm text-muted-foreground">{(profile as { payWithheld?: string } | undefined)?.payWithheld === "management" ? "Salary and payment details of management employees are shown to HR and the owner only." : "No payroll records yet."}</p>
            )}
            {/* Batch 74 (engineering audit M2): a lookup that failed is never shown as "no records". */}
            {profile?.payIncomplete && (
              <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 flex items-center justify-between gap-3">
                <span>The payroll history could not be loaded completely. What is shown here is NOT the full record — do not rely on it.</span>
                <Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button>
              </div>
            )}
            {/* ── Manual Adjustments ── */}
            {adjustments.length > 0 && (
              <div className="mt-6">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Manual Adjustments</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                        <th className="py-2 pr-4">Month</th>
                        <th className="py-2 pr-4">Type</th>
                        <th className="py-2 pr-4 text-right">Amount</th>
                        <th className="py-2 pr-4">Note</th>
                        <th className="py-2 text-right">Added By</th>
                      </tr>
                    </thead>
                    <tbody>
                      {adjustments.sort((a, b) => b.month.localeCompare(a.month)).map(adj => (
                        <tr key={adj.id} className="border-b border-border/50">
                          <td className="py-2 pr-4 font-medium text-foreground">{adj.month}</td>
                          <td className="py-2 pr-4">
                            <span className={`text-xs rounded-full px-2 py-0.5 ${adj.type === "bonus" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                              {adj.type === "bonus" ? "Bonus" : "Deduction"}
                            </span>
                          </td>
                          <td className={`py-2 pr-4 text-right font-semibold ${adj.type === "bonus" ? "text-green-700" : "text-red-600"}`}>
                            {adj.type === "bonus" ? "+" : "–"}{moneyEGP(adj.amount)}
                          </td>
                          <td className="py-2 pr-4 text-muted-foreground">{adj.label ?? "—"}</td>
                          <td className="py-2 text-right text-xs text-muted-foreground">{adj.createdBy ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── Commission Tab ── */}
      {activeTab === "commission" && (
        <Card className="border-0 shadow-sm">
          <CardContent className="p-6">
            {(payroll as Array<Record<string, unknown>>).filter(p => Number(p.commissionEgp ?? p.commission ?? 0) > 0).length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                      <th className="py-2 pr-4">Month</th>
                      <th className="py-2 text-right">Commission (EGP)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(payroll as Array<Record<string, unknown>>).filter(p => Number(p.commissionEgp ?? p.commission ?? 0) > 0).map((p, i) => (
                      <tr key={i} className="border-b border-border/50">
                        <td className="py-2 pr-4 font-medium text-foreground">{String(p.month ?? "")}</td>
                        <td className="py-2 text-right font-semibold" style={{ color: BRAND }}>{moneyEGP(p.commissionEgp ?? p.commission)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No commission earned yet.</p>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── Edit Info Dialog ─────────────────────────────────────────────── */}
      <Dialog open={editDialog} onOpenChange={setEditDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pencil className="h-5 w-5" style={{ color: BRAND }} /> Edit Agent Info
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {agentIsPositionBased && (
              <div>
                <Label className="text-xs font-medium text-muted-foreground mb-1.5 block">Position / Role</Label>
                <Select value={editForm.jobTitle || "none"} onValueChange={v => setEditForm(f => ({ ...f, jobTitle: v === "none" ? "" : v }))}>
                  <SelectTrigger><SelectValue placeholder="Select position…" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">— no position —</SelectItem>
                    {(agentClientPositions as Array<{ id: number; name: string }>).map(p => <SelectItem key={p.id} value={p.name}>{p.name}</SelectItem>)}
                    {editForm.jobTitle && !(agentClientPositions as Array<{ name: string }>).some(p => p.name === editForm.jobTitle) && <SelectItem value={editForm.jobTitle}>{editForm.jobTitle} (not in list)</SelectItem>}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground mt-1">Managed in Operations → {agentClient?.name} → Manage positions.</p>
              </div>
            )}
            <div className={agentIsPositionBased ? "hidden" : ""}>
              <Label className="text-xs font-medium text-muted-foreground mb-1.5 block">Team Leader</Label>
              <Select value={editForm.teamLeader || "none"} onValueChange={v => setEditForm(f => ({ ...f, teamLeader: v === "none" ? "" : v }))}>
                <SelectTrigger><SelectValue placeholder="Select TL..." /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No TL assigned</SelectItem>
                  {(teamLeaders as Array<{id: number; name: string}>).map(tl => (
                    <SelectItem key={tl.id} value={tl.name}>{tl.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="text-xs font-medium text-muted-foreground mb-1.5 block">Shift Hours</Label>
              <Input placeholder="e.g. 9:00 AM - 5:00 PM" value={editForm.shiftHours} onChange={e => setEditForm(f => ({ ...f, shiftHours: e.target.value }))} />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setEditDialog(false)}>Cancel</Button>
            <Button title={whoCan("workforce.update")}
              disabled={!canDo("workforce.update") || updateAgent.isPending}
              className="text-white"
              style={{ background: BRAND }}
              onClick={() => updateAgent.mutate({
                traineeCode,
                // AP-12: "No TL assigned" and an emptied shift box now clear the value (they used to be ignored).
                teamLeader: agentIsPositionBased ? undefined : editForm.teamLeader,
                // Batch 49: sent only when changed — a team lead may not change it, and an untouched form must still save.
                nestingStatus: editForm.nestingStatus !== (((profile?.agent as { nestingStatus?: string | null } | undefined)?.nestingStatus) ?? "active") ? editForm.nestingStatus : undefined,
                shiftHours: editForm.shiftHours.trim(),
                jobTitle: agentIsPositionBased ? editForm.jobTitle : undefined,
              })}
            >
              Save Changes
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Promote to Hub Dialog ────────────────────────────────────────────── */}
      <Dialog open={promoteDialog} onOpenChange={(open) => { if (!open) { setPromoteDialog(false); setPromoteResult(null); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-700">
              <TrendingUp className="h-5 w-5" /> Promote to Hub Role
            </DialogTitle>
          </DialogHeader>
          {promoteResult ? (
            /* ── Success state ── */
            <div className="space-y-4">
              <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 space-y-2">
                <p className="text-sm font-semibold text-emerald-800">
                  ✅ {agent.fullName} has been promoted
                </p>
                <p className="text-xs text-emerald-700">
                  The agent has been removed from the Operations roster and their portal access has been fully revoked.
                </p>
                {promoteResult.hubUserFound ? (
                  <p className="text-xs text-emerald-700">
                    Their existing Hub account (<strong>{promoteResult.hubUserEmail}</strong>) has been assigned the new role — they can log in immediately.
                  </p>
                ) : (
                  <p className="text-xs text-emerald-700">
                    No existing Hub account was found. When they sign in to the Hub with <strong>{promoteEmail || "their email"}</strong>, their role will be assigned automatically.
                  </p>
                )}
              </div>
              <div className="flex justify-end">
                <Button onClick={() => { setPromoteDialog(false); setPromoteResult(null); navigate(backTo); }}>
                  Back
                </Button>
              </div>
            </div>
          ) : (
            /* ── Form state ── */
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                This will permanently remove <strong>{agent.fullName}</strong> from the agent roster and revoke all portal access. They will gain access to the Hub under the selected role.
              </p>
              <div>
                <Label className="text-xs font-medium text-muted-foreground mb-1.5 block">Hub Role</Label>
                <Select value={promoteRole} onValueChange={(v) => setPromoteRole(v as typeof promoteRole)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="team_lead">Team Lead</SelectItem>
                    <SelectItem value="manager">Manager</SelectItem>
                    <SelectItem value="hr">HR</SelectItem>
                    <SelectItem value="ops_manager">Ops Manager</SelectItem>
                    <SelectItem value="finance">Finance</SelectItem>
                    <SelectItem value="it">IT (My Profile and Management AUX only)</SelectItem>
                    <SelectItem value="admin">System admin (full access)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                  Hub Email <span className="text-muted-foreground font-normal">(optional — the email they'll use to sign in to the Hub)</span>
                </Label>
                <Input
                  type="email"
                  placeholder={agent.email ?? "name@example.com"}
                  value={promoteEmail}
                  onChange={e => setPromoteEmail(e.target.value)}
                />
                <p className="text-[11px] text-muted-foreground mt-1">
                  If they already have a Hub account, their role will be updated immediately. Otherwise it will be assigned on their first login.
                </p>
              </div>
              <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-200">
                <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-amber-700">
                  This action cannot be undone. The agent will be removed from the roster and their portal credentials will be deleted.
                </p>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" onClick={() => setPromoteDialog(false)}>Cancel</Button>
                <Button title={whoCan("workforce.promoteToHub")}
                  disabled={!canDo("workforce.promoteToHub") || promoteToHub.isPending}
                  className="bg-emerald-700 hover:bg-emerald-800 text-white"
                  onClick={() => promoteToHub.mutate({
                    traineeCode,
                    hubRole: promoteRole,
                    email: promoteEmail.trim() || undefined,
                  })}
                >
                  {promoteToHub.isPending ? "Promoting…" : "Promote to Hub"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Separation Dialog (Resign / Terminate) ────────────────────────── */}
      <Dialog open={!!separationDialog} onOpenChange={(open) => { if (!open) setSeparationDialog(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className={`flex items-center gap-2 ${separationDialog === "terminate" ? "text-red-700" : "text-amber-700"}`}>
              {separationDialog === "terminate" ? <XCircle className="h-5 w-5" /> : <LogOut className="h-5 w-5" />}
              {separationDialog === "terminate" ? "Terminate Agent" : "Mark as Resigned"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className={`p-3 rounded-lg border text-sm ${separationDialog === "terminate" ? "bg-red-50 border-red-200 text-red-800" : "bg-amber-50 border-amber-200 text-amber-800"}`}>
              {separationDialog === "terminate"
                ? `This will terminate ${agent.fullName} (${traineeCode}). Their ID will be permanently retired and cannot be reassigned.`
                : `This will mark ${agent.fullName} (${traineeCode}) as resigned. Their ID will be permanently retired and cannot be reassigned.`
              }
            </div>
            <DecisionReasonSelect kind={separationDialog === "terminate" ? "terminated" : "resigned"} id="profile-exit-reason" value={separationCode} onChange={setSeparationCode} />
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                Notes <span className="text-destructive">*</span>
              </label>
              <Textarea
                placeholder="What happened, in a sentence or two…"
                rows={3}
                value={separationReason}
                onChange={e => setSeparationReason(e.target.value)}
              />
            </div>
            {separationDialog === "resign" && (
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                  Effective date <span className="text-muted-foreground">(optional — blank = immediate)</span>
                </label>
                <input type="date" value={separationEffectiveDate}
                  onChange={e => setSeparationEffectiveDate(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm" />
                <p className="text-[11px] text-muted-foreground mt-1">If set, the agent stays active, can log in, and counts in headcount until this date — then is deactivated automatically and their CRDTS is freed.</p>
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setSeparationDialog(null)}>Cancel</Button>
            <Button title={whoCan("separation.resignOnSpot")}
              disabled={!canDo("separation.scheduleResignation") || !canDo("separation.resignOnSpot") || !!decisionProblem(separationDialog === "terminate" ? "terminated" : "resigned", separationCode, separationReason) || resignOnSpot.isPending || terminateAgent.isPending || scheduleResignationMut.isPending}
              className={separationDialog === "terminate" ? "bg-red-600 hover:bg-red-700 text-white" : "bg-amber-600 hover:bg-amber-700 text-white"}
              onClick={() => {
                if (decisionProblem(separationDialog === "terminate" ? "terminated" : "resigned", separationCode, separationReason)) return;
                if (separationDialog === "resign") {
                  if (separationEffectiveDate) {
                    scheduleResignationMut.mutate({ agentCode: traineeCode, effectiveDate: separationEffectiveDate, reason: separationReason.trim(), reasonCode: separationCode });
                  } else {
                    resignOnSpot.mutate({ agentCode: traineeCode, reason: separationReason.trim(), reasonCode: separationCode });
                  }
                } else {
                  terminateAgent.mutate({ agentCode: traineeCode, reason: separationReason.trim(), reasonCode: separationCode });
                }
              }}
            >
              {separationDialog === "terminate" ? "Confirm Termination" : "Confirm Resignation"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Force Delete Confirmation Dialog ──────────────────────────────── */}
      {/* Batch 32: withdraw a scheduled resignation */}
      <Dialog open={withdrawDialog} onOpenChange={(open) => { if (!open) setWithdrawDialog(false); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-700">
              <LogOut className="h-5 w-5" /> Withdraw resignation
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="p-3 rounded-lg border text-sm bg-emerald-50 border-emerald-200 text-emerald-800">
              {profile?.agent?.fullName ?? "This agent"} is scheduled to leave{pendingSep?.lastWorkingDay ? ` on ${pendingSep.lastWorkingDay}` : ""}. Withdrawing cancels that date and the agent stays employed. This is recorded in the audit log.
            </div>
            <div>
              <Label className="text-xs">Reason (optional)</Label>
              <Textarea value={withdrawReason} onChange={(e) => setWithdrawReason(e.target.value)} placeholder="e.g. Agent asked to stay" rows={3} maxLength={1000} />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setWithdrawDialog(false)}>Keep resignation</Button>
              <Button title={whoCan("separation.withdrawResignation")}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                disabled={!canDo("separation.withdrawResignation") || !pendingSep || withdrawResignationMut.isPending}
                onClick={() => { if (pendingSep) withdrawResignationMut.mutate({ traineeCode, separationId: pendingSep.id, reason: withdrawReason.trim() || undefined }); }}
              >
                {withdrawResignationMut.isPending ? "Withdrawing…" : "Withdraw resignation"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteDialog} onOpenChange={setDeleteDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Trash2 className="h-5 w-5" /> Permanently Delete Agent
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="p-3 rounded-lg border bg-red-50 border-red-200 text-sm text-red-800">
              <strong>This cannot be undone.</strong> The agent <strong>{agent.fullName}</strong> ({traineeCode}) and their candidate record will be permanently deleted from the system, including all documents, comments, payment methods, and credentials.
            </div>
            <p className="text-sm text-muted-foreground">Use this only for test data or duplicate entries. For real separations, use Resign or Terminate instead.</p>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setDeleteDialog(false)}>Cancel</Button>
            <Button title={whoCan("workforce.forceDelete")}
              variant="destructive"
              disabled={!canDo("workforce.forceDelete") || forceDelete.isPending}
              onClick={() => forceDelete.mutate({ traineeCode })}
            >
              {forceDelete.isPending ? "Deleting…" : "Delete Permanently"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Reset Password Result Dialog ──────────────────────────────────── */}
      <Dialog open={resetPwDialog} onOpenChange={(open) => { if (!open) { setResetPwDialog(false); setNewPwResult(null); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <KeyRound className="h-5 w-5" /> Password Reset
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">New temporary password for <strong>{agent.fullName}</strong>. Share this once — it will not be shown again.</p>
            {newPwResult && (
              <div className="flex items-center gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                <code className="flex-1 text-sm font-mono font-bold text-amber-900">{newPwResult}</code>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { navigator.clipboard.writeText(newPwResult); toast.success("Copied"); }}>
                  Copy
                </Button>
              </div>
            )}
            <p className="text-xs text-amber-700">The agent will be required to change this password on next login.</p>
          </div>
          <div className="flex justify-end pt-2">
            <Button onClick={() => { setResetPwDialog(false); setNewPwResult(null); }}>Done</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Transfer Dialog ────────────────────────────────────────────────── */}
      <Dialog open={transferDialog} onOpenChange={(open) => { if (!open) { setTransferDialog(false); setTransferClientId(null); setTransferCampaignId(null); setTransferJobTitle(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-blue-700">
              <ArrowRightLeft className="h-5 w-5" /> Transfer Agent
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Move <strong>{agent.fullName}</strong> to a different client or position.
            </p>

            {/* Step 1: Pick target client */}
            <div className="space-y-1.5">
              <Label className="text-sm font-medium">Target Client</Label>
              <Select
                value={transferClientId?.toString() ?? ""}
                onValueChange={(val) => {
                  setTransferClientId(Number(val));
                  setTransferCampaignId(null);
                  setTransferJobTitle("");
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select a client…" />
                </SelectTrigger>
                <SelectContent>
                  {(allClients as Array<{ id: number; name: string }>).map(c => (
                    <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Step 2a: Quantum → pick Position (jobTitle) */}
            {transferClientId && isTransferTargetQuantum && (
              <div className="space-y-1.5">
                <Label className="text-sm font-medium">Position</Label>
                <Select value={transferJobTitle} onValueChange={(val) => setTransferJobTitle(val)}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a position…" />
                  </SelectTrigger>
                  <SelectContent>
                    {(transferPositions as Array<{ id: number; name: string }>).map(p => (
                      <SelectItem key={p.id} value={p.name}>{p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {(transferPositions as unknown[]).length === 0
                    ? `No positions defined for ${transferTargetClient?.name} yet — add them in Operations → Manage positions first.`
                    : `Positions come from ${transferTargetClient?.name}'s managed list.`}
                </p>
                {/* Auto-select the first Quantum campaign — handled by useEffect below */}
              </div>
            )}

            {/* Step 2b: Non-Quantum → pick Campaign */}
            {transferClientId && !isTransferTargetQuantum && (
              <div className="space-y-1.5">
                <Label className="text-sm font-medium">Campaign</Label>
                {campaignsForClient.length === 0 ? (
                  <p className="text-xs text-amber-600 p-2 bg-amber-50 rounded-md border border-amber-200">
                    No campaigns found for this client. Create a campaign first.
                  </p>
                ) : (
                  <Select
                    value={transferCampaignId?.toString() ?? ""}
                    onValueChange={(val) => setTransferCampaignId(Number(val))}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select a campaign…" />
                    </SelectTrigger>
                    <SelectContent>
                      {campaignsForClient.map(c => (
                        <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => { setTransferDialog(false); setTransferClientId(null); setTransferCampaignId(null); setTransferJobTitle(""); }}>
              Cancel
            </Button>
            <Button title={whoCan("exit.transferCampaign")}
              className="bg-blue-600 hover:bg-blue-700 text-white"
              disabled={!canDo("exit.transferCampaign") || 
                !transferClientId ||
                !transferCampaignId ||
                (isTransferTargetQuantum && !transferJobTitle.trim()) ||
                transferCampaign.isPending
              }
              onClick={() => {
                if (!transferCampaignId) return;
                transferCampaign.mutate({
                  traineeCode,
                  campaignId: transferCampaignId,
                  jobTitle: isTransferTargetQuantum ? transferJobTitle.trim() : undefined,
                });
              }}
            >
              {transferCampaign.isPending ? "Transferring…" : "Transfer Agent"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Add Comment Dialog ─────────────────────────────────────────────── */}
      <Dialog open={commentDialog} onOpenChange={setCommentDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageSquare className="h-5 w-5" style={{ color: BRAND }} /> Add Comment / Issue
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Tag</label>
              <div className="flex gap-2">
                {(["note", "warning", "resolved"] as const).map(tag => {
                  const cfg = TAG_CONFIG[tag];
                  const TagIcon = cfg.icon;
                  return (
                    <button
                      key={tag}
                      onClick={() => setCommentForm(f => ({ ...f, tag }))}
                      className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs font-medium transition-all ${
                        commentForm.tag === tag ? cfg.color + " ring-2 ring-offset-1" : "border-border text-muted-foreground hover:border-foreground/30"
                      }`}
                    >
                      <TagIcon className="h-3.5 w-3.5" /> {cfg.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Comment</label>
              <Textarea
                placeholder="Describe the issue or note..."
                rows={4}
                value={commentForm.content}
                onChange={e => setCommentForm(f => ({ ...f, content: e.target.value }))}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCommentDialog(false)}>Cancel</Button>
            <Button title={whoCan("agentComments.add")}
              disabled={!canDo("agentComments.add") || !commentForm.content.trim() || addComment.isPending}
              className="text-white"
              style={{ background: BRAND }}
              onClick={() => addComment.mutate({ traineeCode, content: commentForm.content.trim(), tag: commentForm.tag })}
            >
              Add Comment
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Add/Edit Payment Dialog ────────────────────────────────────────── */}
      <Dialog open={payDialog} onOpenChange={setPayDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5" style={{ color: BRAND }} />
              {payForm.id ? "Edit" : "Add"} Payment Method
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">Type</label>
              <div className="flex gap-2">
                {(["wallet", "bank"] as const).map(t => (
                  <button key={t} onClick={() => setPayForm(f => ({ ...f, type: t }))}
                    className={`flex-1 py-2 rounded-lg border text-sm font-medium transition-all ${payForm.type === t ? "border-[#8B1A1A] bg-[#8B1A1A]/5 text-[#8B1A1A]" : "border-border text-muted-foreground"}`}>
                    {PAYMENT_TYPE_LABELS[t]}
                  </button>
                ))}
              </div>
            </div>
            {payForm.type === "wallet" && (
              <>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Provider</label>
                  <select className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                    value={payForm.walletProvider ?? ""} onChange={e => setPayForm(f => ({ ...f, walletProvider: e.target.value as "vodafone_cash" | "orange_cash" || undefined }))}>
                    <option value="">Select provider...</option>
                    <option value="vodafone_cash">Vodafone Cash</option>
                    <option value="orange_cash">Orange Cash</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Phone Number</label>
                  <Input placeholder="01XXXXXXXXX" value={payForm.walletPhone ?? ""} onChange={e => setPayForm(f => ({ ...f, walletPhone: e.target.value }))} />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Account Name</label>
                  <Input placeholder="Full name on account" value={payForm.walletName ?? ""} onChange={e => setPayForm(f => ({ ...f, walletName: e.target.value }))} />
                </div>
              </>
            )}
            {payForm.type === "bank" && (
              <>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Bank Name</label>
                  <Input placeholder="e.g. CIB, NBE, Banque Misr" value={payForm.bankName ?? ""} onChange={e => setPayForm(f => ({ ...f, bankName: e.target.value }))} />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Account Number or Phone</label>
                  <Input placeholder="Account number or registered phone" value={payForm.bankAccountOrPhone ?? ""} onChange={e => setPayForm(f => ({ ...f, bankAccountOrPhone: e.target.value }))} />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">Account Holder Name</label>
                  <Input placeholder="Full name as on bank account" value={payForm.bankFullName ?? ""} onChange={e => setPayForm(f => ({ ...f, bankFullName: e.target.value }))} />
                </div>
              </>
            )}
            <div className="flex items-center gap-2">
              <input type="checkbox" id="isPreferred" checked={!!payForm.isPreferred}
                onChange={e => setPayForm(f => ({ ...f, isPreferred: e.target.checked }))} className="rounded" />
              <label htmlFor="isPreferred" className="text-sm">Set as preferred payment method</label>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setPayDialog(false)}>Cancel</Button>
            <Button title={whoCan("paymentMethods.adminUpsert")}
              disabled={!canDo("paymentMethods.adminUpsert") || upsertPayment.isPending}
              className="text-white"
              style={{ background: BRAND }}
              onClick={() => upsertPayment.mutate({ ...payForm, traineeCode })}
            >
              Save
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── CoachingTab ─────────────────────────────────────────────────────────────

function CoachingTab({ crdts, traineeCode, navigate }: { crdts: string; traineeCode: string; navigate: (path: string) => void }) {
  // Use CRDTS if available, fall back to traineeCode for agents without a dialer ID
  const queryId = crdts || traineeCode;
  const { data: sessions = [], isLoading } = trpc.coaching.listByCrdts.useQuery(
    { crdts: queryId, agentCode: traineeCode },
    { enabled: !!queryId }
  );
  if (!queryId) return (
    <div className="py-10 text-center text-sm text-muted-foreground">
      No CRDTS assigned yet — coaching data will appear once the agent is linked to the dialer.
    </div>
  );

  const STATUS_COLORS: Record<string, string> = {
    approved: "bg-emerald-100 text-emerald-700 border-emerald-200",
    pending:  "bg-amber-100 text-amber-700 border-amber-200",
    rejected: "bg-red-100 text-red-700 border-red-200",
  };

  const totalApproved = sessions
    .filter(s => s.status === "approved")
    .reduce((sum, s) => sum + parseFloat(String(s.bonusAmount ?? 0)), 0);

  return (
    <div className="space-y-4">
      {/* Quick link to Quality Log filtered by this agent */}
      {crdts && (
        <div className="flex items-center gap-3 p-3 rounded-xl bg-muted/40 border border-border">
          <Star className="h-4 w-4 text-amber-500 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium">Quality Scorecard</p>
            <p className="text-xs text-muted-foreground">View all quality log entries for this agent</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 shrink-0"
            onClick={() => navigate(`/quality?crdts=${encodeURIComponent(crdts)}`)}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open Quality Log
          </Button>
        </div>
      )}

      {/* Coaching sessions summary */}
      {sessions.length > 0 && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200">
          <GraduationCap className="h-4 w-4 text-emerald-600 shrink-0" />
          <p className="text-sm text-emerald-800">
            <strong>{sessions.filter(s => s.status === "approved").length}</strong> approved session{sessions.filter(s => s.status === "approved").length !== 1 ? "s" : ""} ·{" "}
            Total bonus: <strong>${totalApproved.toFixed(2)}</strong>
          </p>
        </div>
      )}

      {/* Sessions list */}
      {isLoading ? (
        <div className="space-y-2">
          {[1,2,3].map(i => <div key={i} className="h-14 rounded-xl bg-muted/40 animate-pulse" />)}
        </div>
      ) : sessions.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <GraduationCap className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="text-sm">No coaching sessions recorded for this agent.</p>
          <p className="text-xs mt-1">Upload coaching data in the Cycle Tracker to see sessions here.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {sessions.map(s => (
            <Card key={s.id} className="border-0 shadow-sm">
              <CardContent className="p-4">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                    <GraduationCap className="h-4 w-4 text-primary" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium">{s.sessionDate}</p>
                      {s.sessionType && (
                        <span className="text-[10px] bg-blue-100 text-blue-700 rounded px-1.5 py-0.5 font-medium">{s.sessionType}</span>
                      )}
                      <Badge variant="outline" className={`text-[10px] ${STATUS_COLORS[s.status ?? "pending"]}`}>
                        {s.status ?? "pending"}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground">
                      <span>{s.coachingHours}h coaching</span>
                      <span className="font-medium text-emerald-700">${parseFloat(String(s.bonusAmount ?? 0)).toFixed(2)} bonus</span>
                      <span>Cycle: {s.cycleKey}</span>
                    </div>
                    {s.notes && <p className="text-xs text-muted-foreground mt-1 italic">{s.notes}</p>}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── AgentHistoryTab ──────────────────────────────────────────────────────────

function AgentHistoryTab({ crdts, traineeCode }: { crdts: string; traineeCode: string }) {
  const [histView, setHistView] = useState<"all" | "cycles" | "payroll">("all");
  const { data: cycleHistory = [], isLoading: loadingCycles } = trpc.cycleTracker.getAgentHistory.useQuery(
    { crdts },
    { enabled: !!crdts }
  );
  // Batch 49: no dialer number (Quantum and other position-based clients) — pay history is found by staff code.
  const { data: payrollHistory = [], isLoading: loadingPayroll } = trpc.payrollV2.getAgentPayrollHistory.useQuery(
    { crdts, traineeCode },
    { enabled: !!crdts || !!traineeCode }
  );

  function formatMonth(m: string) {
    const [y, mo] = m.split("-");
    return new Date(parseInt(y), parseInt(mo) - 1).toLocaleString("en-US", { month: "short", year: "numeric" });
  }

  function fmtUSD(v: number) { return v > 0 ? `$${v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}` : "—"; }
  function fmtEGP(v: string | number | null | undefined) {
    if (!v) return "—";
    const n = typeof v === "number" ? v : parseFloat(v as string);
    return isNaN(n) || n === 0 ? "—" : `EGP ${n.toLocaleString("en-EG", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  }

  const isLoading = loadingCycles || loadingPayroll;

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map(i => <div key={i} className="h-16 rounded-xl bg-muted/40 animate-pulse" />)}
      </div>
    );
  }

  const hasCycles = cycleHistory.length > 0;
  const hasPayroll = payrollHistory.length > 0;

  // All-time aggregates
  const allTimeRevenue = cycleHistory.reduce((s, c) => s + Number(c.totalRevenue || 0), 0);
  const allTimeProfit = cycleHistory.reduce((s, c) => s + Number(c.totalProfit || 0), 0);
  const allTimeHours = cycleHistory.reduce((s, c) => s + Number(c.totalLoginHours || 0), 0);
  const allTimeCycles = cycleHistory.length;

  if (!hasCycles && !hasPayroll) {
    return (
      <div className="text-center py-16 text-muted-foreground">
        <History className="h-10 w-10 mx-auto mb-3 opacity-30" />
        <p className="text-sm">No historical data found for this agent.</p>
        <p className="text-xs mt-1">Upload cycle stats or payroll data to see history here.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* All-time summary cards */}
      {hasCycles && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: "Total Cycles", value: String(allTimeCycles) },
            { label: "All-Time Revenue", value: `$${allTimeRevenue.toLocaleString(undefined, { maximumFractionDigits: 0 })}` },
            { label: "All-Time Profit", value: `$${allTimeProfit.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, color: allTimeProfit >= 0 ? "text-emerald-600" : "text-red-600" },
            { label: "Total Login Hours", value: `${allTimeHours.toFixed(0)}h` },
          ].map(c => (
            <div key={c.label} className="rounded-xl border bg-card p-4">
              <p className="text-xs text-muted-foreground">{c.label}</p>
              <p className={`text-xl font-bold mt-0.5 ${c.color ?? ""}`}>{c.value}</p>
            </div>
          ))}
        </div>
      )}

      {/* View toggle */}
      <div className="inline-flex rounded-lg border overflow-hidden">
        {([["all", "All Records"], ["cycles", "By Cycle"], ["payroll", "Payroll"]] as const).map(([id, label]) => (
          <button key={id} onClick={() => setHistView(id)}
            className={`px-3 py-1.5 text-xs font-medium transition-colors ${histView === id ? "bg-foreground text-background" : "text-muted-foreground"}`}>
            {label}
          </button>
        ))}
      </div>

    <div className="space-y-8">
      {/* ── Cycle Performance History ── */}
      {(histView === "all" || histView === "cycles") && hasCycles && (
        <div>
          <div className="flex items-center gap-2 mb-3">
            <History className="h-4 w-4" style={{ color: BRAND }} />
            <h3 className="text-sm font-semibold">Cycle Performance History</h3>
            <span className="text-xs text-muted-foreground">({cycleHistory.length} cycles)</span>
          </div>
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="text-left px-4 py-2.5 font-medium text-muted-foreground">Cycle</th>
                  <th className="text-left px-4 py-2.5 font-medium text-muted-foreground">Period</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Revenue</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Calls</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Login Hrs</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Rev/Hr</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Profit</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Deductions</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">OT Hrs</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Days</th>
                </tr>
              </thead>
              <tbody>
                {cycleHistory.map((c, i) => (
                  <tr key={c.cycleKey} className={`border-b last:border-0 ${i % 2 === 0 ? "" : "bg-muted/20"}`}>
                    <td className="px-4 py-2.5 font-medium">{formatMonth(c.cycleKey)}</td>
                    <td className="px-4 py-2.5 text-xs text-muted-foreground">{c.dateRange.start} → {c.dateRange.end}</td>
                    <td className="px-4 py-2.5 text-right font-medium text-green-700">{fmtUSD(c.totalRevenue)}</td>
                    <td className="px-4 py-2.5 text-right">{c.totalCalls > 0 ? c.totalCalls.toLocaleString() : "—"}</td>
                    <td className="px-4 py-2.5 text-right">{c.totalLoginHours > 0 ? c.totalLoginHours.toFixed(1) : "—"}</td>
                    <td className="px-4 py-2.5 text-right">{c.revPerHr > 0 ? `$${c.revPerHr.toFixed(2)}` : "—"}</td>
                    <td className="px-4 py-2.5 text-right">{fmtUSD(c.totalProfit)}</td>
                    <td className="px-4 py-2.5 text-right text-red-600">{c.totalDeductions > 0 ? `$${c.totalDeductions.toFixed(2)}` : "—"}</td>
                    <td className="px-4 py-2.5 text-right">{c.totalOTHours > 0 ? c.totalOTHours.toFixed(1) : "—"}</td>
                    <td className="px-4 py-2.5 text-right text-muted-foreground">{c.days}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Payroll History ── */}
      {(histView === "all" || histView === "payroll") && hasPayroll && (
        <div>
          <div className="flex items-center gap-2 mb-3">
            <CreditCard className="h-4 w-4" style={{ color: BRAND }} />
            <h3 className="text-sm font-semibold">Payroll History</h3>
            <span className="text-xs text-muted-foreground">({payrollHistory.length} months)</span>
          </div>
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="text-left px-4 py-2.5 font-medium text-muted-foreground">Month</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Base</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Commission</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">OT 1.5×</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">OT 2×</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">OT 3×</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Deductions</th>
                  <th className="text-right px-4 py-2.5 font-medium text-muted-foreground">Net Pay</th>
                  <th className="text-center px-4 py-2.5 font-medium text-muted-foreground">Status</th>
                </tr>
              </thead>
              <tbody>
                {payrollHistory.map((p, i) => (
                  <tr key={p.id} className={`border-b last:border-0 ${i % 2 === 0 ? "" : "bg-muted/20"}`}>
                    <td className="px-4 py-2.5 font-medium">{formatMonth(p.month)}</td>
                    <td className="px-4 py-2.5 text-right">{fmtEGP(p.baseSalary)}</td>
                    <td className="px-4 py-2.5 text-right text-green-700">{fmtEGP(p.commissionEgp)}</td>
                    <td className="px-4 py-2.5 text-right">{p.ot1x5Hours && parseFloat(String(p.ot1x5Hours)) > 0 ? `${parseFloat(String(p.ot1x5Hours)).toFixed(1)}h` : "—"}</td>
                    <td className="px-4 py-2.5 text-right">{p.ot2xHours && parseFloat(String(p.ot2xHours)) > 0 ? `${parseFloat(String(p.ot2xHours)).toFixed(1)}h` : "—"}</td>
                    <td className="px-4 py-2.5 text-right">{p.ot3xHours && parseFloat(String(p.ot3xHours)) > 0 ? `${parseFloat(String(p.ot3xHours)).toFixed(1)}h` : "—"}</td>
                    <td className="px-4 py-2.5 text-right text-red-600">{fmtEGP(p.totalDeductions)}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{fmtEGP(p.netPay)}</td>
                    <td className="px-4 py-2.5 text-center">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                        p.paymentStatus === "paid"
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-amber-100 text-amber-700"
                      }`}>
                        {p.paymentStatus === "paid" ? "✓ Paid" : "⏳ Pending"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
    </div>
  );
}

// ─── Warnings Tab ─────────────────────────────────────────────────────────────
function WarningsTab({ traineeCode, agentName, canDelete }: { traineeCode: string; agentName: string; canDelete: boolean }) {
  const utils = trpc.useUtils();
  const { data: warnings = [], isLoading } = trpc.warnings.list.useQuery({ traineeCode });
  const [showForm, setShowForm] = useState(false);
  // Batch 59: the form (date it happened, Quantum violation, action, KPI) is the shared IssueWarningForm.
  const del = trpc.warnings.delete.useMutation({
    onSuccess: (res) => {
      utils.warnings.invalidate(); toast.success("Warning deleted");
      for (const w of res.warnings) toast.warning(w, { duration: Infinity, closeButton: true });
    },
    onError: (e) => toast.error(e.message),
  });

  // AP-13: the Warnings page also issues investigations and deductions. This tab knew three types only and
  // crashed on the other two — every type has a label now, and an unknown one falls back instead of breaking.
  const TYPE_CONFIG: Record<string, { label: string; color: string }> = {
    verbal:  { label: "Verbal Warning",  color: "bg-yellow-100 text-yellow-800 border-yellow-300" },
    written: { label: "Written Warning", color: "bg-orange-100 text-orange-800 border-orange-300" },
    final:   { label: "Final Warning",   color: "bg-red-100 text-red-800 border-red-300" },
    investigation: { label: "Investigation", color: "bg-blue-100 text-blue-800 border-blue-300" },
    deduction: { label: "Deduction", color: "bg-purple-100 text-purple-800 border-purple-300" },
  };
  const typeOf = (t: string) => TYPE_CONFIG[t] ?? { label: t || "Warning", color: "bg-muted text-foreground border-border" };

  type Warning = { id: number; warningType: string; reason: string; issuedBy: string | null; issuedAt: number; note: string | null; policy?: Parameters<typeof PolicyLine>[0]["policy"] };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Disciplinary Warnings</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Warning history for {agentName} — {(warnings as Warning[]).length} record{(warnings as Warning[]).length !== 1 ? "s" : ""}</p>
        </div>
        <button onClick={() => setShowForm(!showForm)}
          className="text-xs px-3 py-1.5 rounded-lg font-medium bg-red-100 text-red-700 hover:bg-red-200 transition-colors">
          + Issue Warning
        </button>
      </div>

      {showForm && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 space-y-3">
          <p className="text-sm font-semibold text-red-800">Issue Warning to {agentName}</p>
          <IssueWarningForm traineeCode={traineeCode} onDone={() => setShowForm(false)} onCancel={() => setShowForm(false)} />
        </div>
      )}

      {isLoading && <div className="h-24 rounded-xl animate-pulse bg-muted/40" />}

      {!isLoading && (warnings as Warning[]).length === 0 && (
        <div className="text-center py-10 text-sm text-muted-foreground">No warnings on record for this agent.</div>
      )}

      <div className="space-y-3">
        {(warnings as Warning[]).map((w, i) => (
          <div key={w.id} className="rounded-xl border p-4 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${typeOf(w.warningType).color}`}>
                  #{(warnings as Warning[]).length - i} {typeOf(w.warningType).label}
                </span>
                <span className="text-xs text-muted-foreground">{new Date(w.issuedAt).toLocaleDateString("en-EG", { dateStyle: "medium" })}</span>
                {w.issuedBy && <span className="text-xs text-muted-foreground">by {w.issuedBy}</span>}
              </div>
              {canDelete && <button title={whoCan("warnings.delete")} disabled={!canDo("warnings.delete")} aria-label="Delete this warning" onClick={() => { if (confirm("Delete this warning?")) del.mutate({ id: w.id }); }}
                className="text-muted-foreground hover:text-red-500 transition-colors shrink-0">
                <Trash2 className="w-3.5 h-3.5" />
              </button>}
            </div>
            <p className="text-sm">{w.reason}</p>
            <PolicyLine policy={w.policy} />
            {w.note && <p className="text-xs text-muted-foreground italic">Note: {w.note}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}
