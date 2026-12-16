import React, { useEffect, useMemo, useRef, useState } from "react";
import { AUX_TYPE_LABELS, AUX_TYPE_OPTIONS, type AuxType } from "@shared/const";
import { TT_TZ, TT_TZ_LABEL, etDateKey } from "@/lib/tz";
import { finalPay, calcNet } from "@shared/pay";
import { getErrorMessage } from "@/lib/errorMessage";
import { requestColor } from "@/lib/requestColors";
import { RETRO_DAYS, AHEAD_DAYS } from "@shared/attendanceExcuse";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { recentMonths } from "@/lib/cycle";
import { toast } from "sonner";
import { FEEDBACK_SECTIONS, parseFeedback } from "@shared/feedbackFormat";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Bell,
  User,
  CreditCard,
  MessageSquare,
  MessageCircle,
  Users,
  LogOut,
  Paperclip,
  X,
  ChevronLeft,
  ChevronRight,
  Sun,
  Moon,
  Briefcase,
  FileText,
  Wallet,
  Calendar,
  LayoutGrid,
  Upload,
  CheckCircle,
  XCircle,
  Clock,
  Star,
  Download,
  TrendingUp,
  GraduationCap,
  Activity,
  AlertCircle,
  BarChart2,
  Zap,
  PhoneOff,
  Trophy,
  DollarSign,
  ClipboardCheck,
  Coffee,
  AlertTriangle,
  CalendarDays,
  History,
  StickyNote,
} from "lucide-react";

const TANIS_LOGO_WHITE =
  "https://d2xsxph8kpxj0f.cloudfront.net/310419663028909162/GKQCuajYkpcdyw75NP8gmu/tanis-logo-white_d38279a7.png";
const BRAND = "oklch(0.32 0.18 28)";
const BRAND_LIGHT = "oklch(0.42 0.18 28)";
const THEME_KEY = "tanis-agent-theme";

// ─── Theme tokens ─────────────────────────────────────────────────────────────
// ─── Error Boundary for Performance Tab ────────────────────────────────
class PerformanceErrorBoundary extends React.Component<
  { children: React.ReactNode; theme: any },
  { hasError: boolean; error: string }
> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: "" };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error: error.message || "Unknown error" };
  }
  render() {
    if (this.state.hasError) {
      const t = this.props.theme;
      return (
        <div className="rounded-2xl p-6 text-center space-y-2" style={{ background: t?.cardBg ?? "#fff", border: `1px solid ${t?.cardBorder ?? "#e5e7eb"}` }}>
          <p className="text-sm font-semibold" style={{ color: t?.text ?? "#111" }}>Something went wrong loading this section.</p>
          <p className="text-xs" style={{ color: t?.textMuted ?? "#666" }}>Try refreshing the page. If the issue persists, contact your admin.</p>
          <button onClick={() => this.setState({ hasError: false, error: "" })} className="mt-2 px-4 py-1.5 rounded-lg text-xs font-medium" style={{ background: t?.accent ?? "#3b82f6", color: "#fff" }}>Retry</button>
        </div>
      );
    }
    return this.props.children;
  }
}

type Theme = {
  bg: string;
  surface: string;
  surfaceBorder: string;
  text: string;
  textMuted: string;
  textFaint: string;
  headerBg: string;
  headerBorder: string;
  mobileNavBorder: string;
  cardBg: string;
  cardBorder: string;
  inputBg: string;
  inputBorder: string;
  navActive: string;
  navInactive: string;
  navHover: string;
  badgePending: string;
  badgeInProgress: string;
  badgeResolved: string;
  badgeRejected: string;
  notifBg: string;
  notifUnread: string;
  toggleBg: string;
  toggleText: string;
};

const DARK: Theme = {
  bg: "#0f0f0f",
  surface: "rgba(255,255,255,0.04)",
  surfaceBorder: "rgba(255,255,255,0.08)",
  text: "#ffffff",
  textMuted: "rgba(255,255,255,0.6)",
  textFaint: "rgba(255,255,255,0.3)",
  headerBg: "rgba(15,15,15,0.95)",
  headerBorder: "rgba(255,255,255,0.10)",
  mobileNavBorder: "rgba(255,255,255,0.10)",
  cardBg: "rgba(255,255,255,0.03)",
  cardBorder: "rgba(255,255,255,0.08)",
  inputBg: "rgba(255,255,255,0.05)",
  inputBorder: "rgba(255,255,255,0.10)",
  navActive: "#ffffff",
  navInactive: "rgba(255,255,255,0.50)",
  navHover: "rgba(255,255,255,0.05)",
  badgePending: "bg-yellow-500/20 text-yellow-400",
  badgeInProgress: "bg-blue-500/20 text-blue-400",
  badgeResolved: "bg-emerald-500/20 text-emerald-400",
  badgeRejected: "bg-red-500/20 text-red-400",
  notifBg: "#1a1a1a",
  notifUnread: "rgba(255,255,255,0.05)",
  toggleBg: "rgba(255,255,255,0.08)",
  toggleText: "rgba(255,255,255,0.60)",
};

const LIGHT: Theme = {
  bg: "#f5f5f4",
  surface: "rgba(0,0,0,0.03)",
  surfaceBorder: "rgba(0,0,0,0.08)",
  text: "#1a1a1a",
  textMuted: "rgba(0,0,0,0.55)",
  textFaint: "rgba(0,0,0,0.35)",
  headerBg: "rgba(255,255,255,0.95)",
  headerBorder: "rgba(0,0,0,0.08)",
  mobileNavBorder: "rgba(0,0,0,0.08)",
  cardBg: "#ffffff",
  cardBorder: "rgba(0,0,0,0.07)",
  inputBg: "#ffffff",
  inputBorder: "rgba(0,0,0,0.12)",
  navActive: "#ffffff",
  navInactive: "rgba(0,0,0,0.45)",
  navHover: "rgba(0,0,0,0.04)",
  badgePending: "bg-yellow-100 text-yellow-700",
  badgeInProgress: "bg-blue-100 text-blue-700",
  badgeResolved: "bg-emerald-100 text-emerald-700",
  badgeRejected: "bg-red-100 text-red-700",
  notifBg: "#ffffff",
  notifUnread: "rgba(0,0,0,0.03)",
  toggleBg: "rgba(0,0,0,0.06)",
  toggleText: "rgba(0,0,0,0.50)",
};

function formatDate(ts: number | Date | null | undefined) {
  if (!ts) return "—";
  return new Date(ts).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatCurrency(amount: string | number | null | undefined) {
  if (amount == null) return "—";
  const num = typeof amount === "string" ? parseFloat(amount) : amount;
  if (isNaN(num)) return "—";
  return `EGP ${num.toLocaleString()}`;
}

// Decimal hours -> H:MM  (e.g. 130.9 -> "130:54", 0 -> "0:00", 2.5 -> "2:30")
function fmtHM(decimalHours: number | string | null | undefined): string {
  if (decimalHours == null || decimalHours === "") return "—";
  const n = parseFloat(String(decimalHours));
  if (!isFinite(n)) return "—";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  let h = Math.floor(abs);
  let m = Math.round((abs - h) * 60);
  if (m === 60) { h += 1; m = 0; }
  return `${sign}${h}:${m.toString().padStart(2, "0")}`;
}

type Tab = "profile" | "opplan" | "performance" | "academy" | "payroll" | "commission" | "requests" | "referrals" | "documents" | "payment" | "comments" | "notifications" | "aux";

export default function AgentPortal() {
  const [, navigate] = useLocation();
  // Session check. A FAILED request (phone asleep, Wi-Fi blip, server redeploying) is NOT a logout:
  // only an explicit `null` from the server (no/invalid/revoked cookie) sends the agent to /login.
  // On error we keep the last known agent, show a reconnect banner and retry every 5s.
  const { data: agent, isLoading, isFetching, isError, isSuccess, refetch: refetchMe } = trpc.agent.me.useQuery(undefined, {
    retry: 2,
    retryDelay: a => Math.min(1000 * 2 ** a, 8000),
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
    staleTime: 0,
    refetchInterval: q => (q.state.status === "error" ? 5000 : false),
  });

  // Dedicated lock poller — completely independent of auth state
  // Polls /api/portal-status every 10s so lock/unlock takes effect quickly
  const [portalLock, setPortalLock] = useState<{ locked: boolean; message: string } | null>(null);
  useEffect(() => {
    const check = () => {
      fetch("/api/portal-status")
        .then(r => r.json())
        .then((d: { locked: boolean; message: string }) => setPortalLock(d))
        .catch((err: unknown) => { console.warn("[portal-lock] poll failed:", err); }); // keep showing whatever state we had
    };
    check(); // immediate check on mount
    const iv = setInterval(check, 10000); // then every 10 seconds
    return () => clearInterval(iv);
  }, []);
  const logoutMutation = trpc.agent.logout.useMutation();
  // Shared data for banner — fetched once at top level
  const { data: _wfProfile } = trpc.workforce.getMyProfile.useQuery();
  const { data: auxAccess } = trpc.timeTracking.checkAccess.useQuery();
  const { data: _payMethods = [] } = trpc.paymentMethods.listMine.useQuery();
  // Mandatory profile completion — check if agent has filled required fields
  const _profileComplete = !!(
    (_wfProfile as Record<string,unknown> | null)?.nationalId &&
    String((_wfProfile as Record<string,unknown> | null)?.nationalId ?? "").trim().length > 0 &&
    (_wfProfile as Record<string,unknown> | null)?.dateOfBirth &&
    String((_wfProfile as Record<string,unknown> | null)?.dateOfBirth ?? "").trim().length > 0
  );
  const [activeTab, setActiveTab] = useState<Tab>("profile");
  const [showMoreNav, setShowMoreNav] = useState(false);
  const { data: headerAuxLogs = [] } = trpc.timeTracking.myAuxLogs.useQuery({ date: localDateKey() }, { enabled: !!auxAccess?.allowed, refetchInterval: 30000 });
  const agentSchedule = (auxAccess as { schedule?: { shiftStart: string; shiftEnd: string; gracePeriodMin?: number } } | undefined)?.schedule ?? null;
  const { data: alarmShift } = trpc.timeTracking.myShiftToday.useQuery({ date: localDateKey() }, { enabled: !!agentSchedule, refetchInterval: 30000 });
  const headerAuxLogsTyped = headerAuxLogs as { id: number; auxType: string; startTime: number; endTime: number | null; durationMs: number | null }[];
  const headerActiveAux = headerAuxLogsTyped.find(l => !l.endTime);
// ── Pre-shift alarm ──
  const [alarmTick, setAlarmTick] = useState(0);
  useEffect(() => { if (!agentSchedule) return; const iv = setInterval(() => setAlarmTick(t => t + 1), 60000); return () => clearInterval(iv); }, [!!agentSchedule]);
  // Auto-redirect to profile if profile is incomplete
  useEffect(() => {
    if (_wfProfile !== undefined && !_profileComplete && activeTab !== "profile") {
      setActiveTab("profile");
    }
  }, [_wfProfile, _profileComplete]);
  const markOrientationMutation = trpc.orientation.markShown.useMutation();
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return saved !== null ? saved === "dark" : true; // default dark
    } catch { return true; }
  });

  const theme = isDark ? DARK : LIGHT;

  function toggleTheme() {
    const next = !isDark;
    setIsDark(next);
    try { localStorage.setItem(THEME_KEY, next ? "dark" : "light"); } catch { /* storage blocked */ }
  }

  useEffect(() => {
    if (isSuccess && !isFetching && agent === null) {
      navigate("/login");
    }
  }, [isSuccess, isFetching, agent, navigate]);

  // Batch 6 item 8: a forced password change is enforced by the server; send the agent to the change screen
  // instead of showing a portal whose every request would be refused.
  useEffect(() => {
    if (agent && (agent as { mustChangePassword?: boolean }).mustChangePassword) navigate("/agent/change-password");
  }, [agent, navigate]);

    // Auto-mark orientation shown on first visit (no popup)
  const { data: orientationData } = trpc.orientation.getStatus.useQuery(
    undefined,
    { enabled: !!agent }
  );
  useEffect(() => {
    // Batch 50: the owner's view-only session changes nothing — not even "orientation seen".
    if (orientationData && !orientationData.shown && !(agent as { viewOnly?: boolean } | null | undefined)?.viewOnly) {
      markOrientationMutation.mutate(undefined);
    }
  }, [orientationData]);
  async function handleLogout() {
    await logoutMutation.mutateAsync();
    navigate("/login");
  }

  // Connection problem with no cached session yet (e.g. first load while offline): show reconnecting, never bounce to login.
  if (isError && !agent) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ background: theme.bg }}>
        <div className="text-center max-w-sm space-y-3">
          <div className="text-4xl">📶</div>
          <h1 className="text-lg font-bold" style={{ color: theme.text }}>Reconnecting…</h1>
          <p className="text-sm" style={{ color: theme.textMuted }}>We couldn't reach the Hub. You are still signed in — this will retry automatically.</p>
          <button onClick={() => refetchMe()} className="text-sm underline" style={{ color: BRAND_LIGHT }}>Retry now</button>
        </div>
      </div>
    );
  }

  if (isLoading || (isFetching && !agent)) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: theme.bg }}>
        <div className="flex flex-col items-center gap-3">
          <div
            className="w-8 h-8 border-2 rounded-full animate-spin"
            style={{ borderColor: BRAND_LIGHT, borderTopColor: "transparent" }}
          />
          <p className="text-sm" style={{ color: theme.textMuted }}>Loading your portal...</p>
        </div>
      </div>
    );
  }

  // Show lock screen if portal is locked — driven by dedicated poller, works regardless of auth state
  if (portalLock?.locked) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ background: "#0f0f0f" }}>
        <div className="text-center max-w-sm space-y-4">
          <div className="text-6xl">🔒</div>
          <h1 className="text-xl font-bold text-white">Portal Temporarily Unavailable</h1>
          <p className="text-sm text-gray-400">{portalLock.message || "The agent portal is temporarily locked. Please contact your manager."}</p>
          <p className="text-xs text-gray-600 mt-6">Tanis Connect · hub.tanis-eg.com</p>
        </div>
      </div>
    );
  }

  if (!agent) return null;

  // Primary nav (shown prominently) — 6 tabs max
  // Position-based (Quantum) agents have no CRDTS / campaign leaderboard / commission / campaign op-plan.
  const positionBased = !!auxAccess?.positionBased;
    const portalMode = (auxAccess as { portalMode?: string } | undefined)?.portalMode ?? "full";
  const isRestricted = portalMode === "restricted";
  const primaryNavItems: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "profile",     label: "Profile",      icon: <User className="w-4 h-4" /> },
    ...(positionBased || isRestricted ? [] : [{ id: "performance" as Tab, label: "Performance",  icon: <TrendingUp className="w-4 h-4" /> }]),
    { id: "payroll",     label: "Payroll",      icon: <CreditCard className="w-4 h-4" /> },
    ...(positionBased || isRestricted ? [] : [{ id: "commission" as Tab,  label: "Commission",   icon: <BarChart2 className="w-4 h-4" /> }]),
    { id: "requests",    label: "Requests",     icon: <MessageSquare className="w-4 h-4" /> },
    // Batch 61 (owner report 4 Dec 2026): a restricted portal (Quantum) had NO Feedback tab, so the weekly client
    // feedback and the employee's own warnings — both written for exactly these agents — could not be seen.
    ...(isRestricted ? [{ id: "comments" as Tab, label: "Feedback", icon: <MessageCircle className="w-4 h-4" /> }] : []),
    ...(isRestricted ? [] : [{ id: "notifications" as Tab, label: "Alerts", icon: <Bell className="w-4 h-4" /> }]),
    ...(isRestricted ? [] : [{ id: "documents" as Tab, label: "Documents", icon: <FileText className="w-4 h-4" /> }]),
    // AUX tracker — only visible when time tracking is enabled
    ...(!isRestricted && auxAccess?.allowed ? [{ id: "aux" as Tab, label: "AUX", icon: <Coffee className="w-4 h-4" /> }] : []),
  ];
  // Secondary nav (in "More" section)
  const secondaryNavItems: { id: Tab; label: string; icon: React.ReactNode }[] = isRestricted ? [] : [
    ...(positionBased ? [] : [{ id: "opplan" as Tab,   label: "Op Plan",       icon: <LayoutGrid className="w-4 h-4" /> }]),
    { id: "academy",  label: "Tanis Academy", icon: <GraduationCap className="w-4 h-4" /> },
    { id: "payment",  label: "Payment",       icon: <Wallet className="w-4 h-4" /> },
    { id: "referrals",label: "Refer",         icon: <Users className="w-4 h-4" /> },
    { id: "comments", label: "Feedback",      icon: <MessageCircle className="w-4 h-4" /> },
  ];
  const navItems = [...primaryNavItems, ...secondaryNavItems];

  return (
    <div className="min-h-screen transition-colors duration-200" style={{ background: theme.bg, color: theme.text }}>
      {/* Batch 50: the owner is looking at this employee's hub. Read only — the server refuses every change. */}
      {(agent as { viewOnly?: boolean }).viewOnly && (
        <div role="status" className="sticky top-0 z-[60] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs sm:text-sm py-2 px-3" style={{ background: "#1e3a8a", color: "#fff" }}>
          <span><strong>Owner view</strong> — you are seeing this hub as {(agent as { name?: string | null }).name || agent.traineeCode} sees it. Read only: nothing can be changed here. Ends by itself in 30 minutes.</span>
          <button type="button" className="underline font-semibold" onClick={async () => { try { await logoutMutation.mutateAsync(); } finally { window.close(); navigate("/login"); } }}>Exit view</button>
        </div>
      )}
      {isError && (
        <div className="sticky top-0 z-50 text-center text-xs py-1.5 px-3" style={{ background: "#b45309", color: "#fff" }}>
          Connection lost — reconnecting… you are still signed in. <button onClick={() => refetchMe()} className="underline ml-1">Retry now</button>
        </div>
      )}
      {/* ── Top Bar ── */}
      <header
        className="sticky top-0 z-30"
        style={{
          background: theme.headerBg,
          borderBottom: `1px solid ${theme.headerBorder}`,
          backdropFilter: "blur(12px)",
        }}
      >
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          {/* Logo */}
          <div className="flex items-center gap-2.5 shrink-0">
            <div
              className="w-7 h-7 rounded-md flex items-center justify-center"
              style={{ background: BRAND }}
            >
              <img src={TANIS_LOGO_WHITE} alt="Tanis" className="w-4 h-4 object-contain" />
            </div>
            <span className="font-semibold text-sm" style={{ color: theme.text }}>Tanis Hub</span>
          </div>

          {/* Nav */}
          <nav className="hidden sm:flex items-center gap-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-all"
                style={
                  activeTab === item.id
                    ? { background: BRAND, color: "#ffffff" }
                    : { color: theme.navInactive }
                }
                onMouseEnter={(e) => {
                  if (activeTab !== item.id) (e.currentTarget as HTMLElement).style.background = theme.navHover;
                }}
                onMouseLeave={(e) => {
                  if (activeTab !== item.id) (e.currentTarget as HTMLElement).style.background = "transparent";
                }}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </nav>

          {/* Right */}
          <div className="flex items-center gap-1">
            {/* Theme toggle */}
            <button
              onClick={toggleTheme}
              className="p-2 rounded-lg transition-all"
              style={{ background: theme.toggleBg, color: theme.toggleText }}
              title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <NotificationBell candidateId={agent.candidateId} theme={theme} />

            {/* AUX status — Quantum agents only. ONE place to change state: the unified Shift + AUX card. */}
            {auxAccess?.allowed && (
              <button
                onClick={() => setActiveTab("aux")}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-sm font-semibold transition-all"
                style={headerActiveAux
                  ? { background: "rgba(251,191,36,0.15)", color: "#d97706", border: "1px solid rgba(251,191,36,0.3)" }
                  : { background: theme.toggleBg, color: theme.toggleText }
                }
                title={headerActiveAux ? `${AUX_TYPE_LABELS[headerActiveAux.auxType as AuxType] ?? headerActiveAux.auxType} in progress — open AUX` : "Open Shift & AUX"}
              >
                <Coffee className="w-4 h-4" />
                <span className="hidden sm:inline text-xs">{headerActiveAux ? `${AUX_TYPE_LABELS[headerActiveAux.auxType as AuxType] ?? headerActiveAux.auxType} ▪` : "AUX"}</span>
              </button>
            )}

            <button
              onClick={handleLogout}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm transition-all"
              style={{ color: theme.navInactive }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.color = theme.text; (e.currentTarget as HTMLElement).style.background = theme.navHover; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.color = theme.navInactive; (e.currentTarget as HTMLElement).style.background = "transparent"; }}
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>

        {/* Mobile nav */}
        <div className="sm:hidden flex overflow-x-auto" style={{ borderTop: `1px solid ${theme.mobileNavBorder}` }}>
          {primaryNavItems.map((item) => (
            <button
              key={item.id}
              onClick={() => { setActiveTab(item.id); setShowMoreNav(false); }}
              className="flex-shrink-0 flex-1 min-w-[56px] flex flex-col items-center gap-0.5 py-2 text-[10px] transition-all"
              style={{ color: activeTab === item.id ? theme.text : theme.navInactive }}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
          <button
            onClick={() => setShowMoreNav(!showMoreNav)}
            className="flex-shrink-0 flex-1 min-w-[56px] flex flex-col items-center gap-0.5 py-2 text-[10px] transition-all"
            style={{ color: showMoreNav ? theme.text : theme.navInactive }}
          >
            <span className="w-4 h-4 flex flex-col justify-center gap-0.5"><span className="block h-0.5 w-4 rounded" style={{ background: "currentColor" }} /><span className="block h-0.5 w-4 rounded" style={{ background: "currentColor" }} /><span className="block h-0.5 w-4 rounded" style={{ background: "currentColor" }} /></span>
            More
          </button>
        </div>
        {showMoreNav && (
          <div className="sm:hidden grid grid-cols-5 py-2 px-2" style={{ borderTop: `1px solid ${theme.mobileNavBorder}`, background: theme.surface }}>
            {secondaryNavItems.map((item) => (
              <button key={item.id} onClick={() => { setActiveTab(item.id); setShowMoreNav(false); }}
                className="flex flex-col items-center gap-1 py-2 px-1 rounded-lg text-[10px] transition-all"
                style={{ color: activeTab === item.id ? BRAND : theme.textMuted, background: activeTab === item.id ? `${BRAND}15` : "transparent" }}>
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>
        )}
      </header>

      {/* ── Hero Banner ── */}
      <div
        className="relative overflow-hidden"
        style={{
          background: `linear-gradient(135deg, ${BRAND} 0%, oklch(0.22 0.12 28) 100%)`,
        }}
      >
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 flex items-center justify-between gap-4">
          <div>
            <p className="text-white/60 text-xs uppercase tracking-widest mb-1">Welcome back</p>
            <h1 className="text-2xl font-bold text-white">{agent.name}</h1>
            <p className="text-white/70 text-sm mt-1">{agent.positionApplied}</p>
          </div>
          <div
            className="shrink-0 rounded-2xl px-5 py-3 text-center"
            style={{ background: "rgba(255,255,255,0.12)", backdropFilter: "blur(8px)" }}
          >
            <p className="text-white/60 text-[10px] uppercase tracking-wider">Agent ID</p>
            <p className="text-white font-bold text-xl tracking-widest mt-0.5">{agent.traineeCode}</p>
          </div>
        </div>
        <div className="absolute -right-16 -top-16 w-64 h-64 rounded-full opacity-10" style={{ background: "white" }} />
        <div className="absolute -right-4 bottom-0 w-32 h-32 rounded-full opacity-5" style={{ background: "white" }} />
      </div>

      {/* ── Content ── */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
        <PresencePanel traineeCode={agent.traineeCode} theme={theme} />
        <ProfileCompletionBanner wfProfile={_wfProfile as Record<string,unknown> | null} payMethods={_payMethods as unknown[]} theme={theme} onGoToProfile={() => setActiveTab("profile")} onGoToPayment={() => setActiveTab("payment")} />
        <MilestoneBanner wfProfile={_wfProfile as Record<string,unknown> | null} theme={theme} />
        {_wfProfile !== undefined && !_profileComplete && (
          <div className="rounded-2xl px-4 py-3 flex items-center gap-3 mb-2" style={{ background: "#fff3cd", border: "1.5px solid #ffc107" }}>
            <span className="text-xl">⚠️</span>
            <div className="flex-1">
              <p className="text-sm font-semibold text-amber-800">Complete your profile</p>
              <p className="text-xs text-amber-700 mt-0.5">Your National ID and Date of Birth are required. Go to Profile tab to complete.</p>
            </div>
            <button onClick={() => setActiveTab("profile")} className="text-xs px-3 py-1.5 rounded-lg font-semibold bg-amber-500 text-white hover:bg-amber-600">Complete now</button>
          </div>
        )}
        {/* Pre-shift alarm */}
        {agentSchedule && (() => {
          void alarmTick; // trigger re-render
          const etNow = new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).replace(/^24:/, "00:");
          const [h, m] = etNow.split(":").map(Number);
          const nowMin = h * 60 + m;
          const [sh, sm] = agentSchedule.shiftStart.split(":").map(Number);
          const startMin = sh * 60 + sm;
          const diff = startMin - nowMin;
          const todayClockIn = (alarmShift as { clockIn?: number; clockOut?: number | null } | undefined);
          if (todayClockIn?.clockIn && !todayClockIn?.clockOut) {
            return <div style={{ background: "#065f46", color: "#d1fae5", padding: "8px 16px", borderRadius: 8, marginBottom: 12, fontSize: 13, fontWeight: 500, textAlign: "center" }}>✓ On shift</div>;
          }
          if (diff > 0 && diff <= 15) {
            return <div style={{ background: "#92400e", color: "#fef3c7", padding: "8px 16px", borderRadius: 8, marginBottom: 12, fontSize: 13, fontWeight: 500, textAlign: "center" }}>⏰ Your shift starts in {diff} minute{diff !== 1 ? "s" : ""}</div>;
          }
          if (diff <= 0 && diff > -60 && !todayClockIn?.clockIn) {
            return <div style={{ background: "#991b1b", color: "#fee2e2", padding: "8px 16px", borderRadius: 8, marginBottom: 12, fontSize: 13, fontWeight: 500, textAlign: "center" }}>⚠ Shift started {Math.abs(diff)} min ago — please clock in</div>;
          }
          return null;
        })()}
        {activeTab === "profile" && <ProfileTab agent={agent} theme={theme} />}
        {activeTab === "opplan" && <OperationPlanTab theme={theme} />}
        {activeTab === "performance" && <PerformanceTab theme={theme} />}
        {activeTab === "academy" && <AcademyTab theme={theme} traineeCode={(agent as Record<string,unknown> | undefined)?.traineeCode as string | undefined} />}
        {activeTab === "payroll" && <PayrollTab theme={theme} />}
        {activeTab === "commission" && <CommissionTrackerTab theme={theme} />}
        {activeTab === "requests" && <RequestCenterTab candidateId={agent.candidateId} theme={theme} />}
        {activeTab === "documents" && <DocumentsTab theme={theme} />}
        {activeTab === "payment" && <PaymentMethodsTab theme={theme} />}
        {activeTab === "referrals" && <ReferralTab referrerCandidateId={agent.candidateId} theme={theme} />}
        {activeTab === "notifications" && <AgentNotificationsTab theme={theme} candidateId={agent.candidateId} />}
        {activeTab === "comments" && <AgentCommentsTab theme={theme} restricted={isRestricted} />}
        {activeTab === "aux" && <AuxTrackerTab theme={theme} goToRequests={() => setActiveTab("requests")} />}
      </main>


    </div>
  );
}

/// ─── Shared Types ─────────────────────────────────────────────────────
type AgentData = {
  candidateId: number;
  fullName?: string;
  name?: string;
  email: string | null;
  phone: string | null;
  traineeCode?: string;
  positionApplied?: string | null;
  batch?: { assignedAt: number | Date | null } | null;
};
const COMMENT_TAG_CONFIG = {
  note:     { label: "Note",     color: "bg-blue-500/20 text-blue-400",    border: "border-blue-500/30" },
  warning:  { label: "Warning",  color: "bg-amber-500/20 text-amber-400",  border: "border-amber-500/30" },
  resolved: { label: "Resolved", color: "bg-emerald-500/20 text-emerald-400", border: "border-emerald-500/30" },
};
// ─── Profile Tab ──────────────────────────────────────────────────────
const DAY_NAMES_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function PField({ theme, label, value, onChange, type }: { theme: Theme; label: string; value: string; onChange: (v: string) => void; type?: string }) {
  return (
    <div className="rounded-xl p-3" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
      <p className="text-xs uppercase tracking-wider mb-1" style={{ color: theme.textFaint }}>{label}</p>
      <input type={type || "text"} value={value} onChange={e => onChange(e.target.value)} className="w-full bg-transparent text-sm outline-none" style={{ color: theme.text }} />
    </div>
  );
}
function PSelect({ theme, label, value, onChange, options }: { theme: Theme; label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="rounded-xl p-3" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
      <p className="text-xs uppercase tracking-wider mb-1" style={{ color: theme.textFaint }}>{label}</p>
      <select value={value} onChange={e => onChange(e.target.value)} className="w-full bg-transparent text-sm outline-none" style={{ color: theme.text }}>
        {options.map(([v, l]) => <option key={v} value={v} style={{ color: "#000" }}>{l}</option>)}
      </select>
    </div>
  );
}
function pTitle(str: string) { return str ? str.charAt(0).toUpperCase() + str.slice(1) : str; }

// ─── Profile Completion Banner ────────────────────────────────────────────────
function ProfileCompletionBanner({ wfProfile, payMethods, theme, onGoToProfile, onGoToPayment }: {
  wfProfile: Record<string,unknown> | null;
  payMethods: unknown[];
  theme: Theme;
  onGoToProfile: () => void;
  onGoToPayment: () => void;
}) {

  const missingProfile = !((wfProfile as Record<string,unknown> | null)?.phone)
    || !((wfProfile as Record<string,unknown> | null)?.nationalId)
    || !((wfProfile as Record<string,unknown> | null)?.dateOfBirth);

  const missingPayment = (payMethods as unknown[]).length === 0;

  if (!missingProfile && !missingPayment) return null;

  return (
    <div className="mb-6 space-y-2">
      {missingProfile && (
        <div className="flex items-center justify-between gap-3 rounded-xl px-4 py-3"
          style={{ background: "rgba(251,191,36,0.12)", border: "1px solid rgba(251,191,36,0.4)" }}>
          <div className="flex items-center gap-2.5">
            <span style={{ color: "#f59e0b", fontSize: 18 }}>⚠️</span>
            <div>
              <p className="text-sm font-semibold" style={{ color: theme.text }}>Complete your personal info</p>
              <p className="text-xs" style={{ color: theme.textMuted }}>Phone, National ID and Date of Birth are required. This banner stays until done.</p>
            </div>
          </div>
          <button onClick={onGoToProfile}
            className="text-xs font-semibold px-3 py-1.5 rounded-lg shrink-0 transition-colors"
            style={{ background: "#f59e0b", color: "#fff" }}>
            Update Now
          </button>
        </div>
      )}
      {missingPayment && (
        <div className="flex items-center justify-between gap-3 rounded-xl px-4 py-3"
          style={{ background: "rgba(239,68,68,0.10)", border: "1px solid rgba(239,68,68,0.35)" }}>
          <div className="flex items-center gap-2.5">
            <span style={{ color: "#ef4444", fontSize: 18 }}>💳</span>
            <div>
              <p className="text-sm font-semibold" style={{ color: theme.text }}>Add a payment method</p>
              <p className="text-xs" style={{ color: theme.textMuted }}>We need your wallet or bank details to process your salary. Required before first payslip.</p>
            </div>
          </div>
          <button onClick={onGoToPayment}
            className="text-xs font-semibold px-3 py-1.5 rounded-lg shrink-0 transition-colors"
            style={{ background: "#ef4444", color: "#fff" }}>
            Add Payment
          </button>
        </div>
      )}
    </div>
  );
}

function ProfileTab({ agent, theme }: { agent: AgentData; theme: Theme }) {
  const { data: ttAccess } = trpc.timeTracking.checkAccess.useQuery();
  const positionBased = !!ttAccess?.positionBased;
  const { data: myContract } = trpc.contracts.getMine.useQuery();
  const { data: myAdvances = [] } = trpc.advances.listMine.useQuery();
  const { data: wfProfile } = trpc.workforce.getMyProfile.useQuery();
  const utils = trpc.useUtils();
  const setAvatar = trpc.workforce.setMyAvatar.useMutation({
    onSuccess: () => { utils.workforce.getMyProfile.invalidate(); toast.success("Profile photo updated"); },
    onError: (e) => toast.error(e.message),
  });
  function onPickAvatar(e: any) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast.error("Image too large (max 5MB)"); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      setAvatar.mutate({ fileBase64: base64, fileName: file.name, mimeType: file.type || "image/jpeg" });
    };
    reader.readAsDataURL(file);
  }
  // ── Personal profile: one-time self-edit, then locked ──
  const profileLocked = !!wfProfile?.profileLocked;
  const [pForm, setPForm] = useState({
    nationalId: "", nationalIdExpiry: "", dateOfBirth: "", gender: "",
    nationality: "", maritalStatus: "", militaryStatus: "", city: "",
  });
  useEffect(() => {
    if (!wfProfile) return;
    setPForm({
      nationalId: (wfProfile.nationalId as string) ?? "",
      nationalIdExpiry: (wfProfile.nationalIdExpiry as string) ?? "",
      dateOfBirth: (wfProfile.dateOfBirth as string) ?? "",
      gender: (wfProfile.gender as string) ?? "",
      nationality: (wfProfile.nationality as string) ?? "",
      maritalStatus: (wfProfile.maritalStatus as string) ?? "",
      militaryStatus: (wfProfile.militaryStatus as string) ?? "",
      city: (wfProfile.city as string) ?? "",
    });
  }, [wfProfile]);
  const saveProfile = trpc.workforce.updateMyProfile.useMutation({
    onSuccess: () => { utils.workforce.getMyProfile.invalidate(); toast.success("Profile saved. Changes now go through HR."); },
    onError: (e) => toast.error(e.message),
  });
  function submitMyProfile() {
    const clean: Record<string, string> = {};
    Object.entries(pForm).forEach(([k, v]) => { if (v) clean[k] = v; });
    saveProfile.mutate(clean as Record<string, never>);
  }
  const [reqOpen, setReqOpen] = useState(false);
  const [reqMsg, setReqMsg] = useState("");
  const reqUpdate = trpc.requests.submit.useMutation({
    onSuccess: () => { setReqOpen(false); setReqMsg(""); toast.success("Update request sent to HR."); },
    onError: (e) => toast.error(e.message),
  });
  const joinDate = wfProfile?.joinDate
    ? formatDate(new Date(wfProfile.joinDate as number))
    : agent.batch?.assignedAt
    ? formatDate(new Date(agent.batch.assignedAt))
    : "—";
  const wfFields = wfProfile ? [
    { label: "Agent ID", value: wfProfile.traineeCode as string },
    { label: "Full Name", value: wfProfile.fullName as string },
    { label: "Alias / English Name", value: (wfProfile.alias as string | null) ?? "—" },
    { label: "Phone", value: (wfProfile.phone as string | null) ?? "—" },
    { label: "Email", value: (wfProfile.email as string | null) ?? "—" },
    ...(positionBased
      ? [
          { label: "Client", value: ttAccess?.clientName ?? "—" },
          { label: "Position / Role", value: (wfProfile.jobTitle as string | null) ?? "—" },
        ]
      : [
          { label: "CRDTS", value: (wfProfile.crdts as string | null) ?? "—" },
          { label: "Campaign", value: (wfProfile.campaignName as string | null) ?? "—" },
        ]),
    { label: "Join Date", value: joinDate },
    ...(positionBased ? [] : [{ label: "Team Leader", value: (wfProfile.teamLeader as string | null) ?? "—" }]),
    { label: "Off Day 1", value: wfProfile.offDay1 != null ? DAY_NAMES_FULL[wfProfile.offDay1 as number] : "—" },
    { label: "Off Day 2", value: wfProfile.offDay2 != null ? DAY_NAMES_FULL[wfProfile.offDay2 as number] : "—" },
  ] : [
    { label: "Full Name", value: agent.name },
    { label: "Agent ID", value: agent.traineeCode },
    { label: "Position", value: agent.positionApplied },
    { label: "Join Date", value: joinDate },
    { label: "Phone", value: agent.phone ?? "—" },
    { label: "Email", value: agent.email ?? "—" },
  ];
   // Break schedule for current week
  const today = new Date();
  const weekSunday = new Date(today);
  weekSunday.setDate(today.getDate() - today.getDay());
  const weekSaturday = new Date(weekSunday);
  weekSaturday.setDate(weekSunday.getDate() + 6);
  const bsStart = weekSunday.toISOString().slice(0, 10);
  const bsEnd = weekSaturday.toISOString().slice(0, 10);
  const { data: myBreaks = [] } = trpc.breakSchedule.getMyBreaks.useQuery(
    { startDate: bsStart, endDate: bsEnd },
    { enabled: !!wfProfile }
  );
  // Operation plan for current week
  const [opWeekOffset, setOpWeekOffset] = useState(0);
  const { data: myOpPlan } = trpc.workforce.getMyOperationPlan.useQuery(
    { weekOffset: opWeekOffset },
    { enabled: !!wfProfile }
  );

  function to12h(time24: string): string {
    const [hStr, mStr] = time24.split(":");
    let h = parseInt(hStr, 10);
    const m = mStr ?? "00";
    const ampm = h >= 12 ? "PM" : "AM";
    if (h === 0) h = 12;
    else if (h > 12) h -= 12;
    return `${h}:${m} ${ampm}`;
  }

  // Day offs from wfProfile
  const offDays: string[] = [];
  if (wfProfile?.offDay1 != null) offDays.push(DAY_NAMES_FULL[wfProfile.offDay1 as number]);
  if (wfProfile?.offDay2 != null) offDays.push(DAY_NAMES_FULL[wfProfile.offDay2 as number]);

  return (
    <div className="space-y-6">
      {/* Profile picture + work location */}
      <div className="rounded-xl p-4 flex items-center gap-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
        {wfProfile?.avatarUrl ? (
          <img src={wfProfile.avatarUrl as string} alt="Profile" className="w-20 h-20 rounded-full object-cover" style={{ border: `2px solid ${theme.surfaceBorder}` }} />
        ) : (
          <div className="w-20 h-20 rounded-full flex items-center justify-center text-2xl font-bold" style={{ background: "oklch(0.32 0.18 28 / 0.15)", color: BRAND_LIGHT }}>
            {String((wfProfile?.fullName as string | undefined) ?? agent.name ?? "?").trim().charAt(0).toUpperCase()}
          </div>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="font-semibold text-base truncate" style={{ color: theme.text }}>{(wfProfile?.fullName as string | null) ?? agent.name}</p>
            {wfProfile && (
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full" style={(wfProfile.workLocation as string) === "wfh" ? { background: "oklch(0.55 0.18 145 / 0.15)", color: "oklch(0.5 0.18 145)" } : { background: theme.surfaceBorder, color: theme.textMuted }}>
                {(wfProfile.workLocation as string) === "wfh" ? "🏠 WFH" : "🏢 Office"}
              </span>
            )}
          </div>
          <label className="inline-block mt-2 text-xs font-medium cursor-pointer px-3 py-1.5 rounded-md" style={{ background: "oklch(0.32 0.18 28 / 0.12)", color: BRAND_LIGHT }}>
            {setAvatar.isPending ? "Uploading…" : (wfProfile?.avatarUrl ? "Change photo" : "Upload photo")}
            <input type="file" accept="image/*" className="hidden" onChange={onPickAvatar} disabled={setAvatar.isPending} />
          </label>
        </div>
      </div>
      {wfProfile && (
        <div className="rounded-xl p-4 flex items-center gap-3" style={{ background: "oklch(0.32 0.18 28 / 0.15)", border: "1px solid oklch(0.32 0.18 28 / 0.3)" }}>
          <Briefcase className="w-5 h-5 shrink-0" style={{ color: BRAND_LIGHT }} />
          <div>
            <p className="text-sm font-semibold" style={{ color: theme.text }}>Operations Agent</p>
            <p className="text-xs" style={{ color: theme.textMuted }}>You are part of the active workforce. Your profile is managed by your team leader.</p>
          </div>
        </div>
      )}
      <SectionTitle theme={theme}>{wfProfile ? "My Operations Profile" : "My Information"}</SectionTitle>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {wfFields.map(({ label, value }) => (
          <div
            key={label}
            className="rounded-xl p-4"
            style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}
          >
            <p className="text-xs uppercase tracking-wider mb-1" style={{ color: theme.textFaint }}>{label}</p>
            <p className="font-medium text-sm" style={{ color: theme.text }}>{value}</p>
          </div>
        ))}
      </div>

      {wfProfile && (
        <>
          <SectionTitle theme={theme}>Personal Information</SectionTitle>
          {profileLocked ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {[
                  { label: "National ID", value: (wfProfile.nationalId as string) || "—" },
                  { label: "ID Expiry", value: (wfProfile.nationalIdExpiry as string) || "—" },
                  { label: "Date of Birth", value: (wfProfile.dateOfBirth as string) || "—" },
                  { label: "Gender", value: pTitle((wfProfile.gender as string) || "—") },
                  { label: "Nationality", value: (wfProfile.nationality as string) || "—" },
                  { label: "Marital Status", value: pTitle((wfProfile.maritalStatus as string) || "—") },
                  { label: "Military Status", value: pTitle(((wfProfile.militaryStatus as string) || "—").replace(/_/g, " ")) },
                  { label: "City", value: (wfProfile.city as string) || "—" },
                ].map(({ label, value }) => (
                  <div key={label} className="rounded-xl p-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
                    <p className="text-xs uppercase tracking-wider mb-1" style={{ color: theme.textFaint }}>{label}</p>
                    <p className="font-medium text-sm" style={{ color: theme.text }}>{value}</p>
                  </div>
                ))}
              </div>
              <div className="rounded-xl p-4 flex items-center justify-between gap-3 flex-wrap" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
                <p className="text-xs" style={{ color: theme.textMuted }}>🔒 Your info is locked. To change anything, request an update from HR.</p>
                <button onClick={() => setReqOpen(v => !v)} className="text-xs font-semibold px-3 py-1.5 rounded-md" style={{ background: "oklch(0.32 0.18 28 / 0.12)", color: BRAND_LIGHT }}>Request update from HR</button>
              </div>
              {reqOpen && (
                <div className="rounded-xl p-4 space-y-2" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
                  <textarea value={reqMsg} onChange={e => setReqMsg(e.target.value)} placeholder="What needs to change? (e.g. new phone number, updated ID expiry…)" rows={3} className="w-full rounded-md p-2 text-sm" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}`, color: theme.text }} />
                  <button disabled={!reqMsg.trim() || reqUpdate.isPending} onClick={() => reqUpdate.mutate({ type: "other", subject: "Profile update request", message: reqMsg.trim() })} className="text-xs font-semibold px-3 py-1.5 rounded-md disabled:opacity-50" style={{ background: BRAND_LIGHT, color: "#fff" }}>{reqUpdate.isPending ? "Sending…" : "Send request"}</button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-xs" style={{ color: theme.textMuted }}>Fill this in once. After you save, it locks and any changes go through HR.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <PField theme={theme} label="National ID" value={pForm.nationalId} onChange={v => setPForm(f => ({ ...f, nationalId: v }))} />
                <PField theme={theme} label="ID Expiry" value={pForm.nationalIdExpiry} onChange={v => setPForm(f => ({ ...f, nationalIdExpiry: v }))} type="date" />
                <PField theme={theme} label="Date of Birth" value={pForm.dateOfBirth} onChange={v => setPForm(f => ({ ...f, dateOfBirth: v }))} type="date" />
                <PSelect theme={theme} label="Gender" value={pForm.gender} onChange={v => setPForm(f => ({ ...f, gender: v }))} options={[["","—"],["male","Male"],["female","Female"]]} />
                <PField theme={theme} label="Nationality" value={pForm.nationality} onChange={v => setPForm(f => ({ ...f, nationality: v }))} />
                <PSelect theme={theme} label="Marital Status" value={pForm.maritalStatus} onChange={v => setPForm(f => ({ ...f, maritalStatus: v }))} options={[["","—"],["single","Single"],["married","Married"],["divorced","Divorced"],["widowed","Widowed"]]} />
                <PSelect theme={theme} label="Military Status" value={pForm.militaryStatus} onChange={v => setPForm(f => ({ ...f, militaryStatus: v }))} options={[["","—"],["completed","Completed"],["exempt","Exempt"],["postponed","Postponed"],["not_applicable","Not applicable"]]} />
                <PField theme={theme} label="City" value={pForm.city} onChange={v => setPForm(f => ({ ...f, city: v }))} />
              </div>
              <button disabled={saveProfile.isPending} onClick={submitMyProfile} className="text-sm font-semibold px-4 py-2 rounded-md disabled:opacity-50" style={{ background: BRAND_LIGHT, color: "#fff" }}>{saveProfile.isPending ? "Saving…" : "Save my info"}</button>
            </div>
          )}
        </>
      )}

      {wfProfile && (
        <>
          {/* Campaign & Day Offs row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Campaign card */}
            <div className="rounded-xl p-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
              <div className="flex items-center gap-2 mb-2">
                <Briefcase className="w-4 h-4" style={{ color: BRAND_LIGHT }} />
                <p className="text-xs uppercase tracking-wider font-medium" style={{ color: theme.textFaint }}>{positionBased ? "Position" : "Campaign"}</p>
              </div>
              <p className="font-semibold text-base" style={{ color: theme.text }}>
                {positionBased ? ((wfProfile.jobTitle as string | null) ?? "Not set yet") : ((wfProfile.campaignName as string | null) ?? "—")}
              </p>
              <p className="text-xs mt-1" style={{ color: theme.textMuted }}>{positionBased ? `${ttAccess?.clientName ?? "Client"} · your role` : "Your active campaign assignment"}</p>
            </div>
            {/* Day Offs card */}
            <div className="rounded-xl p-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
              <div className="flex items-center gap-2 mb-2">
                <Calendar className="w-4 h-4" style={{ color: BRAND_LIGHT }} />
                <p className="text-xs uppercase tracking-wider font-medium" style={{ color: theme.textFaint }}>Day Offs</p>
              </div>
              {offDays.length > 0 ? (
                <div className="flex gap-2 flex-wrap">
                  {offDays.map(d => (
                    <span key={d} className="px-3 py-1 rounded-full text-sm font-medium" style={{ background: "oklch(0.32 0.18 28 / 0.15)", color: BRAND_LIGHT }}>{d}</span>
                  ))}
                </div>
              ) : (
                <p className="text-sm" style={{ color: theme.textMuted }}>No day offs assigned</p>
              )}
            </div>
          </div>

          {/* Operation Plan card */}
          {myOpPlan && (() => {
            const weekLabel = (() => {
              const d = new Date(myOpPlan.weekStart + "T00:00:00");
              const end = new Date(d); end.setDate(d.getDate() + 6);
              return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${end.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
            })();
            return (
              <div className="rounded-xl p-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-4 h-4" style={{ color: BRAND_LIGHT }} />
                    <p className="text-xs uppercase tracking-wider font-medium" style={{ color: theme.textFaint }}>My Operation Plan</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button onClick={() => setOpWeekOffset(o => o - 1)} className="p-1 rounded-lg transition-all hover:opacity-70" style={{ color: theme.textMuted }}>◀</button>
                    <span className="text-xs font-medium px-2" style={{ color: theme.text }}>{weekLabel}</span>
                    <button onClick={() => setOpWeekOffset(o => o + 1)} className="p-1 rounded-lg transition-all hover:opacity-70" style={{ color: theme.textMuted }}>▶</button>
                  </div>
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {myOpPlan.days.map(day => {
                    const isWork = day.status === "work";
                    return (
                      <div key={day.date} className="rounded-lg p-2 text-center" style={{ background: isWork ? "oklch(0.32 0.18 28 / 0.15)" : (theme === DARK ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.04)"), border: `1px solid ${isWork ? "oklch(0.32 0.18 28 / 0.3)" : theme.surfaceBorder}` }}>
                        <p className="text-[10px] font-medium mb-1" style={{ color: theme.textFaint }}>{day.label}</p>
                        <p className="text-xs font-bold" style={{ color: isWork ? BRAND_LIGHT : theme.textMuted }}>{(day as { overtime?: boolean }).overtime ? "Overtime" : isWork ? "Work" : "Off"}</p>
                      </div>
                    );
                  })}
                </div>
                {myOpPlan.shiftHours && (
                  <p className="text-xs mt-2" style={{ color: theme.textMuted }}>Shift: {myOpPlan.shiftHours as string}</p>
                )}
              </div>
            );
          })()}

          {/* Break Schedule card */}
          <div className="rounded-xl p-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
            <div className="flex items-center gap-2 mb-3">
              <Clock className="w-4 h-4" style={{ color: BRAND_LIGHT }} />
              <p className="text-xs uppercase tracking-wider font-medium" style={{ color: theme.textFaint }}>This Week's Break Schedule</p>
            </div>
            {(myBreaks as Array<{ date: string; breakStart: string; breakEnd: string }>).length === 0 ? (
              <p className="text-sm" style={{ color: theme.textMuted }}>No break schedule set for this week</p>
            ) : (() => {
              // Group breaks by date (multiple slots per day)
              const grouped: Record<string, Array<{ breakStart: string; breakEnd: string }>> = {};
              for (const b of myBreaks as Array<{ date: string; breakStart: string; breakEnd: string }>) {
                if (!grouped[b.date]) grouped[b.date] = [];
                grouped[b.date].push({ breakStart: b.breakStart, breakEnd: b.breakEnd });
              }
              return (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([date, slots]) => {
                    const d = new Date(date + "T00:00:00");
                    const dayLabel = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
                    return (
                      <div key={date} className="rounded-lg p-3" style={{ background: theme.cardBg, border: `1px solid ${theme.surfaceBorder}` }}>
                        <p className="text-xs font-medium mb-2" style={{ color: theme.textMuted }}>{dayLabel}</p>
                        <div className="space-y-1">
                          {slots.map((slot, i) => (
                            <div key={i} className="flex items-center gap-1.5">
                              <span className="text-xs rounded px-1.5 py-0.5 font-medium" style={{ background: "oklch(0.32 0.18 28 / 0.15)", color: BRAND_LIGHT }}>{i + 1}</span>
                              <span className="text-sm font-semibold" style={{ color: theme.text }}>{to12h(slot.breakStart)}</span>
                              <span className="text-xs" style={{ color: theme.textFaint }}>– {to12h(slot.breakEnd)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </>
      )}

      {/* ── Contract Info ─────────────────────────────────────────────── */}
      {myContract && (
        <div className="mt-4 rounded-xl p-4 border" style={{ background: theme.cardBg, borderColor: theme.cardBorder }}>
          <p className="text-xs font-semibold uppercase tracking-wide mb-3" style={{ color: theme.textMuted }}>Contract</p>
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <p className="text-xs" style={{ color: theme.textFaint }}>Type</p>
              <p className="font-medium capitalize" style={{ color: theme.text }}>
                {myContract.contractType === "fixed_term" ? "Fixed-Term" : myContract.contractType.charAt(0).toUpperCase() + myContract.contractType.slice(1)}
              </p>
            </div>
            {myContract.startDate && (
              <div>
                <p className="text-xs" style={{ color: theme.textFaint }}>Start Date</p>
                <p className="font-medium" style={{ color: theme.text }}>{new Date(myContract.startDate).toLocaleDateString("en-GB")}</p>
              </div>
            )}
            {myContract.endDate && (
              <div>
                <p className="text-xs" style={{ color: theme.textFaint }}>End Date</p>
                <p className="font-medium" style={{ color: theme.text }}>{new Date(myContract.endDate).toLocaleDateString("en-GB")}</p>
              </div>
            )}
            {myContract.probationEndDate && (
              <div>
                <p className="text-xs" style={{ color: theme.textFaint }}>Probation End</p>
                <p className="font-medium" style={{ color: theme.text }}>{new Date(myContract.probationEndDate).toLocaleDateString("en-GB")}</p>
              </div>
            )}
            <div>
              <p className="text-xs" style={{ color: theme.textFaint }}>Medical Insurance</p>
              <p className="font-medium" style={{ color: myContract.isMedicallyInsured ? "#16a34a" : theme.textMuted }}>
                {myContract.isMedicallyInsured ? "✓ Insured" : "Not insured"}
              </p>
            </div>
            <div>
              <p className="text-xs" style={{ color: theme.textFaint }}>Social Insurance</p>
              <p className="font-medium" style={{ color: myContract.isSociallyInsured ? "#16a34a" : theme.textMuted }}>
                {myContract.isSociallyInsured ? "✓ Insured" : "Not insured"}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Salary Advances (سلفة) */}
      {(myAdvances as any[]).length > 0 && (
        <div className="mt-4 rounded-xl p-4 border" style={{ background: theme.cardBg, borderColor: theme.cardBorder }}>
          <p className="text-xs font-semibold uppercase tracking-wide mb-3" style={{ color: theme.textMuted }}>
            Salary Advances (سلفة)
          </p>
          <div className="space-y-2">
            {(myAdvances as any[]).map((a: any) => (
              <div key={a.id} className="flex items-center justify-between gap-3 text-sm">
                <div>
                  <span className="font-medium" style={{ color: theme.text }}>
                    {parseFloat(a.amountEgp).toLocaleString()} EGP
                  </span>
                  <span className="text-xs ml-2" style={{ color: theme.textMuted }}>{a.issuedDate}</span>
                  {a.reason && <span className="text-xs ml-2 italic" style={{ color: theme.textFaint }}>{a.reason}</span>}
                </div>
                <span
                  className="text-xs font-medium px-2 py-0.5 rounded-full"
                  style={{
                    background: a.status === "pending"   ? "#fef3c7"
                              : a.status === "deducted"  ? "#d1fae5"
                              : "#f1f5f9",
                    color:      a.status === "pending"   ? "#92400e"
                              : a.status === "deducted"  ? "#065f46"
                              : "#64748b",
                  }}>
                  {a.status === "pending"   ? "Pending"
                 : a.status === "deducted"  ? `Deducted${a.deductCycle ? " · " + a.deductCycle : ""}`
                 : "Cancelled"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Payroll Tab ─────────────────────────────────────────────────────────────

function PayrollTab({ theme }: { payroll?: unknown; theme: Theme }) {
  const { data: months = [], isLoading: loadingMonths } = trpc.payrollV2.getMyMonthsFromCookie.useQuery();
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const activeMonth = selectedMonth ?? months[0] ?? null;
  const monthIndex = months.indexOf(activeMonth ?? "");
  const { data: record, isLoading: loadingRecord } = trpc.payrollV2.getMyRecordFromCookie.useQuery(
    { month: activeMonth! },
    { enabled: !!activeMonth }
  );

  const prevMonth = monthIndex < months.length - 1 ? months[monthIndex + 1] : null;
  const nextMonth = monthIndex > 0 ? months[monthIndex - 1] : null;

  function formatMonthLabel(m: string) {
    const [y, mo] = m.split("-");
    return new Date(parseInt(y), parseInt(mo) - 1).toLocaleString("en-US", { month: "long", year: "numeric" });
  }
  function fmtEGP(val: string | number | null | undefined): string {
    if (val === null || val === undefined || val === "") return "—";
    const n = typeof val === "number" ? val : parseFloat(val);
    return isNaN(n) ? "—" : `EGP ${n.toLocaleString("en-EG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  }
  function fmtNum(val: string | number | null | undefined, suffix = ""): string {
    if (val === null || val === undefined || val === "") return "—";
    const n = typeof val === "number" ? val : parseFloat(val as string);
    if (isNaN(n)) return "—";
    return n > 0 ? `${n.toLocaleString("en-EG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}${suffix}` : "—";
  }

  if (loadingMonths) {
    return <div className="space-y-3">{[1,2,3].map(i => <div key={i} className="h-24 rounded-xl animate-pulse" style={{ background: theme.cardBg }} />)}</div>;
  }

  if (months.length === 0) {
    return (
      <EmptyState
        icon={<CreditCard className="w-8 h-8" style={{ color: theme.textFaint }} />}
        title="No payroll records yet"
        subtitle="Your salary details will appear here once processed by HR."
        theme={theme}
      />
    );
  }

  const r = record as {
    month: string;
    crdts: string | null;
    alias: string | null;
    baseSalary: string | null;
    workingHours: string | null;
    ot1x5Hours: string | null;
    ot1x5Pay: string | null;
    ot2xHours: string | null;
    ot2xPay: string | null;
    ot3xHours: string | null;
    ot3xPay: string | null;
    coachingBonus: string | null;
    commissionEgp: string | null;
    qualityDeductions: string | null;
    attendanceDeductions: string | null;
    totalDeductions: string | null;
    netPay: string | null;
    qualityDetail: string | null;
    attendanceDetail: string | null;
    paymentStatus: string | null;
    paymentDate: number | null;
    notes?: string | null;
    adjustments?: Array<{ type: "bonus" | "deduction"; label: string; amount: string | number }>;
  } | null | undefined;

  return (
    <div className="space-y-4">
      {/* Inline help message */}
      <div className="rounded-xl p-4 flex gap-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <CreditCard className="w-5 h-5 mt-0.5 flex-shrink-0" style={{ color: BRAND }} />
        <div>
          <p className="text-sm font-semibold mb-0.5" style={{ color: theme.text }}>Your Payroll</p>
          <p className="text-xs leading-relaxed" style={{ color: theme.textFaint }}>This tab shows your monthly salary breakdown — base pay, overtime (1.5×, 2×, 3×), commissions, and any deductions. Use the arrows to browse previous months. Payment status shows whether your salary has been processed.</p>
        </div>
      </div>
      {/* Month selector + Download */}
      <div className="flex items-center gap-3">
        <button disabled={!prevMonth} onClick={() => setSelectedMonth(prevMonth!)}
          className="h-8 w-8 rounded-lg flex items-center justify-center transition-colors disabled:opacity-30 text-lg"
          style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>&#8249;</button>
        <span className="text-base font-semibold min-w-[160px] text-center" style={{ color: theme.text }}>
          {activeMonth ? formatMonthLabel(activeMonth) : "—"}
        </span>
        <button disabled={!nextMonth} onClick={() => setSelectedMonth(nextMonth!)}
          className="h-8 w-8 rounded-lg flex items-center justify-center transition-colors disabled:opacity-30 text-lg"
          style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>&#8250;</button>
        {r && (
          <button
            onClick={() => {
              const win = window.open("", "_blank");
              if (!win) return;
              const escHtml = (s: string) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
              win.document.write(`<!DOCTYPE html><html><head><title>Payslip - ${escHtml(formatMonthLabel(activeMonth ?? ""))}</title>
              <style>body{font-family:sans-serif;max-width:600px;margin:40px auto;color:#111}h1{font-size:22px;margin-bottom:4px}h2{font-size:14px;font-weight:500;color:#666;margin-bottom:24px}.row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #f0f0f0}.row.total{font-weight:700;font-size:16px;border-top:2px solid #111;border-bottom:none;padding-top:12px;margin-top:8px}.label{color:#555}.logo{font-weight:800;font-size:18px;color:#c84b31;margin-bottom:2px}@media print{button{display:none}}</style>
              </head><body>
              <div class="logo">Tanis Connect</div>
              <h1>${escHtml(formatMonthLabel(activeMonth ?? ""))} Payslip</h1>
              <h2>${escHtml(String(r.alias ?? r.crdts ?? ""))}</h2>
              <div class="row"><span class="label">Base Salary</span><span>${fmtEGP(r.baseSalary)}</span></div>
              <div class="row"><span class="label">Working Hours</span><span>${fmtNum(r.workingHours, "h")}</span></div>
              ${parseFloat(String(r.ot1x5Pay ?? 0)) > 0 ? `<div class="row"><span class="label">OT 1.5x Pay</span><span>${fmtEGP(r.ot1x5Pay)}</span></div>` : ""}
              ${parseFloat(String(r.ot2xPay ?? 0)) > 0 ? `<div class="row"><span class="label">OT 2x Pay</span><span>${fmtEGP(r.ot2xPay)}</span></div>` : ""}
              ${parseFloat(String(r.ot3xPay ?? 0)) > 0 ? `<div class="row"><span class="label">OT 3x Pay</span><span>${fmtEGP(r.ot3xPay)}</span></div>` : ""}
              ${parseFloat(String(r.coachingBonus ?? 0)) > 0 ? `<div class="row"><span class="label">Coaching Bonus</span><span>${fmtEGP(r.coachingBonus)}</span></div>` : ""}
              ${parseFloat(String(r.commissionEgp ?? 0)) > 0 ? `<div class="row"><span class="label">Commission</span><span>${fmtEGP(r.commissionEgp)}</span></div>` : ""}
              ${parseFloat(String(r.totalDeductions ?? 0)) > 0 ? `<div class="row"><span class="label" style="color:#ef4444">Total Deductions</span><span style="color:#ef4444">- ${fmtEGP(r.totalDeductions)}</span></div>` : ""}
              <div class="row total"><span>Net Pay</span><span>${fmtEGP(r.netPay)}</span></div>
              ${((r.adjustments ?? []) as Array<{ type: string; label?: string; amount: string | number }>).map(a => `<div class="row"><span class="label">${a.type === "deduction" ? "Other deduction" : "Other bonus"}${a.label ? ` — ${escHtml(String(a.label))}` : ""}</span><span>${a.type === "deduction" ? "- " : "+ "}${fmtEGP(String(a.amount))}</span></div>`).join("")}
              ${(parseFloat(String(r.commissionEgp ?? 0)) > 0 || (r.adjustments ?? []).length > 0) ? `<div class="row total"><span>Final Total</span><span>${fmtEGP(String(finalPay(r, (r.adjustments ?? []) as Array<{ type: string; amount: string | number }>).toFixed(2)))}</span></div>` : ""}
              <p style="margin-top:32px;font-size:11px;color:#999">Generated by Tanis Hub · ${new Date().toLocaleDateString("en-EG")} · This document is for informational purposes only.</p>
              <div style="text-align:center;margin-top:24px" class="no-print"><button onclick="window.print()" style="padding:8px 24px;font-size:14px;border-radius:8px;border:1px solid #ccc;cursor:pointer;background:#f5f5f5">Print / Save PDF</button></div>
              <style>@media print{.no-print{display:none!important}}</style>
              </body></html>`);
              win.document.close();
            }}
            className="ml-auto h-8 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors"
            style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>
            <Download className="w-3.5 h-3.5" /> PDF
          </button>
        )}
      </div>

      {loadingRecord ? (
        <div className="h-48 rounded-xl animate-pulse" style={{ background: theme.cardBg }} />
      ) : !r ? (
        <EmptyState icon={<CreditCard className="w-8 h-8" style={{ color: theme.textFaint }} />}
          title="No record for this month" subtitle="Your payroll for this period has not been uploaded yet." theme={theme} />
      ) : (
        <div className="space-y-3">
          {/* Status badge */}
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium" style={{ color: theme.textMuted }}>{formatMonthLabel(r.month)}</p>
            <span className="text-xs font-semibold px-3 py-1 rounded-full" style={{
              background: r.paymentStatus === "paid" ? "oklch(0.45 0.15 142 / 0.2)" : "oklch(0.65 0.18 55 / 0.2)",
              color: r.paymentStatus === "paid" ? "oklch(0.65 0.15 142)" : "oklch(0.75 0.18 55)",
            }}>{r.paymentStatus === "paid" ? "✓ Paid" : (parseFloat(String((r as { amountPaid?: string | null }).amountPaid ?? 0)) > 0 ? "◐ Part-paid" : "⏳ Pending")}</span>
          </div>
          {/* Batch 10 (FIN-23): what has actually been paid so far, and what is still due. */}
          {(() => {
            const paidSoFar = parseFloat(String((r as { amountPaid?: string | null }).amountPaid ?? 0)) || 0;
            if (paidSoFar <= 0) return null;
            const total = finalPay(r, ((r as { adjustments?: Array<{ type: string; amount: string | number }> }).adjustments ?? []));
            const remaining = Math.max(0, Math.round((total - paidSoFar) * 100) / 100);
            const paidAt = (r as { paidAt?: number | null }).paidAt;
            return (
              <div className="rounded-xl px-4 py-3 grid grid-cols-3 gap-2 text-xs" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
                <div><p style={{ color: theme.textFaint }}>Paid so far</p><p className="font-semibold text-sm" style={{ color: theme.text }}>{fmtEGP(String(paidSoFar.toFixed(2)))}</p></div>
                <div><p style={{ color: theme.textFaint }}>Remaining</p><p className="font-semibold text-sm" style={{ color: remaining > 0 ? "oklch(0.75 0.18 55)" : theme.text }}>{fmtEGP(String(remaining.toFixed(2)))}</p></div>
                <div><p style={{ color: theme.textFaint }}>Last paid on</p><p className="font-semibold text-sm" style={{ color: theme.text }}>{paidAt ? new Date(paidAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Cairo" }) : "—"}</p></div>
              </div>
            );
          })()}

          {/* Earnings */}
          <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
            <div className="px-4 py-3" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>Earnings</p>
            </div>
            <div className="divide-y" style={{ borderColor: theme.cardBorder }}>
              {([
                { label: "Base Salary", value: fmtEGP(r.baseSalary) },
                { label: "Working Hours", value: fmtHM(r.workingHours) },
                ...(r.ot1x5Hours && parseFloat(String(r.ot1x5Hours)) > 0 ? [
                  { label: "OT 1.5× Hours", value: fmtHM(r.ot1x5Hours) },
                  { label: "OT 1.5× Pay", value: fmtEGP(r.ot1x5Pay) },
                ] : []),
                ...(r.ot2xHours && parseFloat(String(r.ot2xHours)) > 0 ? [
                  { label: "OT 2× Hours", value: fmtHM(r.ot2xHours) },
                  { label: "OT 2× Pay", value: fmtEGP(r.ot2xPay) },
                ] : []),
                ...(r.ot3xHours && parseFloat(String(r.ot3xHours)) > 0 ? [
                  { label: "OT 3× Hours", value: fmtHM(r.ot3xHours) },
                  { label: "OT 3× Pay", value: fmtEGP(r.ot3xPay) },
                ] : []),
                ...(r.coachingBonus && parseFloat(String(r.coachingBonus)) > 0
                  ? [{ label: "Coaching Bonus", value: fmtEGP(r.coachingBonus) }] : []),
                { label: "Commission", value: fmtEGP(r.commissionEgp) },
              ] as Array<{ label: string; value: string }>).map(({ label, value }) => (
                <div key={label} className="flex items-center justify-between px-4 py-3">
                  <p className="text-sm" style={{ color: theme.textMuted }}>{label}</p>
                  <p className="text-sm font-medium" style={{ color: theme.text }}>{value}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Deductions */}
          <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
            <div className="px-4 py-3" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>Deductions</p>
            </div>
            <div className="divide-y" style={{ borderColor: theme.cardBorder }}>
              {([
                { label: "Quality Deductions", value: fmtEGP(r.qualityDeductions), detail: r.qualityDetail, bold: false },
                { label: "Attendance Deductions", value: fmtEGP(r.attendanceDeductions), detail: r.attendanceDetail, bold: false },
                { label: "Total Deductions", value: fmtEGP(r.totalDeductions), detail: null, bold: true },
              ] as Array<{ label: string; value: string; detail: string | null; bold: boolean }>).map(({ label, value, detail, bold }) => (
                <div key={label} className="px-4 py-3">
                  <div className="flex items-center justify-between">
                    <p className={`text-sm ${bold ? "font-semibold" : ""}`} style={{ color: bold ? "#ef4444" : theme.textMuted }}>{label}</p>
                    <p className={`text-sm ${bold ? "font-semibold" : "font-medium"}`} style={{ color: bold ? "#ef4444" : theme.text }}>{value !== "—" ? `- ${value}` : "—"}</p>
                  </div>
                  {detail && <p className="text-xs mt-1 leading-relaxed" style={{ color: theme.textFaint }}>{detail}</p>}
                </div>
              ))}
            </div>
          </div>

          {/* Net Pay + Adjustments + Commission + Final Total */}
          {(() => {
            const nv = (v: string | null | undefined) => v != null ? parseFloat(String(v)) || 0 : 0;
            // Same numbers the admin sees: STORED net pay (falls back to the formula only if missing),
            // and the final total from the shared finalPay() — never a second, screen-local formula.
            const netPay = r.netPay != null && r.netPay !== "" ? nv(r.netPay) : calcNet(r);
            const commission = nv(r.commissionEgp);
            const adj = (r.adjustments ?? []) as Array<{ type: "bonus" | "deduction"; label: string; amount: string | number }>;
            const adjBonuses = adj.filter(a => a.type === "bonus");
            const adjDeductions = adj.filter(a => a.type === "deduction");
            const finalTotal = finalPay(r, adj);
            const hasExtras = commission > 0 || adj.length > 0;
            return (
              <div className="space-y-2">
                {/* Net Pay box */}
                <div className="rounded-xl px-5 py-3 flex items-center justify-between" style={{ background: "oklch(0.32 0.18 28 / 0.08)", border: "1px solid oklch(0.32 0.18 28 / 0.18)" }}>
                  <p className="text-sm font-medium" style={{ color: theme.textMuted }}>Net Pay</p>
                  <p className="text-lg font-bold" style={{ color: theme.text }}>{fmtEGP(String(netPay.toFixed(2)))}</p>
                </div>
                {/* Manual adjustments — bonuses (added) and deductions (subtracted) */}
                {adjBonuses.length > 0 && (
                  <p className="text-xs font-semibold uppercase tracking-wider pt-1" style={{ color: theme.textFaint }}>Other Bonuses</p>
                )}
                {adjBonuses.map((a, i) => (
                  <div key={`b${i}`} className="rounded-xl px-5 py-3 flex items-center justify-between" style={{ background: "oklch(0.55 0.18 145 / 0.06)", border: "1px solid oklch(0.55 0.18 145 / 0.2)" }}>
                    <p className="text-sm font-medium" style={{ color: theme.textMuted }}>{a.label || "Bonus"}</p>
                    <p className="text-sm font-semibold" style={{ color: "oklch(0.55 0.18 145)" }}>+ {fmtEGP(String(nv(String(a.amount)).toFixed(2)))}</p>
                  </div>
                ))}
                {adjDeductions.length > 0 && (
                  <p className="text-xs font-semibold uppercase tracking-wider pt-1" style={{ color: theme.textFaint }}>Other Deductions</p>
                )}
                {adjDeductions.map((a, i) => (
                  <div key={`d${i}`} className="rounded-xl px-5 py-3 flex items-center justify-between" style={{ background: "oklch(0.55 0.18 28 / 0.06)", border: "1px solid oklch(0.55 0.18 28 / 0.2)" }}>
                    <p className="text-sm font-medium" style={{ color: theme.textMuted }}>{a.label || "Deduction"}</p>
                    <p className="text-sm font-semibold" style={{ color: "#ef4444" }}>- {fmtEGP(String(nv(String(a.amount)).toFixed(2)))}</p>
                  </div>
                ))}
                {/* Commission box — only shown if commission was uploaded */}
                {commission > 0 && (
                  <div className="rounded-xl px-5 py-3 flex items-center justify-between" style={{ background: "oklch(0.55 0.18 145 / 0.08)", border: "1px solid oklch(0.55 0.18 145 / 0.25)" }}>
                    <p className="text-sm font-medium" style={{ color: theme.textMuted }}>Commission (Month performance)</p>
                    <p className="text-lg font-bold" style={{ color: "oklch(0.55 0.18 145)" }}>{fmtEGP(String(commission.toFixed(2)))}</p>
                  </div>
                )}
                {/* Final Total — shown when there's commission or any adjustment; otherwise Net Pay above is the final figure */}
                {hasExtras && (
                  <div className="rounded-xl px-5 py-4 flex items-center justify-between" style={{ background: "oklch(0.32 0.18 28 / 0.12)", border: "1px solid oklch(0.32 0.18 28 / 0.25)" }}>
                    <p className="font-semibold" style={{ color: theme.text }}>Final Total</p>
                    <p className="text-xl font-bold" style={{ color: BRAND_LIGHT }}>{fmtEGP(String(finalTotal.toFixed(2)))}</p>
                  </div>
                )}
              </div>
            );
          })()}

          {r.paymentDate && (
            <p className="text-xs text-center" style={{ color: theme.textFaint }}>
              Payment date: {new Date(r.paymentDate).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Request Center Tab ───────────────────────────────────────────────────────

const REQUEST_TYPE_LABELS: Record<string, string> = {
  leave: "Leave",
  paid_leave: "Paid Leave",
  salary: "Salary Inquiry",
  schedule: "Schedule Change",
  complaint: "General Complaint",
  resignation: "Resignation",
  day_off: "Unpaid Day Off",
  sick_note: "Sick Note",
  hr_letter: "HR Letter",
  late_arrival: "Late Arrival",
  early_departure: "Early Departure",
  other: "Other",
};
const DATE_REQUIRED_TYPES = ["leave", "paid_leave", "day_off", "sick_note", "resignation", "late_arrival", "early_departure"];
const MULTI_DATE_TYPES = ["leave", "paid_leave", "day_off", "sick_note"];
/** Attendance exceptions — reported after the fact, no advance notice, with scheduled vs actual time. */
const ATTENDANCE_TYPES = ["late_arrival", "early_departure"];

function getStatusStyle(status: string, theme: Theme) {
  const map: Record<string, string> = {
    pending: theme.badgePending,
    in_progress: theme.badgeInProgress,
    resolved: theme.badgeResolved,
    rejected: theme.badgeRejected,
  };
  return map[status] ?? map.pending;
}

function getStatusLabel(status: string) {
  const map: Record<string, string> = {
    pending: "Pending",
    in_progress: "In Progress",
    resolved: "Resolved",
    rejected: "Rejected",
  };
  return map[status] ?? "Pending";
}

function getMinDateStr(type?: string) {
  const d = new Date();
  // Unpaid day off can be any day from today; attendance exceptions and SICK
  // NOTES are reported after the fact (the 14-day rule made sick notes
  // impossible to file for today — the server never required it for them).
  if (type === "day_off") return localDateStr(d);
  if (type === "sick_note") return "2020-01-01";
  // Batch 66 (owner decision 10 Dec 2026): lateness can be reported after the fact, up to 14 days back.
  if (type === "late_arrival" || type === "early_departure") { d.setDate(d.getDate() - RETRO_DAYS); return localDateStr(d); }
  d.setDate(d.getDate() + 14);
  return localDateStr(d);
}
/** YYYY-MM-DD in the AGENT'S local time — toISOString() is UTC and lags Cairo by 2-3h after midnight. */
/** Latest day that can be picked; only attendance requests have one (14 days ahead). */
function getMaxDateStr(type?: string) {
  if (type !== "late_arrival" && type !== "early_departure") return undefined;
  const d = new Date(); d.setDate(d.getDate() + AHEAD_DAYS); return localDateStr(d);
}
function localDateStr(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Batch 63 (owner decisions 7 Dec 2026): overtime is asked for here by the employee and decided by their team lead.
 * An approval is not money: pay is prepared separately.
 */
function OvertimeRequestSection({ theme }: { theme: Theme }) {
  const utils = trpc.useUtils();
  const { data } = trpc.overtimeRequests.myList.useQuery(undefined, { retry: false });
  const [open, setOpen] = useState(false);
  const [workDate, setWorkDate] = useState("");
  const [reason, setReason] = useState("");
  const ask = trpc.overtimeRequests.request.useMutation({
    onSuccess: (out) => {
      void utils.overtimeRequests.myList.invalidate(); setOpen(false); setWorkDate(""); setReason("");
      toast.success("Overtime request sent for approval.");
      for (const w of out.warnings) toast.warning(w, { duration: Infinity, closeButton: true });
    },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const cancel = trpc.overtimeRequests.cancelMine.useMutation({
    onSuccess: () => { void utils.overtimeRequests.myList.invalidate(); toast.success("Request cancelled."); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  if (!data || !data.ready) return null; // not switched on yet: nothing to show
  const box = { background: theme.inputBg, border: `1px solid ${theme.inputBorder}`, color: theme.text };
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(workDate) && reason.trim().length >= 3;
  const colour: Record<string, string> = { pending: "#d97706", approved: "#059669", rejected: "#dc2626", cancelled: theme.textFaint };
  const dayName = (d: string) => DAY_NAMES_FULL[new Date(`${d}T00:00:00Z`).getUTCDay()] ?? "";
  return (
    <div className="rounded-2xl p-5 space-y-3" style={{ background: theme.surface, border: `1px solid ${theme.cardBorder}`, borderLeft: `4px solid ${requestColor("overtime").hex}` }} data-testid="overtime-request-section">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold" style={{ color: theme.text }}>Overtime — work on your day off</p>
          <p className="text-xs" style={{ color: theme.textFaint }}>Overtime means working on one of your days off. Choose the day off you want to work; your team lead or manager approves or refuses. Once approved, that day becomes a working day on your Operation Plan. An approval is not a payment — pay is prepared separately.</p>
        </div>
        {!open && <Button onClick={() => setOpen(true)} className="text-white text-xs h-8 flex-shrink-0" style={{ background: BRAND }}>+ Ask for overtime</Button>}
      </div>
      {open && (
        <div className="rounded-xl p-4 space-y-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Which day off do you want to work?</Label>
            <input aria-label="Overtime day" type="date" className="w-full h-9 rounded-md px-2 text-sm" style={box} value={workDate} onChange={e => setWorkDate(e.target.value)} />
            {workDate && <p className="text-xs" style={{ color: theme.textFaint }}>{dayName(workDate)} — it must be one of your days off.</p>}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Why</Label>
            <textarea aria-label="Overtime reason" maxLength={500} className="w-full min-h-[70px] rounded-md p-2 text-sm" style={box} value={reason} onChange={e => setReason(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <Button disabled={!ok || ask.isPending} onClick={() => ask.mutate({ workDate, reason: reason.trim() })} className="text-white text-xs h-8" style={{ background: BRAND }}>{ask.isPending ? "Sending…" : "Send request"}</Button>
            <Button variant="outline" className="text-xs h-8" onClick={() => setOpen(false)}>Close</Button>
          </div>
        </div>
      )}
      {data.rows.length > 0 && (
        <div className="space-y-2">
          {data.rows.slice(0, 12).map(r => (
            <div key={r.id} className="rounded-xl px-4 py-2.5 flex items-start justify-between gap-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
              <div className="min-w-0">
                <p className="text-sm" style={{ color: theme.text }}>{dayName(r.workDate)} {r.workDate} <span className="text-xs font-semibold capitalize" style={{ color: colour[r.status] ?? theme.textMuted }}>· {r.status}</span></p>
                <p className="text-xs" style={{ color: theme.textFaint }}>{r.reason}</p>
                {r.status !== "pending" && r.decidedByName && <p className="text-xs" style={{ color: theme.textMuted }}>By {r.decidedByName}{r.decisionNote ? ` — ${r.decisionNote}` : ""}</p>}
              </div>
              {r.status === "pending" && <Button size="sm" variant="outline" className="text-xs h-7 flex-shrink-0" disabled={cancel.isPending} onClick={() => cancel.mutate({ id: r.id })}>Cancel</Button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ScheduleSwapSection({ theme }: { theme: Theme }) {
  const utils = trpc.useUtils();
  const { data: myProfile } = trpc.workforce.getMyProfile.useQuery();
  const myCode = (myProfile as { traineeCode?: string } | null)?.traineeCode ?? "";
  const myOff1 = (myProfile as { offDay1?: number | null } | null)?.offDay1 ?? null;
  const myOff2 = (myProfile as { offDay2?: number | null } | null)?.offDay2 ?? null;

  const { data: mine = [] } = trpc.scheduleChange.listMine.useQuery();
  const { data: colleagues = [] } = trpc.scheduleChange.listColleagues.useQuery();

  const requestMut = trpc.scheduleChange.request.useMutation({
    onSuccess: () => { utils.scheduleChange.listMine.invalidate(); toast.success("Swap request sent — waiting for your colleague to approve."); setShowForm(false); resetForm(); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const peerMut = trpc.scheduleChange.peerApprove.useMutation({
    onSuccess: (_d, vars) => { utils.scheduleChange.listMine.invalidate(); toast.success(vars.approve ? "Approved — sent to admin for final approval." : "Declined."); },
    onError: (e) => toast.error(getErrorMessage(e)),
  });

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ targetCode: "", myNewOff1: "", myNewOff2: "", theirNewOff1: "", theirNewOff2: "", message: "" });
  function resetForm() { setForm({ targetCode: "", myNewOff1: "", myNewOff2: "", theirNewOff1: "", theirNewOff2: "", message: "" }); }

  type ScRow = { id: number; requesterCode: string; targetCode: string; status: string; requesterNewOff1: number | null; requesterNewOff2: number | null; targetNewOff1: number | null; targetNewOff2: number | null; message: string | null };
  type Colleague = { traineeCode: string; name: string; alias: string; offDay1: number | null; offDay2: number | null };
  const rows = mine as ScRow[];
  const cols = colleagues as Colleague[];
  const incoming = rows.filter(r => r.targetCode === myCode && r.status === "pending_peer");
  const outgoing = rows.filter(r => r.requesterCode === myCode);

  const dayLabel = (d: number | null | undefined) => (d == null ? "—" : DAY_NAMES_FULL[d]);
  const statusLabel: Record<string, string> = { pending_peer: "Waiting on colleague", pending_manager: "Waiting on admin", approved: "Approved", rejected: "Declined", reverted: "Week over — reverted" };
  const selected = cols.find(c => c.traineeCode === form.targetCode);
  const inputStyle = { background: theme.inputBg, border: `1px solid ${theme.inputBorder}`, color: theme.text };
  const DAYS = [0, 1, 2, 3, 4, 5, 6];

  function submit() {
    if (!form.targetCode) { toast.error("Pick a colleague to swap with"); return; }
    const toNum = (v: string) => (v === "" ? undefined : parseInt(v, 10));
    requestMut.mutate({
      targetCode: form.targetCode,
      requesterNewOff1: toNum(form.myNewOff1),
      requesterNewOff2: toNum(form.myNewOff2),
      targetNewOff1: toNum(form.theirNewOff1),
      targetNewOff2: toNum(form.theirNewOff2),
      message: form.message.trim() || undefined,
    });
  }

  const daySelect = (label: string, val: string, set: (v: string) => void) => (
    <div className="space-y-1.5">
      <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>{label}</Label>
      <Select value={val} onValueChange={set}>
        <SelectTrigger style={inputStyle}><SelectValue placeholder="Day..." /></SelectTrigger>
        <SelectContent>{DAYS.map(d => <SelectItem key={d} value={String(d)}>{DAY_NAMES_FULL[d]}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="space-y-4">
      {incoming.length > 0 && (
        <div className="rounded-2xl p-5 space-y-3" style={{ background: theme.surface, border: `1px solid ${BRAND}` }}>
          <p className="text-sm font-semibold" style={{ color: theme.text }}>Swap requests for you ({incoming.length})</p>
          {incoming.map(r => (
            <div key={r.id} className="rounded-xl p-4 space-y-2" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
              <p className="text-sm" style={{ color: theme.text }}><span className="font-semibold">{r.requesterCode}</span> wants to swap off-days with you.</p>
              <div className="grid grid-cols-2 gap-2 text-xs" style={{ color: theme.textMuted }}>
                <div><p className="font-medium" style={{ color: theme.text }}>Their new off days</p><p>{dayLabel(r.requesterNewOff1)} · {dayLabel(r.requesterNewOff2)}</p></div>
                <div><p className="font-medium" style={{ color: theme.text }}>Your new off days</p><p>{dayLabel(r.targetNewOff1)} · {dayLabel(r.targetNewOff2)}</p></div>
              </div>
              {r.message && <p className="text-xs italic" style={{ color: theme.textFaint }}>&ldquo;{r.message}&rdquo;</p>}
              <div className="flex gap-2 pt-1">
                <Button size="sm" disabled={peerMut.isPending} onClick={() => peerMut.mutate({ id: r.id, approve: true })} className="text-white text-xs h-8" style={{ background: BRAND }}>Approve</Button>
                <Button size="sm" variant="outline" disabled={peerMut.isPending} onClick={() => peerMut.mutate({ id: r.id, approve: false })} className="text-xs h-8">Decline</Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-2xl p-5" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold" style={{ color: theme.text }}>Schedule Swap</p>
            <p className="text-xs" style={{ color: theme.textFaint }}>Your current off days: {dayLabel(myOff1)} · {dayLabel(myOff2)}</p>
          </div>
          {!showForm && <Button size="sm" onClick={() => setShowForm(true)} className="text-white text-xs" style={{ background: BRAND }}>+ Request swap</Button>}
        </div>

        {showForm && (
          <div className="space-y-4 mt-4">
            <div className="space-y-1.5">
              <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Swap with</Label>
              <Select value={form.targetCode} onValueChange={(v) => setForm(f => ({ ...f, targetCode: v }))}>
                <SelectTrigger style={inputStyle}><SelectValue placeholder="Pick a colleague..." /></SelectTrigger>
                <SelectContent>{cols.map(c => <SelectItem key={c.traineeCode} value={c.traineeCode}>{c.name}{c.alias ? ` (${c.alias})` : ""}</SelectItem>)}</SelectContent>
              </Select>
              {selected && <p className="text-xs" style={{ color: theme.textFaint }}>{selected.name}&apos;s current off days: {dayLabel(selected.offDay1)} · {dayLabel(selected.offDay2)}</p>}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {daySelect("My new off day 1", form.myNewOff1, (v) => setForm(f => ({ ...f, myNewOff1: v })))}
              {daySelect("My new off day 2", form.myNewOff2, (v) => setForm(f => ({ ...f, myNewOff2: v })))}
              {daySelect("Their new off day 1", form.theirNewOff1, (v) => setForm(f => ({ ...f, theirNewOff1: v })))}
              {daySelect("Their new off day 2", form.theirNewOff2, (v) => setForm(f => ({ ...f, theirNewOff2: v })))}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Note (optional)</Label>
              <Textarea value={form.message} onChange={(e) => setForm(f => ({ ...f, message: e.target.value }))} placeholder="Reason for the swap..." style={inputStyle} rows={2} className="resize-none" />
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={requestMut.isPending} onClick={submit} className="text-white text-xs" style={{ background: BRAND }}>Send to colleague</Button>
              <Button size="sm" variant="outline" onClick={() => { setShowForm(false); resetForm(); }} className="text-xs">Cancel</Button>
            </div>
            <p className="text-[11px]" style={{ color: theme.textFaint }}>Your colleague approves first; only then does it go to admin for final approval.</p>
          </div>
        )}

        {outgoing.length > 0 && (
          <div className="mt-4 space-y-2">
            <p className="text-xs uppercase tracking-wider font-semibold" style={{ color: theme.textFaint }}>My swap requests</p>
            {outgoing.map(r => (
              <div key={r.id} className="flex items-center justify-between rounded-lg px-3 py-2 text-xs" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
                <span style={{ color: theme.text }}>With <span className="font-semibold">{r.targetCode}</span></span>
                <span style={{ color: theme.textMuted }}>{statusLabel[r.status] ?? r.status}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function RequestCenterTab({ candidateId: _candidateId, theme }: { candidateId: number; theme: Theme }) {
  const utils = trpc.useUtils();
  const { data: requests = [], isLoading } = trpc.requests.listMine.useQuery();
  const submitMutation = trpc.requests.submit.useMutation({
    onSuccess: () => {
      utils.requests.listMine.invalidate();
      toast.success("Request submitted successfully");
      resetForm();
      setShowForm(false);
    },
    onError: (e) => toast.error(getErrorMessage(e)),
  });
  const uploadMutation = trpc.requests.uploadAttachment.useMutation();
  // Batch 32: withdraw my resignation (undecided → withdrawn now; approved → sent to HR).
  const [withdrawAskId, setWithdrawAskId] = useState<number | null>(null);
  const withdrawResignation = trpc.requests.withdrawResignation.useMutation({
    onSuccess: (out) => { utils.requests.listMine.invalidate(); setWithdrawAskId(null); toast.success(out.message); },
    onError: (e) => { setWithdrawAskId(null); toast.error(getErrorMessage(e)); },
  });

  const [showForm, setShowForm] = useState(false);
   const [form, setForm] = useState({
    type: "",
    subject: "",
    message: "",
    requestedDate: "",
    requestedDates: [] as string[],
    attachmentUrl: "",
    attachmentName: "",
    hrLetterPurpose: "",
    hrLetterLanguage: "" as "arabic" | "english" | "",
    scheduledTime: "",
    actualTime: "",
  });
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const needsDate = DATE_REQUIRED_TYPES.includes(form.type);
  const isMultiDate = MULTI_DATE_TYPES.includes(form.type);
  const isHrLetter = form.type === "hr_letter";
  const isAttendance = ATTENDANCE_TYPES.includes(form.type);
  function resetForm() {
    setForm({ type: "", subject: "", message: "", requestedDate: "", requestedDates: [], attachmentUrl: "", attachmentName: "", hrLetterPurpose: "", hrLetterLanguage: "", scheduledTime: "", actualTime: "" });
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) { toast.error("File too large (max 16MB)"); return; }
    setUploading(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const result = await uploadMutation.mutateAsync({
        fileBase64: base64,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
      });
      setForm((f) => ({ ...f, attachmentUrl: result.url, attachmentName: file.name }));
      toast.success("File uploaded");
    } catch (e: unknown) {
      toast.error(getErrorMessage(e, "Upload failed"));
    } finally {
      setUploading(false);
    }
  }

  function toggleDate(dateStr: string) {
    setForm((f) => {
      const exists = f.requestedDates.includes(dateStr);
      return {
        ...f,
        requestedDates: exists
          ? f.requestedDates.filter((d) => d !== dateStr)
          : [...f.requestedDates, dateStr].sort(),
      };
    });
  }

  function handleSubmit() {
    if (!form.type) { toast.error("Please select a request type"); return; }
    if (!form.subject.trim()) { toast.error("Please enter a subject"); return; }
    if (!form.message.trim()) { toast.error("Please describe your request"); return; }
    if (needsDate) {
      if (isMultiDate && form.requestedDates.length === 0) { toast.error("Please select at least one date"); return; }
      if (!isMultiDate && !form.requestedDate) { toast.error(isAttendance ? "Please select the date" : "Please select a date (minimum 2 weeks from today)"); return; }
    }
    if (isAttendance && (!form.scheduledTime || !form.actualTime)) { toast.error("Please enter the scheduled and actual time"); return; }
    if (isHrLetter) {
      if (!form.hrLetterPurpose.trim()) { toast.error("Please describe the purpose of the HR letter"); return; }
      if (!form.hrLetterLanguage) { toast.error("Please select the letter language"); return; }
    }
    submitMutation.mutate({
      type: form.type as "leave" | "paid_leave" | "salary" | "schedule" | "complaint" | "resignation" | "day_off" | "sick_note" | "hr_letter" | "late_arrival" | "early_departure" | "other",
      subject: form.subject.trim(),
      message: form.message.trim(),
      scheduledTime: isAttendance && form.scheduledTime ? form.scheduledTime : undefined,
      actualTime: isAttendance && form.actualTime ? form.actualTime : undefined,
      requestedDate: (!isMultiDate && form.requestedDate) ? new Date(form.requestedDate).getTime() : undefined,
      requestedDates: (isMultiDate && form.requestedDates.length > 0) ? form.requestedDates : undefined,
      attachmentUrl: form.attachmentUrl || undefined,
      hrLetterPurpose: isHrLetter ? form.hrLetterPurpose.trim() : undefined,
      hrLetterLanguage: isHrLetter && form.hrLetterLanguage ? form.hrLetterLanguage : undefined,
    });
  }

  const inputStyle = {
    background: theme.inputBg,
    border: `1px solid ${theme.inputBorder}`,
    color: theme.text,
  };

  return (
    <div className="space-y-6">
      {/* Inline help message */}
      <div className="rounded-xl p-4 flex gap-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <MessageSquare className="w-5 h-5 mt-0.5 flex-shrink-0" style={{ color: BRAND }} />
        <div>
          <p className="text-sm font-semibold mb-0.5" style={{ color: theme.text }}>Requests Center</p>
          <p className="text-xs leading-relaxed" style={{ color: theme.textFaint }}>Submit formal requests here — day off, paid leave, HR letter, schedule change, or resignation. Your team leader will review and respond. You can track the status of each request below.</p>
        </div>
      </div>
      <ScheduleSwapSection theme={theme} />
      <OvertimeRequestSection theme={theme} />

      <div className="flex items-center justify-between">
        <SectionTitle theme={theme}>My Requests</SectionTitle>
        {!showForm && (
          <Button onClick={() => setShowForm(true)} className="text-white text-sm" style={{ background: BRAND }}>
            + New Request
          </Button>
        )}
      </div>

      {showForm && (
        <div className="rounded-2xl p-6 space-y-5" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
          <div className="flex items-center justify-between">
            <p className="font-semibold" style={{ color: theme.text }}>Submit a Request</p>
            <button onClick={() => { setShowForm(false); resetForm(); }} style={{ color: theme.textFaint }}>
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Request Type</Label>
            <Select value={form.type} onValueChange={(v) => setForm((f) => ({ ...f, type: v, requestedDate: "", requestedDates: [] }))}>
              <SelectTrigger style={inputStyle}>
                <SelectValue placeholder="Select type..." />
              </SelectTrigger>
              <SelectContent>
                {(() => {
                      const leaveOpen = new Date().getMonth() >= 11;
                      return (
                        <>
                          <SelectItem value="paid_leave" disabled={!leaveOpen}>Paid Leave{!leaveOpen ? " (opens Dec 1)" : ""}</SelectItem>
                          <SelectItem value="day_off">Unpaid Day Off</SelectItem>
                        </>
                      );
                    })()}
                <SelectItem value="sick_note">Sick Note</SelectItem>
                <SelectItem value="late_arrival">Late Arrival</SelectItem>
                <SelectItem value="early_departure">Early Departure</SelectItem>
                <SelectItem value="resignation">Resignation</SelectItem>
                <SelectItem value="salary">Salary Inquiry</SelectItem>
                <SelectItem value="schedule">Schedule Change</SelectItem>
                <SelectItem value="hr_letter">HR Letter</SelectItem>
                <SelectItem value="complaint">General Complaint</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {needsDate && isMultiDate && (
            <div className="space-y-1.5">
              <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>
                Select Dates <span className="normal-case" style={{ color: theme.textFaint }}>{form.type === "day_off" ? "(any date — pick multiple)" : form.type === "sick_note" ? "(the days you were sick — pick multiple)" : "(min. 2 weeks from today — pick multiple)"}</span>
              </Label>
              <MultiDatePicker selectedDates={form.requestedDates} onToggle={toggleDate} minDate={getMinDateStr(form.type)} theme={theme} />
              {form.requestedDates.length > 0 && (
                <p className="text-xs" style={{ color: theme.textFaint }}>
                  {form.requestedDates.length} day{form.requestedDates.length > 1 ? "s" : ""} selected:{" "}
                  {form.requestedDates.map((d) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" })).join(", ")}
                </p>
              )}
            </div>
          )}

          {needsDate && !isMultiDate && (
            <div className="space-y-1.5">
              <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>
                {form.type === "resignation" ? "Last Working Day" : isAttendance ? "Date" : "Requested Date"}
                <span className="ml-1 normal-case" style={{ color: theme.textFaint }}>{isAttendance ? `(up to ${RETRO_DAYS} days back)` : form.type === "day_off" ? "(any date)" : "(min. 2 weeks from today)"}</span>
              </Label>
              <Input type="date" min={getMinDateStr(form.type)} max={getMaxDateStr(form.type)} value={form.requestedDate} onChange={(e) => setForm((f) => ({ ...f, requestedDate: e.target.value }))} style={inputStyle} />
            </div>
          )}

          {isAttendance && <p className="text-xs" style={{ color: theme.textFaint }}>If this is approved, the lateness is recorded as excused and is not counted against you.</p>}
          {isAttendance && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Scheduled {form.type === "late_arrival" ? "start" : "end"}</Label>
                <Input type="time" value={form.scheduledTime} onChange={(e) => setForm((f) => ({ ...f, scheduledTime: e.target.value }))} style={inputStyle} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Actual {form.type === "late_arrival" ? "arrival" : "departure"}</Label>
                <Input type="time" value={form.actualTime} onChange={(e) => setForm((f) => ({ ...f, actualTime: e.target.value }))} style={inputStyle} />
              </div>
            </div>
          )}

          {isHrLetter && (
            <>
              <div className="space-y-1.5">
                <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Purpose of HR Letter <span className="normal-case" style={{ color: theme.textFaint }}>(e.g. bank account, visa, embassy)</span></Label>
                <Input placeholder="Describe the purpose..." value={form.hrLetterPurpose} onChange={(e) => setForm((f) => ({ ...f, hrLetterPurpose: e.target.value }))} style={inputStyle} className="placeholder:text-gray-400" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Letter Language</Label>
                <Select value={form.hrLetterLanguage} onValueChange={(v) => setForm((f) => ({ ...f, hrLetterLanguage: v as "arabic" | "english" }))}>
                  <SelectTrigger style={inputStyle}>
                    <SelectValue placeholder="Select language..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="arabic">Arabic</SelectItem>
                    <SelectItem value="english">English</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Subject</Label>
            <Input placeholder="Brief summary of your request" value={form.subject} onChange={(e) => setForm((f) => ({ ...f, subject: e.target.value }))} style={inputStyle} className="placeholder:text-gray-400" />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Message</Label>
            <Textarea placeholder="Describe your request in detail..." rows={4} value={form.message} onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))} style={inputStyle} className="resize-none placeholder:text-gray-400" />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>
              Attachment <span className="normal-case" style={{ color: theme.textFaint }}>(optional — image or PDF, max 16MB)</span>
            </Label>
            <input ref={fileInputRef} type="file" className="hidden" onChange={handleFileSelect} />
            {form.attachmentUrl ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg" style={{ background: theme.inputBg, border: `1px solid ${theme.inputBorder}` }}>
                <Paperclip className="w-4 h-4 shrink-0" style={{ color: theme.textFaint }} />
                <span className="text-sm flex-1 truncate" style={{ color: theme.textMuted }}>{form.attachmentName}</span>
                <button onClick={() => setForm((f) => ({ ...f, attachmentUrl: "", attachmentName: "" }))} style={{ color: theme.textFaint }}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="flex items-center gap-2 px-3 py-2 rounded-lg w-full text-sm transition-all"
                style={{ background: theme.inputBg, border: `1px dashed ${theme.inputBorder}`, color: theme.textFaint }}
              >
                <Paperclip className="w-4 h-4" />
                {uploading ? "Uploading..." : "Attach a file"}
              </button>
            )}
          </div>

          <div className="flex gap-2 justify-end pt-1">
            <Button
              variant="outline"
              onClick={() => { setShowForm(false); resetForm(); }}
              style={{ borderColor: theme.surfaceBorder, color: theme.textMuted, background: "transparent" }}
            >
              Cancel
            </Button>
            <Button onClick={handleSubmit} disabled={submitMutation.isPending || uploading} className="text-white" style={{ background: BRAND }}>
              {submitMutation.isPending ? "Submitting..." : "Submit Request"}
            </Button>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="py-12 text-center text-sm" style={{ color: theme.textFaint }}>Loading requests...</div>
      ) : (requests as RequestItem[]).length === 0 ? (
        <EmptyState
          icon={<MessageSquare className="w-8 h-8" style={{ color: theme.textFaint }} />}
          title="No requests yet"
          subtitle="Use the button above to submit a request to the admin team."
          theme={theme}
        />
      ) : (
        <div className="space-y-3">
          {(requests as RequestItem[]).map((req) => {
            const dates: string[] = req.requestedDates ? (() => { try { return JSON.parse(req.requestedDates); } catch { return []; } })() : [];
            return (
              <div key={req.id} className="rounded-xl p-5" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-sm truncate" style={{ color: theme.text }}>{req.subject}</p>
                    <p className="text-xs mt-0.5" style={{ color: theme.textFaint }}>
                      <span className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle" style={{ background: requestColor(req.type).hex }} aria-hidden />
                      <span className="font-medium" style={{ color: requestColor(req.type).hex }}>{REQUEST_TYPE_LABELS[req.type] ?? req.type}</span> ·{" "}
                      {new Date(req.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </p>
                  </div>
                  <span className={`text-xs font-medium px-2.5 py-1 rounded-full shrink-0 ${getStatusStyle(req.status, theme)}`}>
                    {getStatusLabel(req.status)}
                  </span>
                </div>
                <p className="text-sm whitespace-pre-wrap" style={{ color: theme.textMuted }}>{req.message}</p>
                {dates.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {dates.map((d) => (
                      <span key={d} className="text-xs px-2 py-0.5 rounded-full" style={{ background: theme.surface, color: theme.textMuted }}>
                        {new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                      </span>
                    ))}
                  </div>
                )}
                {req.attachmentUrl && (
                  <a href={req.attachmentUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1.5 text-xs transition-colors" style={{ color: theme.textFaint }}>
                    <Paperclip className="w-3.5 h-3.5" />
                    View attachment
                  </a>
                )}
                {req.adminReply && (
                  <div className="mt-3 pt-3" style={{ borderTop: `1px solid ${theme.surfaceBorder}` }}>
                    <p className="text-xs font-semibold mb-1" style={{ color: theme.textFaint }}>Admin Reply</p>
                    <p className="text-sm whitespace-pre-wrap rounded-lg px-3 py-2" style={{ color: theme.textMuted, background: theme.surface }}>
                      {req.adminReply}
                    </p>
                  </div>
                )}
                {req.type === "resignation" && req.status !== "rejected" && !String(req.adminReply ?? "").includes("Resignation withdrawn on") && (
                  <div className="mt-3 pt-3 flex flex-wrap items-center gap-2" style={{ borderTop: `1px solid ${theme.surfaceBorder}` }}>
                    {withdrawAskId === req.id ? (
                      <>
                        <span className="text-xs" style={{ color: theme.textMuted }}>
                          {req.status === "resolved" ? "Ask HR to withdraw your resignation?" : "Withdraw this resignation request?"}
                        </span>
                        <button
                          type="button"
                          disabled={withdrawResignation.isPending}
                          onClick={() => withdrawResignation.mutate({ requestId: req.id })}
                          className="text-xs font-semibold px-3 py-1.5 rounded-lg text-white disabled:opacity-60"
                          style={{ background: "#047857" }}
                        >
                          {withdrawResignation.isPending ? "Sending…" : "Yes, withdraw"}
                        </button>
                        <button type="button" onClick={() => setWithdrawAskId(null)} className="text-xs px-3 py-1.5 rounded-lg" style={{ color: theme.textMuted, border: `1px solid ${theme.surfaceBorder}` }}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button type="button" onClick={() => setWithdrawAskId(req.id)} className="text-xs font-semibold px-3 py-1.5 rounded-lg" style={{ color: theme.text, border: `1px solid ${theme.surfaceBorder}` }}>
                        Withdraw resignation
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type RequestItem = {
  id: number;
  type: string;
  subject: string;
  message: string;
  status: string;
  adminReply: string | null;
  requestedDates: string | null;
  attachmentUrl: string | null;
  createdAt: Date;
};

// ─── Multi-Date Picker ────────────────────────────────────────────────────────

function MultiDatePicker({
  selectedDates,
  onToggle,
  minDate,
  theme,
}: {
  selectedDates: string[];
  onToggle: (date: string) => void;
  minDate: string;
  theme: Theme;
}) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());

  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const minDateObj = new Date(minDate);
  minDateObj.setHours(0, 0, 0, 0);

  const monthName = new Date(viewYear, viewMonth).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  function prevMonth() {
    if (viewMonth === 0) { setViewYear((y) => y - 1); setViewMonth(11); }
    else setViewMonth((m) => m - 1);
  }
  function nextMonth() {
    if (viewMonth === 11) { setViewYear((y) => y + 1); setViewMonth(0); }
    else setViewMonth((m) => m + 1);
  }

  const cells: (number | null)[] = [
    ...Array(firstDay).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];

  return (
    <div className="rounded-xl p-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
      <div className="flex items-center justify-between mb-3">
        <button onClick={prevMonth} className="p-1 rounded-lg transition-colors" style={{ color: theme.textMuted }}>
          <ChevronLeft className="w-4 h-4" />
        </button>
        <p className="text-sm font-medium" style={{ color: theme.text }}>{monthName}</p>
        <button onClick={nextMonth} className="p-1 rounded-lg transition-colors" style={{ color: theme.textMuted }}>
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
      <div className="grid grid-cols-7 mb-1">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
          <div key={d} className="text-center text-[10px] py-1" style={{ color: theme.textFaint }}>{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-0.5">
        {cells.map((day, idx) => {
          if (!day) return <div key={`empty-${idx}`} />;
          const dateStr = `${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const dateObj = new Date(dateStr);
          dateObj.setHours(0, 0, 0, 0);
          const disabled = dateObj < minDateObj;
          const selected = selectedDates.includes(dateStr);
          return (
            <button
              key={dateStr}
              disabled={disabled}
              onClick={() => !disabled && onToggle(dateStr)}
              className="aspect-square rounded-lg text-xs font-medium transition-all"
              style={
                disabled
                  ? { color: theme.textFaint, cursor: "not-allowed" }
                  : selected
                  ? { background: BRAND, color: "#ffffff" }
                  : { color: theme.textMuted }
              }
            >
              {day}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─── Referral Tab ─────────────────────────────────────────────────────────────

function ReferralTab({ referrerCandidateId, theme }: { referrerCandidateId: number; theme: Theme }) {
  const utils = trpc.useUtils();
  const { data: referrals = [], isLoading } = trpc.referrals.listMine.useQuery({ candidateId: referrerCandidateId });
  const submitMutation = trpc.referrals.submit.useMutation({
    onSuccess: () => {
      utils.referrals.listMine.invalidate();
      toast.success("Referral submitted!");
      setForm({ name: "", phone: "", note: "" });
      setShowForm(false);
    },
    onError: (e) => toast.error(getErrorMessage(e)),
  });

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", note: "" });

  const REFERRAL_STATUS: Record<string, { label: string; className: string }> = {
    pending: { label: "Pending", className: theme.badgePending },
    contacted: { label: "Contacted", className: theme.badgeInProgress },
    hired: { label: "Hired", className: theme.badgeResolved },
    rejected: { label: "Not Hired", className: theme.badgeRejected },
  };

  const inputStyle = { background: theme.inputBg, border: `1px solid ${theme.inputBorder}`, color: theme.text };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <SectionTitle theme={theme}>Refer a Candidate</SectionTitle>
        {!showForm && (
          <Button onClick={() => setShowForm(true)} className="text-white text-sm" style={{ background: BRAND }}>
            + Refer Someone
          </Button>
        )}
      </div>

      {showForm && (
        <div className="rounded-2xl p-6 space-y-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
          <div className="flex items-center justify-between">
            <p className="font-semibold" style={{ color: theme.text }}>Referral Details</p>
            <button onClick={() => { setShowForm(false); setForm({ name: "", phone: "", note: "" }); }} style={{ color: theme.textFaint }}>
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Candidate Full Name</Label>
            <Input placeholder="e.g. Ahmed Mohamed" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} style={inputStyle} className="placeholder:text-gray-400" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Phone Number</Label>
            <Input placeholder="e.g. 01012345678" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} style={inputStyle} className="placeholder:text-gray-400" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider" style={{ color: theme.textMuted }}>Note <span className="normal-case" style={{ color: theme.textFaint }}>(optional)</span></Label>
            <Textarea placeholder="Why are you recommending this person?" rows={3} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} style={inputStyle} className="resize-none placeholder:text-gray-400" />
          </div>
          <div className="flex gap-2 justify-end">
            <Button variant="outline" onClick={() => { setShowForm(false); setForm({ name: "", phone: "", note: "" }); }} style={{ borderColor: theme.surfaceBorder, color: theme.textMuted, background: "transparent" }}>Cancel</Button>
            <Button
              onClick={() => {
                if (!form.name.trim()) { toast.error("Please enter the candidate's name"); return; }
                if (!form.phone.trim()) { toast.error("Please enter the phone number"); return; }
                submitMutation.mutate({ referrerCandidateId, refereeName: form.name.trim(), refereePhone: form.phone.trim(), refereeNote: form.note.trim() || undefined });
              }}
              disabled={submitMutation.isPending}
              className="text-white"
              style={{ background: BRAND }}
            >
              {submitMutation.isPending ? "Submitting..." : "Submit Referral"}
            </Button>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="py-12 text-center text-sm" style={{ color: theme.textFaint }}>Loading referrals...</div>
      ) : (referrals as ReferralItem[]).length === 0 ? (
        <EmptyState
          icon={<Users className="w-8 h-8" style={{ color: theme.textFaint }} />}
          title="No referrals yet"
          subtitle="Know someone great for outbound sales? Refer them to Tanis."
          theme={theme}
        />
      ) : (() => {
        const priorityOrder: Record<string, number> = { pending: 0, contacted: 1, hired: 2, rejected: 3 };
        const sorted = [...(referrals as ReferralItem[])].sort((a, b) =>
          (priorityOrder[a.status] ?? 9) - (priorityOrder[b.status] ?? 9)
        );
        const pendingCount = sorted.filter(r => r.status === "pending").length;
        return (
          <div className="space-y-3">
            {pendingCount > 0 && (
              <div className="rounded-xl px-3 py-2 text-xs font-medium" style={{ background: `${BRAND}15`, color: BRAND }}>
                ⚡ {pendingCount} referral{pendingCount > 1 ? "s" : ""} waiting to be contacted
              </div>
            )}
            {sorted.map((ref) => {
              const st = REFERRAL_STATUS[ref.status] ?? REFERRAL_STATUS.pending;
              const isPending = ref.status === "pending";
              return (
                <div key={ref.id} className="rounded-xl p-4" style={{
                  background: theme.cardBg,
                  border: `1.5px solid ${isPending ? BRAND + "40" : theme.cardBorder}`
                }}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-semibold text-sm" style={{ color: theme.text }}>{ref.refereeName}</p>
                        {isPending && <span className="text-[10px] px-1.5 py-0.5 rounded-full font-medium" style={{ background: `${BRAND}20`, color: BRAND }}>Not contacted yet</span>}
                      </div>
                      <p className="text-xs mt-0.5" style={{ color: theme.textFaint }}>
                        📞 {ref.refereePhone} · Referred {new Date(ref.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                      </p>
                      {ref.refereeNote && <p className="text-xs mt-1 italic" style={{ color: theme.textFaint }}>"{ref.refereeNote}"</p>}
                    </div>
                    <span className={`text-xs font-medium px-2.5 py-1 rounded-full shrink-0 ${st.className}`}>{st.label}</span>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}
    </div>
  );
}

type ReferralItem = {
  id: number;
  refereeName: string;
  refereePhone: string;
  refereeNote: string | null;
  status: string;
  createdAt: Date;
};

// ─── Notification Bell ────────────────────────────────────────────────────────

function NotificationBell({ candidateId, theme }: { candidateId: number; theme: Theme }) {
  const utils = trpc.useUtils();
  const { data: notifications = [] } = trpc.notifications.listMine.useQuery(
    { candidateId },
    { refetchInterval: 30000 }
  );
  const markReadMutation = trpc.notifications.markRead.useMutation({
    onSuccess: () => utils.notifications.listMine.invalidate(),
  });
  const [open, setOpen] = useState(false);
  const unread = (notifications as NotifItem[]).filter((n) => !n.isRead).length;

  function handleOpen() {
    setOpen((v) => !v);
    if (unread > 0) markReadMutation.mutate({ candidateId });
  }

  return (
    <div className="relative">
      <button
        onClick={handleOpen}
        className="relative p-2 rounded-lg transition-all"
        style={{ background: theme.toggleBg, color: theme.toggleText }}
      >
        <Bell className="w-4 h-4" />
        {unread > 0 && (
          <span
            className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full text-white text-[9px] flex items-center justify-center font-bold"
            style={{ background: BRAND }}
          >
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          className="absolute right-0 top-10 w-80 rounded-xl shadow-2xl z-50 overflow-hidden"
          style={{ background: theme.notifBg, border: `1px solid ${theme.surfaceBorder}` }}
        >
          <div className="px-4 py-3" style={{ borderBottom: `1px solid ${theme.surfaceBorder}` }}>
            <p className="font-semibold text-sm" style={{ color: theme.text }}>Notifications</p>
          </div>
          <div className="max-h-72 overflow-y-auto">
            {(notifications as NotifItem[]).length === 0 ? (
              <p className="text-center text-sm py-8" style={{ color: theme.textFaint }}>No notifications yet</p>
            ) : (
              (notifications as NotifItem[]).map((n) => (
                <div
                  key={n.id}
                  className="px-4 py-3"
                  style={{
                    borderBottom: `1px solid ${theme.surfaceBorder}`,
                    background: !n.isRead ? theme.notifUnread : "transparent",
                  }}
                >
                  <div className="flex items-start gap-2">
                    <span className="mt-0.5 text-base leading-none" aria-hidden>
                      {n.type === "campaign_assigned" ? "🎯" : n.type === "request_reply" ? "📋" : n.type === "referral_update" ? "👥" : "🔔"}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm" style={{ color: theme.textMuted }}>{n.message}</p>
                      <p className="text-xs mt-0.5" style={{ color: theme.textFaint }}>
                        {new Date(n.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </p>
                    </div>
                    {!n.isRead && (
                      <span className="mt-1 w-2 h-2 rounded-full flex-shrink-0" style={{ background: BRAND }} />
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type NotifItem = { id: number; type: string; message: string; isRead: boolean; createdAt: Date };

// ─── Shared Helpers ───────────────────────────────────────────────────────────

function SectionTitle({ children, theme }: { children: React.ReactNode; theme: Theme }) {
  return <h2 className="text-base font-semibold" style={{ color: theme.textMuted }}>{children}</h2>;
}

function EmptyState({ icon, title, subtitle, theme }: { icon: React.ReactNode; title: string; subtitle: string; theme: Theme }) {
  return (
    <div className="py-16 flex flex-col items-center gap-3 text-center">
      {icon}
      <p className="font-medium text-sm" style={{ color: theme.textMuted }}>{title}</p>
      <p className="text-xs max-w-xs" style={{ color: theme.textFaint }}>{subtitle}</p>
    </div>
  );
}


// ─── Documents Tab ────────────────────────────────────────────────────────────
type DocItem = {
  id: number;
  traineeCode: string;
  docType: string;
  fileUrl: string;
  fileName: string | null;
  status: "pending" | "approved" | "rejected";
  adminComment: string | null;
  uploadedAt: Date;
  updatedAt: Date;
};
const DOC_LABELS: Record<string, string> = {
  national_id: "صورة بطاقة الرقم القومي (سارية)",
  qualification: "شهادة المؤهل / بيان قيد",
  cv: "CV",
  personal_photos: "2–6 صور شخصية",
  military_status: "موقف التجنيد (للذكور)",
  insurance_status: "موقف التأمينات",
  criminal_record: "فيش جنائي",
  work_record: "كعب عمل",
  insurance_print: "برنت تاميني",
  form_111: "استماره 111",
};
const REQUIRED_DOCS = Object.keys(DOC_LABELS);
function DocumentsTab({ theme }: { theme: Theme }) {
  const utils = trpc.useUtils();
  const { data: docs = [], isLoading } = trpc.documents.listMine.useQuery();
  const uploadMutation = trpc.documents.upload.useMutation({
    onSuccess: () => utils.documents.listMine.invalidate(),
  });
  const [uploading, setUploading] = useState<string | null>(null);
  async function handleUpload(docType: string, file: File) {
    // Pre-check the server's 5MB cap — a rejected upload used to fail in
    // silence (spinner stopped, nothing saved, no message).
    if (file.size > 5 * 1024 * 1024) {
      toast.error("File is too large — maximum size is 5MB.");
      return;
    }
    setUploading(docType);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/upload-doc", { method: "POST", body: formData });
      const body = await res.json().catch(() => null) as { url?: string; error?: string } | null;
      if (!res.ok || !body?.url) {
        toast.error(body?.error || "Upload failed — please try a clear JPG, PNG or PDF under 5MB.");
        return;
      }
      await uploadMutation.mutateAsync({ docType, fileUrl: body.url });
      toast.success("Document uploaded — HR will review it.");
    } catch {
      toast.error("Upload failed — check your connection and try again.");
    } finally {
      setUploading(null);
    }
  }
  const docMap = new Map((docs as unknown as DocItem[]).map((d) => [d.docType, d]));
  return (
    <div className="space-y-6">
      {/* Inline help message */}
      <div className="rounded-xl p-4 flex gap-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <FileText className="w-5 h-5 mt-0.5 flex-shrink-0" style={{ color: BRAND }} />
        <div>
          <p className="text-sm font-semibold mb-0.5" style={{ color: theme.text }}>Documents</p>
          <p className="text-xs leading-relaxed" style={{ color: theme.textFaint }}>Upload your required documents here (National ID, contracts, certificates). HR will review and approve each one. Make sure all files are clear and legible.</p>
        </div>
      </div>
      <div className="rounded-xl p-4" style={{ background: "oklch(0.32 0.18 28 / 0.12)", border: "1px solid oklch(0.32 0.18 28 / 0.25)" }}>
        <p className="text-sm font-semibold mb-1" style={{ color: theme.text }}>Required Documents for Contract</p>
        <p className="text-xs" style={{ color: theme.textMuted }}>
          Please upload all required documents below so we can prepare your employment contract. All documents must be clear and valid.
        </p>
      </div>
      <div className="space-y-3">
        {REQUIRED_DOCS.map((docType) => {
          const doc = docMap.get(docType);
          const isUploading = uploading === docType;
          return (
            <div
              key={docType}
              className="rounded-xl p-4 flex items-center justify-between gap-4"
              style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}
            >
              <div className="flex items-center gap-3 min-w-0">
                {doc?.status === "approved" ? (
                  <CheckCircle className="w-5 h-5 shrink-0 text-green-500" />
                ) : doc?.status === "rejected" ? (
                  <XCircle className="w-5 h-5 shrink-0 text-red-500" />
                ) : doc ? (
                  <Clock className="w-5 h-5 shrink-0 text-yellow-500" />
                ) : (
                  <FileText className="w-5 h-5 shrink-0" style={{ color: theme.textFaint }} />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate" style={{ color: theme.text }}>{DOC_LABELS[docType]}</p>
                  {doc?.adminComment && (
                    <p className="text-xs mt-0.5" style={{ color: doc.status === "rejected" ? "#ef4444" : theme.textMuted }}>
                      {doc.adminComment}
                    </p>
                  )}
                  {doc && !doc.adminComment && (
                    <p className="text-xs mt-0.5 capitalize" style={{ color: doc.status === "approved" ? "#22c55e" : doc.status === "rejected" ? "#ef4444" : "#eab308" }}>
                      {doc.status === "approved" ? "Approved" : doc.status === "rejected" ? "Rejected" : "Pending Review"}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {doc && (
                  <a href={doc.fileUrl} target="_blank" rel="noopener noreferrer"
                    className="text-xs px-2 py-1 rounded-lg" style={{ background: theme.surfaceBorder, color: theme.textMuted }}>
                    View
                  </a>
                )}
                <label className="cursor-pointer">
                  <input
                    type="file"
                    className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(docType, f); e.target.value = ""; }}
                    disabled={isUploading}
                  />
                  <span
                    className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-medium transition-all"
                    style={{ background: BRAND, color: "white", opacity: isUploading ? 0.6 : 1 }}
                  >
                    {isUploading ? <Clock className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                    {doc ? "Re-upload" : "Upload"}
                  </span>
                </label>
              </div>
            </div>
          );
        })}
      </div>
      {isLoading && (
        <div className="flex justify-center py-8">
          <div className="w-6 h-6 border-2 rounded-full animate-spin" style={{ borderColor: BRAND_LIGHT, borderTopColor: "transparent" }} />
        </div>
      )}
    </div>
  );
}
// ─── Payment Methods Tab ──────────────────────────────────────────────────────
type PaymentItem = {
  id: number;
  traineeCode: string;
  type: "wallet" | "bank";
  walletProvider: "vodafone_cash" | "orange_cash" | null;
  walletPhone: string | null;
  walletName: string | null;
  bankName: string | null;
  bankAccountOrPhone: string | null;
  bankFullName: string | null;
  isPreferred: boolean;
  adminComment: string | null;
  createdAt: Date;
  updatedAt: Date;
};
const EGYPT_BANKS = [
  "Banque Misr","National Bank of Egypt","Commercial International Bank (CIB)",
  "Banque du Caire","Arab African International Bank","QNB Al Ahli",
  "HSBC Egypt","Faisal Islamic Bank","Arab Bank","Attijariwafa Bank Egypt",
  "Bank of Alexandria","Egyptian Gulf Bank","Suez Canal Bank","Al Baraka Bank Egypt",
  "Abu Dhabi Islamic Bank","Mashreq Bank Egypt","Société Arabe Internationale de Banque (SAIB)",
  "Credit Agricole Egypt","United Bank","Export Development Bank of Egypt","Other",
];
function PaymentMethodsTab({ theme }: { theme: Theme }) {
  const utils = trpc.useUtils();
  const { data: methods = [], isLoading } = trpc.paymentMethods.listMine.useQuery();
  const addMutation = trpc.paymentMethods.upsert.useMutation({
    onSuccess: () => {
      utils.paymentMethods.listMine.invalidate();
      setShowForm(false);
      resetForm();
      toast.success("Payment method saved. HR has been notified and will verify your details.");
    },
    onError: (e: unknown) => toast.error(getErrorMessage(e)),
  });
  const setPreferredMutation = trpc.paymentMethods.setPreferred.useMutation({
    onSuccess: () => utils.paymentMethods.listMine.invalidate(),
  });
  const deleteMutation = trpc.paymentMethods.delete.useMutation({
    onSuccess: (out) => {
      utils.paymentMethods.listMine.invalidate();
      // Batch 75 (R9): where the salary goes now is said, and stays on screen.
      for (const w of (out as { warnings?: string[] } | undefined)?.warnings ?? []) toast.warning(w, { duration: Infinity, closeButton: true });
    },
  });
  const [showForm, setShowForm] = useState(false);
  const [formType, setFormType] = useState<"wallet" | "bank">("wallet");
  const [provider, setProvider] = useState("Vodafone Cash");
  const [phone, setPhone] = useState("");
  const [bankName, setBankName] = useState(EGYPT_BANKS[0]);
  const [accountNumber, setAccountNumber] = useState("");
  const [accountPhone, setAccountPhone] = useState("");
  const [holderName, setHolderName] = useState("");
  function resetForm() {
    setFormType("wallet"); setProvider("Vodafone Cash"); setPhone(""); setBankName(EGYPT_BANKS[0]);
    setAccountNumber(""); setAccountPhone(""); setHolderName("");
  }
  function validateEgyptianPhone(val: string): boolean {
    const digits = val.replace(/\D/g, "");
    return /^01[0125]\d{8}$/.test(digits);
  }
  async function handleAdd() {
    if (formType === "wallet") {
      if (!phone.trim()) { toast.error("Phone number is required"); return; }
      if (!validateEgyptianPhone(phone)) { toast.error("Enter a valid Egyptian mobile number (e.g. 01012345678)"); return; }
      if (!holderName.trim()) { toast.error("Full name is required"); return; }
    } else {
      if (!holderName.trim()) { toast.error("Full name is required"); return; }
      if (accountPhone && !validateEgyptianPhone(accountPhone)) { toast.error("Enter a valid Egyptian mobile number for the phone field (e.g. 01012345678)"); return; }
    }
    await addMutation.mutateAsync({
      type: formType,
      walletProvider: formType === "wallet" ? (provider === "Vodafone Cash" ? "vodafone_cash" : "orange_cash") : undefined,
      walletPhone: formType === "wallet" ? phone : undefined,
      walletName: formType === "wallet" ? holderName : undefined,
      bankName: formType === "bank" ? bankName : undefined,
      bankAccountOrPhone: formType === "bank" ? (accountNumber || accountPhone || undefined) : undefined,
      bankFullName: formType === "bank" ? holderName : undefined,
    });
  }
  return (
    <div className="space-y-6">
      {/* Inline help message */}
      <div className="rounded-xl p-4 flex gap-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <Wallet className="w-5 h-5 mt-0.5 flex-shrink-0" style={{ color: BRAND }} />
        <div>
          <p className="text-sm font-semibold mb-0.5" style={{ color: theme.text }}>Payment Methods</p>
          <p className="text-xs leading-relaxed" style={{ color: theme.textFaint }}>Add your preferred payment method so payroll knows where to send your salary. You can add Instapay, Vodafone Cash, or bank transfer. Mark one as preferred and HR will use it for your monthly payment.</p>
        </div>
      </div>
      <div className="flex items-center justify-between">
        <SectionTitle theme={theme}>Payment Methods</SectionTitle>
        <button
          onClick={() => setShowForm((v) => !v)}
          className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-medium"
          style={{ background: BRAND, color: "white" }}
        >
          + Add Method
        </button>
      </div>
      {showForm && (
        <div className="rounded-xl p-5 space-y-4" style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}` }}>
          <p className="text-sm font-semibold" style={{ color: theme.text }}>New Payment Method</p>
          <div className="flex gap-2">
            {(["wallet", "bank"] as const).map((t) => (
              <button key={t} onClick={() => setFormType(t)}
                className="px-4 py-1.5 rounded-lg text-sm font-medium transition-all capitalize"
                style={{ background: formType === t ? BRAND : theme.surfaceBorder, color: formType === t ? "white" : theme.textMuted }}>
                {t === "wallet" ? "Wallet" : "Bank Account"}
              </button>
            ))}
          </div>
          {formType === "wallet" && (
            <div className="space-y-3">
              <div>
                <label className="text-xs uppercase tracking-wider mb-1 block" style={{ color: theme.textFaint }}>Provider</label>
                <select value={provider} onChange={(e) => setProvider(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-sm border" style={{ background: theme.bg, color: theme.text, borderColor: theme.surfaceBorder }}>
                  <option>Vodafone Cash</option>
                  <option>Orange Cash</option>
                </select>
              </div>
              <div>
                <label className="text-xs uppercase tracking-wider mb-1 block" style={{ color: theme.textFaint }}>Phone Number</label>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="01XXXXXXXXX"
                  className="w-full rounded-lg px-3 py-2 text-sm border" style={{ background: theme.bg, color: theme.text, borderColor: theme.surfaceBorder }} />
              </div>
              <div>
                <label className="text-xs uppercase tracking-wider mb-1 block" style={{ color: theme.textFaint }}>Full Name (as registered)</label>
                <input value={holderName} onChange={(e) => setHolderName(e.target.value)} placeholder="Full name"
                  className="w-full rounded-lg px-3 py-2 text-sm border" style={{ background: theme.bg, color: theme.text, borderColor: theme.surfaceBorder }} />
              </div>
            </div>
          )}
          {formType === "bank" && (
            <div className="space-y-3">
              <div>
                <label className="text-xs uppercase tracking-wider mb-1 block" style={{ color: theme.textFaint }}>Bank Name</label>
                <select value={bankName} onChange={(e) => setBankName(e.target.value)}
                  className="w-full rounded-lg px-3 py-2 text-sm border" style={{ background: theme.bg, color: theme.text, borderColor: theme.surfaceBorder }}>
                  {EGYPT_BANKS.map((b) => <option key={b}>{b}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs uppercase tracking-wider mb-1 block" style={{ color: theme.textFaint }}>Account Number (optional)</label>
                <input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} placeholder="Account number"
                  className="w-full rounded-lg px-3 py-2 text-sm border" style={{ background: theme.bg, color: theme.text, borderColor: theme.surfaceBorder }} />
              </div>
              <div>
                <label className="text-xs uppercase tracking-wider mb-1 block" style={{ color: theme.textFaint }}>Phone Number (optional)</label>
                <input value={accountPhone} onChange={(e) => setAccountPhone(e.target.value)} placeholder="01XXXXXXXXX"
                  className="w-full rounded-lg px-3 py-2 text-sm border" style={{ background: theme.bg, color: theme.text, borderColor: theme.surfaceBorder }} />
              </div>
              <div>
                <label className="text-xs uppercase tracking-wider mb-1 block" style={{ color: theme.textFaint }}>Full Name (account holder)</label>
                <input value={holderName} onChange={(e) => setHolderName(e.target.value)} placeholder="Full name"
                  className="w-full rounded-lg px-3 py-2 text-sm border" style={{ background: theme.bg, color: theme.text, borderColor: theme.surfaceBorder }} />
              </div>
            </div>
          )}
          <div className="flex gap-2 pt-1">
            <button onClick={handleAdd} disabled={addMutation.isPending}
              className="px-4 py-2 rounded-lg text-sm font-medium" style={{ background: BRAND, color: "white" }}>
              {addMutation.isPending ? "Saving..." : "Save"}
            </button>
            <button onClick={() => { setShowForm(false); resetForm(); }}
              className="px-4 py-2 rounded-lg text-sm font-medium" style={{ background: theme.surfaceBorder, color: theme.textMuted }}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {isLoading ? (
        <div className="flex justify-center py-8">
          <div className="w-6 h-6 border-2 rounded-full animate-spin" style={{ borderColor: BRAND_LIGHT, borderTopColor: "transparent" }} />
        </div>
      ) : (methods as unknown as PaymentItem[]).length === 0 ? (
        <EmptyState icon={<Wallet className="w-8 h-8" style={{ color: theme.textFaint }} />}
          title="No payment methods yet" subtitle="Add a wallet or bank account to receive your salary." theme={theme} />
      ) : (
        <div className="space-y-3">
          {(methods as unknown as PaymentItem[]).map((m) => (
            <div key={m.id} className="rounded-xl p-4" style={{ background: theme.surface, border: `1px solid ${m.isPreferred ? "oklch(0.32 0.18 28 / 0.5)" : theme.surfaceBorder}` }}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ background: BRAND + "22" }}>
                    {m.type === "wallet" ? <Wallet className="w-4 h-4" style={{ color: BRAND_LIGHT }} /> : <CreditCard className="w-4 h-4" style={{ color: BRAND_LIGHT }} />}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold" style={{ color: theme.text }}>
                        {m.type === "wallet" ? (m.walletProvider === "vodafone_cash" ? "Vodafone Cash" : m.walletProvider === "orange_cash" ? "Orange Cash" : "Wallet") : (m.bankName ?? "Bank Account")}
                      </p>
                      {m.isPreferred && <span className="text-[10px] px-1.5 py-0.5 rounded font-bold" style={{ background: BRAND, color: "white" }}>Preferred</span>}
                    </div>
                    <p className="text-xs" style={{ color: theme.textMuted }}>
                      {m.type === "wallet" ? m.walletPhone : (m.bankAccountOrPhone ?? "—")} · {m.type === "wallet" ? m.walletName : m.bankFullName}
                    </p>
                    {m.adminComment && (
                      <p className="text-xs mt-1 italic" style={{ color: "#eab308" }}>Admin note: {m.adminComment}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {!m.isPreferred && (
                    <button onClick={() => setPreferredMutation.mutate({ id: m.id })}
                      className="text-xs px-2 py-1 rounded-lg" style={{ background: theme.surfaceBorder, color: theme.textMuted }}>
                      Set Preferred
                    </button>
                  )}
                  <button onClick={() => { if (confirm("Remove this payment method?")) deleteMutation.mutate({ id: m.id }); }}
                    className="text-xs px-2 py-1 rounded-lg" style={{ background: "#ef444422", color: "#ef4444" }}>
                    Remove
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}



// ─── Operation Plan Tab ──────────────────────────────────────────────────────
type CampaignPlanData = {
  campaignName: string;
  weekStart: string;
  weekDays: { date: string; label: string }[];
  grid: {
    traineeCode: string;
    fullName: string;
    alias: string | null;
    teamLeader: string | null;
    isMe: boolean;
    days: { date: string; label: string; status: "off" | "work" }[];
  }[];
  myCode: string;
};

function OperationPlanTab({ theme }: { theme: Theme }) {
  const [weekOffset, setWeekOffset] = useState(0);
  const { data: plan, isLoading } = trpc.workforce.getFullCampaignPlan.useQuery({ weekOffset });

  if (isLoading && !plan) {
    return (
      <div className="flex items-center justify-center py-16">
        <div className="w-6 h-6 border-2 border-t-transparent rounded-full animate-spin" style={{ borderColor: BRAND }} />
      </div>
    );
  }

  if (!plan) {
    return (
      <EmptyState
        icon={<LayoutGrid className="w-8 h-8" style={{ color: theme.textFaint }} />}
        title="No operation plan yet"
        subtitle="Your campaign's operation plan will appear here once set up by your team leader."
        theme={theme}
      />
    );
  }

  const p = plan as CampaignPlanData;

  function formatWeekLabel(dateStr: string) {
    const d = new Date(dateStr);
    const end = new Date(d);
    end.setDate(d.getDate() + 6);
    return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} – ${end.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
  }

  return (
    <div className="space-y-6">
      {/* Inline help */}
      <div className="rounded-xl p-4 flex gap-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <LayoutGrid className="w-5 h-5 mt-0.5 flex-shrink-0" style={{ color: BRAND }} />
        <div>
          <p className="text-sm font-semibold mb-0.5" style={{ color: theme.text }}>Campaign Operation Plan</p>
          <p className="text-xs leading-relaxed" style={{ color: theme.textFaint }}>This is the full weekly schedule for your campaign. Green = working day, grey = day off. Use the arrows to browse other weeks.</p>
        </div>
      </div>

      {/* Campaign header + week nav */}
      <div className="rounded-xl p-5 flex items-center justify-between" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <div>
          <h2 className="text-base font-bold" style={{ color: theme.text }}>{p.campaignName}</h2>
          <p className="text-xs mt-0.5" style={{ color: theme.textFaint }}>{p.grid.length} agents</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setWeekOffset(w => w - 1)}
            className="h-8 w-8 rounded-lg flex items-center justify-center text-lg"
            style={{ background: theme.inputBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>&#8249;</button>
          <span className="text-xs font-medium min-w-[140px] text-center" style={{ color: theme.textMuted }}>
            {formatWeekLabel(p.weekStart)}
          </span>
          <button onClick={() => setWeekOffset(w => w + 1)}
            className="h-8 w-8 rounded-lg flex items-center justify-center text-lg"
            style={{ background: theme.inputBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>&#8250;</button>
          {weekOffset !== 0 && (
            <button onClick={() => setWeekOffset(0)}
              className="text-xs px-2 py-1 rounded-lg"
              style={{ background: BRAND, color: "white" }}>Today</button>
          )}
        </div>
      </div>

      {/* Schedule grid */}
      <div className="rounded-xl overflow-hidden" style={{ border: `1px solid ${theme.cardBorder}` }}>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr style={{ background: theme.cardBg, borderBottom: `1px solid ${theme.cardBorder}` }}>
                <th className="text-left px-4 py-3 font-semibold sticky left-0 z-10" style={{ color: theme.textFaint, background: theme.cardBg, minWidth: 160 }}>Agent</th>
                <th className="text-left px-4 py-3 font-semibold" style={{ color: theme.textFaint }}>TL</th>
                {p.weekDays.map(d => (
                  <th key={d.date} className="px-3 py-3 font-semibold text-center" style={{ color: theme.textFaint }}>{d.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {p.grid.map((agent, idx) => (
                <tr
                  key={agent.traineeCode}
                  style={{
                    background: agent.isMe
                      ? `${BRAND}18`
                      : idx % 2 === 0 ? theme.bg : theme.cardBg,
                    borderBottom: `1px solid ${theme.cardBorder}`,
                  }}
                >
                  <td className="px-4 py-2.5 sticky left-0 z-10" style={{ background: agent.isMe ? `${BRAND}18` : idx % 2 === 0 ? theme.bg : theme.cardBg }}>
                    <div className="flex items-center gap-2">
                      {agent.isMe && <span className="text-xs px-1.5 py-0.5 rounded font-bold" style={{ background: BRAND, color: "white" }}>You</span>}
                      <div>
                        <div className="font-medium" style={{ color: theme.text }}>{agent.fullName}</div>
                        <div style={{ color: theme.textFaint }}>T-{agent.traineeCode}{agent.alias ? ` · ${agent.alias}` : ""}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5" style={{ color: theme.textMuted }}>{agent.teamLeader ?? "—"}</td>
                  {agent.days.map(day => (
                    <td key={day.date} className="px-3 py-2.5 text-center">
                      {day.status === "work" ? (
                        (day as { overtime?: boolean }).overtime
                          ? <span className="inline-flex items-center justify-center w-6 h-6 rounded-full text-[9px] font-bold text-white" style={{ background: "#059669" }} title="Approved overtime — working on a day off">OT</span>
                          : <span className="inline-block w-6 h-6 rounded-full" style={{ background: "oklch(0.55 0.18 145 / 0.25)", border: "1px solid oklch(0.55 0.18 145 / 0.5)" }} title="Working" />
                      ) : (
                        <span className="inline-block w-6 h-6 rounded-full" style={{ background: theme.inputBg, border: `1px solid ${theme.cardBorder}` }} title="Day off" />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Legend */}
      <div className="flex items-center gap-4 text-xs" style={{ color: theme.textFaint }}>
        <div className="flex items-center gap-1.5">
          <span className="inline-block w-4 h-4 rounded-full" style={{ background: "oklch(0.55 0.18 145 / 0.25)", border: "1px solid oklch(0.55 0.18 145 / 0.5)" }} />
          Working
        </div>
        <div className="flex items-center gap-1.5">
          <span className="inline-block w-4 h-4 rounded-full" style={{ background: theme.inputBg, border: `1px solid ${theme.cardBorder}` }} />
          Day off
        </div>
      </div>
    </div>
  );
}

// ─── Cycle Tracker Tab ────────────────────────────────────────────────────
function CycleTrackerTab({ theme }: { theme: Theme }) {
  // Load list of all available cycles for this agent
  const { data: availableCycles = [], isLoading: loadingCycles } = trpc.cycleTracker.getMyTrackerHistory.useQuery();
  const [selectedCycle, setSelectedCycle] = useState<string | null>(null);
  // Default to current cycle key
  const currentCycleKey = (() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`; })();
  const activeCycle = selectedCycle ?? (availableCycles.includes(currentCycleKey) ? currentCycleKey : availableCycles[0] ?? currentCycleKey);
  const cycleIndex = availableCycles.indexOf(activeCycle);
  const prevCycle = cycleIndex < availableCycles.length - 1 ? availableCycles[cycleIndex + 1] : null; // older
  const nextCycle = cycleIndex > 0 ? availableCycles[cycleIndex - 1] : null; // newer
  const isCurrentCycle = activeCycle === currentCycleKey;

  const { data, isLoading } = trpc.cycleTracker.getMyTrackerByCycle.useQuery(
    { cycleKey: activeCycle },
    { enabled: !!activeCycle, refetchInterval: isCurrentCycle ? 5 * 60 * 1000 : false, staleTime: 0, refetchOnWindowFocus: true }
  );

  const [logViewMode, setLogViewMode] = useState<"cycle" | "month">("cycle");
  const [selectedLogMonth, setSelectedLogMonth] = useState<string>(() => {
    const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,"0")}`;
  });

  function formatCycleLabel(ck: string) {
    const [y, m] = ck.split("-");
    return new Date(parseInt(y), parseInt(m) - 1).toLocaleString("en-US", { month: "long", year: "numeric" });
  }
  function formatMonthLabel(mk: string) {
    const [y, m] = mk.split("-");
    return new Date(parseInt(y), parseInt(m) - 1).toLocaleString("en-US", { month: "long", year: "numeric" });
  }

  if (loadingCycles || isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="w-6 h-6 border-2 rounded-full animate-spin" style={{ borderColor: BRAND, borderTopColor: "transparent" }} />
      </div>
    );
  }

  // Build past months list for month selector
  const pastLogMonths: string[] = recentMonths(6); // pure y/m math — setMonth overflowed on the 29th-31st

  if (!data && logViewMode === "cycle") {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3">
        <Activity className="w-10 h-10" style={{ color: theme.textFaint }} />
        <p className="text-sm" style={{ color: theme.textMuted }}>No cycle data available yet.</p>
        <p className="text-xs text-center max-w-xs" style={{ color: theme.textFaint }}>Your CRDTS hasn't been linked to any cycle data. Ask your admin to upload the stats Excel.</p>
      </div>
    );
  }

  if (!data) return null;

  const { stats, todayStats, ot, cycleKey, dateRange } = data;

  // Today section
  const { todayLoginHours, todayRevenue } = useMemo(() => ({
    todayLoginHours: todayStats?.reduce((s: number, r: Record<string,unknown>) => s + parseFloat(String(r.loginHours ?? 0)), 0) ?? 0,
    todayRevenue: todayStats?.reduce((s: number, r: Record<string,unknown>) => s + parseFloat(String(r.revenue ?? 0)), 0) ?? 0,
  }), [todayStats]);

  // Cycle totals
  const { cycleLoginHours, cycleRevenue, cycleCost, cycleProfit, revenuePerHour } = useMemo(() => {
    const hrs = (stats as Record<string,unknown>[]).reduce((s: number, r: Record<string,unknown>) => s + parseFloat(String(r.loginHours ?? 0)), 0);
    const rev = (stats as Record<string,unknown>[]).reduce((s: number, r: Record<string,unknown>) => s + parseFloat(String(r.revenue ?? 0)), 0);
    const cost = (stats as Record<string,unknown>[]).reduce((s: number, r: Record<string,unknown>) => s + parseFloat(String(r.cost ?? 0)), 0);
    const profit = (stats as Record<string,unknown>[]).reduce((s: number, r: Record<string,unknown>) => s + parseFloat(String(r.profit ?? 0)), 0);
    return { cycleLoginHours: hrs, cycleRevenue: rev, cycleCost: cost, cycleProfit: profit, revenuePerHour: hrs > 0 ? rev / hrs : 0 };
  }, [stats]);

  // OT totals
  const { totalOTHours, totalOTEgp } = useMemo(() => ({
    totalOTHours: (ot as Record<string,unknown>[]).reduce((s: number, r: Record<string,unknown>) => s + parseFloat(String(r.hours ?? 0)), 0),
    totalOTEgp: (ot as Record<string,unknown>[]).reduce((s: number, r: Record<string,unknown>) => s + parseFloat(String(r.egpAmount ?? 0)), 0),
  }), [ot]);

  const today = localDateKey();

  return (
    <div className="space-y-6">
      {/* Disclaimer */}
      <div className="rounded-xl p-4 flex items-start gap-3" style={{ background: "oklch(0.65 0.18 85 / 0.12)", border: "1px solid oklch(0.65 0.18 85 / 0.3)" }}>
        <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" style={{ color: "oklch(0.65 0.18 85)" }} />
        <div>
          <p className="text-xs font-semibold" style={{ color: "oklch(0.65 0.18 85)" }}>Indicative Data Only</p>
          <p className="text-xs mt-0.5" style={{ color: theme.textMuted }}>Data shown is indicative and subject to change. Final payslip available on the 25th. Cycle: {dateRange.start} → {dateRange.end}</p>
        </div>
      </div>

      {/* View Mode Toggle + Period Selector */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-xl p-1" style={{ background: theme.inputBg, border: `1px solid ${theme.cardBorder}` }}>
          {([["cycle", "Pay Cycle"], ["month", "Calendar Month"]] as const).map(([id, label]) => (
            <button key={id} onClick={() => setLogViewMode(id)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
              style={{ background: logViewMode === id ? BRAND : "transparent", color: logViewMode === id ? "#fff" : theme.textMuted }}>
              {label}
            </button>
          ))}
        </div>

        {logViewMode === "month" ? (
          <select value={selectedLogMonth} onChange={e => setSelectedLogMonth(e.target.value)}
            className="h-9 rounded-xl px-3 text-sm border"
            style={{ background: theme.cardBg, color: theme.text, borderColor: theme.cardBorder }}>
            {pastLogMonths.map(m => (
              <option key={m} value={m}>{formatMonthLabel(m)}</option>
            ))}
          </select>
        ) : (
          availableCycles.length > 0 && (
            <div className="flex items-center gap-3">
              <button disabled={!prevCycle} onClick={() => setSelectedCycle(prevCycle!)}
                className="h-8 w-8 rounded-lg flex items-center justify-center transition-colors disabled:opacity-30 text-lg"
                style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>&#8249;</button>
              <span className="text-base font-semibold min-w-[180px] text-center" style={{ color: theme.text }}>
                {formatCycleLabel(activeCycle)}
                {isCurrentCycle && <span className="ml-2 text-xs font-normal px-2 py-0.5 rounded-full" style={{ background: `${BRAND}22`, color: BRAND }}>Current</span>}
              </span>
              <button disabled={!nextCycle} onClick={() => setSelectedCycle(nextCycle!)}
                className="h-8 w-8 rounded-lg flex items-center justify-center transition-colors disabled:opacity-30 text-lg"
                style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>&#8250;</button>
            </div>
          )
        )}
      </div>

      {logViewMode === "month" ? (
        <MonthlyLogsView theme={theme} monthKey={selectedLogMonth} />
      ) : (
      <>
      {/* Section 1 — Today */}
      <div className="rounded-xl p-5 space-y-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <div className="flex items-center gap-2">
          <Zap className="w-4 h-4" style={{ color: BRAND }} />
          <h3 className="font-semibold text-sm" style={{ color: theme.text }}>Today — {today}</h3>
          {todayStats && todayStats.length === 0 && (
            <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: theme.inputBg, color: theme.textFaint }}>No data yet</span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4">
          {[
            { label: "Login Hours", value: fmtHM(todayLoginHours), icon: <Clock className="w-4 h-4" /> },
            { label: "Revenue", value: `$${todayRevenue.toLocaleString()}`, icon: <TrendingUp className="w-4 h-4" /> },
          ].map(({ label, value, icon }) => (
            <div key={label} className="rounded-lg p-3 text-center" style={{ background: theme.inputBg }}>
              <div className="flex justify-center mb-1" style={{ color: theme.textFaint }}>{icon}</div>
              <div className="text-lg font-bold" style={{ color: theme.text }}>{value}</div>
              <div className="text-xs" style={{ color: theme.textFaint }}>{label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Section 2 — This Cycle Performance */}
      <div className="rounded-xl p-5 space-y-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <div className="flex items-center gap-2">
          <TrendingUp className="w-4 h-4" style={{ color: BRAND }} />
          <h3 className="font-semibold text-sm" style={{ color: theme.text }}>This Cycle Performance</h3>
          <span className="text-xs" style={{ color: theme.textFaint }}>{stats.length} days recorded</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {[
            { label: "Total Login Hours", value: fmtHM(cycleLoginHours) },
            { label: "Total Revenue", value: `$${cycleRevenue.toLocaleString()}` },
            { label: "Total Cost", value: `$${cycleCost.toLocaleString()}` },
            { label: "Total Profit", value: `$${cycleProfit.toLocaleString()}` },
            { label: "Revenue / Hour", value: `$${revenuePerHour.toFixed(2)}` },
          ].map(({ label, value }) => (
            <div key={label} className="rounded-lg p-3" style={{ background: theme.inputBg }}>
              <div className="text-base font-bold" style={{ color: theme.text }}>{value}</div>
              <div className="text-xs mt-0.5" style={{ color: theme.textFaint }}>{label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Section 4 — OT */}
      <div className="rounded-xl p-5 space-y-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-4 h-4" style={{ color: "oklch(0.55 0.18 145)" }} />
            <h3 className="font-semibold text-sm" style={{ color: theme.text }}>OT This Cycle</h3>
          </div>
          {totalOTHours > 0 && (
            <span className="text-sm font-bold" style={{ color: "oklch(0.55 0.18 145)" }}>+{fmtHM(totalOTHours)} · EGP {totalOTEgp.toLocaleString()}</span>
          )}
        </div>
        {ot.length === 0 ? (
          <p className="text-sm text-center py-4" style={{ color: theme.textFaint }}>No OT recorded this cycle.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
                  {["Date", "OT Type", "Hours", "Amount"].map(h => (
                    <th key={h} className="text-left py-2 px-2 font-semibold" style={{ color: theme.textFaint }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(ot as Record<string,unknown>[]).map((o, i) => (
                  <tr key={i} style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
                    <td className="py-2 px-2" style={{ color: theme.textMuted }}>{String(o.date ?? "")}</td>
                    <td className="py-2 px-2">
                      <span className="px-1.5 py-0.5 rounded text-xs font-medium" style={{ background: "oklch(0.55 0.18 145 / 0.15)", color: "oklch(0.55 0.18 145)" }}>{String(o.otType ?? "")}</span>
                    </td>
                    <td className="py-2 px-2" style={{ color: theme.textMuted }}>{fmtHM(parseFloat(String(o.hours ?? 0)))}</td>
                    <td className="py-2 px-2 font-medium" style={{ color: "oklch(0.55 0.18 145)" }}>+EGP {parseFloat(String(o.egpAmount ?? 0)).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}

function MonthlyLogsView({ theme, monthKey }: { theme: Theme; monthKey: string }) {
  const { data, isLoading } = trpc.cycleTracker.getMyDailyStats.useQuery(
    { cycleKey: monthKey, viewMode: "month" },
    { staleTime: 0, refetchOnWindowFocus: true }
  );
  const daily = Array.isArray(data?.daily) ? data.daily : [];
  const logoutDates = new Set(data?.logoutDates ?? []);
  const totalRevenue = daily.reduce((s, d) => s + d.revenue, 0);
  const totalHours   = daily.reduce((s, d) => s + d.loginHours, 0);
  const totalProfit  = daily.reduce((s, d) => s + d.profit, 0);
  const totalCalls   = daily.reduce((s, d) => s + d.totalCalls, 0);
  const [y, m] = monthKey.split("-");
  const monthLabel = new Date(parseInt(y), parseInt(m)-1).toLocaleString("en-US", { month:"long", year:"numeric" });

  if (isLoading) return (
    <div className="flex items-center justify-center py-16">
      <div className="w-5 h-5 border-2 rounded-full animate-spin" style={{ borderColor: BRAND, borderTopColor: "transparent" }} />
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        {[
          { label: "Revenue",     value: `$${totalRevenue.toLocaleString(undefined,{maximumFractionDigits:2})}`, color: totalRevenue > 0 ? "oklch(0.55 0.18 145)" : theme.textMuted },
          { label: "Profit",      value: `$${totalProfit.toLocaleString(undefined,{maximumFractionDigits:2})}`,  color: totalProfit >= 0 ? "oklch(0.55 0.18 145)" : "#ef4444" },
          { label: "Login Hours", value: fmtHM(totalHours), color: theme.text },
          { label: "Total Calls", value: totalCalls.toString(), color: theme.text },
        ].map(c => (
          <div key={c.label} className="rounded-xl p-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
            <p className="text-xs" style={{ color: theme.textMuted }}>{c.label}</p>
            <p className="text-lg font-bold mt-0.5" style={{ color: c.color }}>{c.value}</p>
          </div>
        ))}
      </div>
      {daily.length === 0 ? (
        <div className="rounded-xl p-8 text-center" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
          <p className="text-sm" style={{ color: theme.textMuted }}>No data for {monthLabel}</p>
        </div>
      ) : (
        <div className="rounded-xl overflow-hidden" style={{ border: `1px solid ${theme.cardBorder}` }}>
          <div className="px-4 py-2.5 text-xs font-semibold" style={{ background: theme.cardBg, color: theme.textMuted }}>
            {monthLabel} — {daily.length} days logged
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr style={{ background: theme.inputBg, borderBottom: `1px solid ${theme.cardBorder}` }}>
                  {["Date","Login Hrs","Revenue","Profit","Calls",""].map(h => (
                    <th key={h} className="px-3 py-2 text-left font-medium" style={{ color: theme.textMuted }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {daily.map((d, i) => {
                  const isLogout = logoutDates.has(d.date);
                  const bg = i % 2 === 0 ? theme.cardBg : theme.inputBg;
                  return (
                    <tr key={d.date} style={{ background: bg, borderBottom: `1px solid ${theme.cardBorder}` }}>
                      <td className="px-3 py-2 font-medium" style={{ color: theme.text }}>{d.date}</td>
                      <td className="px-3 py-2" style={{ color: theme.text }}>{fmtHM(d.loginHours)}</td>
                      <td className="px-3 py-2 font-semibold" style={{ color: d.revenue > 0 ? "oklch(0.55 0.18 145)" : theme.textMuted }}>
                        {d.revenue > 0 ? `$${d.revenue.toLocaleString(undefined,{maximumFractionDigits:2})}` : "—"}
                      </td>
                      <td className="px-3 py-2" style={{ color: d.profit >= 0 ? "oklch(0.55 0.18 145)" : "#ef4444" }}>
                        {d.profit !== 0 ? `$${d.profit.toLocaleString(undefined,{maximumFractionDigits:2})}` : "—"}
                      </td>
                      <td className="px-3 py-2" style={{ color: theme.textMuted }}>{d.totalCalls || "—"}</td>
                      <td className="px-3 py-2">
                        {isLogout && <span className="text-[10px] px-1.5 py-0.5 rounded" style={{ background: "#fee2e2", color: "#b91c1c" }}>logout</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// Batch 38: the agent's own FORMAL warnings (issued from their profile in the Hub), with a count.
const FORMAL_WARNING_LABEL: Record<string, string> = {
  verbal: "Verbal warning", written: "Written warning", final: "Final warning", investigation: "Investigation", deduction: "Deduction",
};
function MyWarningsCard({ theme }: { theme: Theme }) {
  const { data: warnings = [], isLoading, isError, refetch } = trpc.warnings.mine.useQuery();
  const ack = trpc.warnings.acknowledgeMine.useMutation({ onSuccess: () => refetch() });
  if (isLoading) return null;
  if (isError) {
    return (
      <div className="rounded-xl p-4 border mb-4" style={{ background: theme.cardBg, borderColor: theme.cardBorder }}>
        <p className="text-sm" style={{ color: theme.text }}>Your warnings could not be loaded.</p>
        <button className="mt-2 text-xs font-medium px-3 py-1.5 rounded-lg border" style={{ borderColor: theme.cardBorder, color: theme.text }} onClick={() => refetch()}>Try again</button>
      </div>
    );
  }
  const open = warnings.filter(w => !w.acknowledged).length;
  return (
    <div className="rounded-xl p-4 border mb-4" style={{ background: theme.cardBg, borderColor: theme.cardBorder }}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-sm font-semibold" style={{ color: theme.text }}>Formal warnings</p>
        <span className="text-xs font-medium px-2 py-0.5 rounded-full border" style={{ borderColor: theme.cardBorder, color: warnings.length ? "#ef4444" : theme.textMuted }}>
          {warnings.length === 0 ? "None" : `${warnings.length} total${open ? ` · ${open} to acknowledge` : ""}`}
        </span>
      </div>
      {warnings.length === 0 ? (
        <p className="text-xs mt-2" style={{ color: theme.textMuted }}>You have no formal warnings.</p>
      ) : (
        <div className="mt-3 space-y-3">
          {warnings.map(w => (
            <div key={w.id} className="rounded-lg p-3 border" style={{ borderColor: theme.cardBorder }}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold" style={{ color: "#ef4444" }}>{FORMAL_WARNING_LABEL[w.warningType] ?? w.warningType}</span>
                <span className="text-xs" style={{ color: theme.textFaint }}>
                  {new Date(Number(w.issuedAt)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  {w.issuedBy ? ` · from ${w.issuedBy}` : ""}
                </span>
              </div>
              <p className="text-sm mt-1 whitespace-pre-wrap" style={{ color: theme.text }}>{w.reason}</p>
              {w.policy && (
                <p className="text-xs mt-1" style={{ color: theme.textMuted }}>
                  {w.policy.violationLabel} · time number {w.policy.occurrence} that month · {w.policy.actionTaken}{w.policy.kpiPct > 0 ? ` · conduct KPI −${w.policy.kpiPct}%` : ""}
                </p>
              )}
              {w.acknowledged ? (
                <p className="text-xs mt-2" style={{ color: theme.textMuted }}>
                  ✓ Acknowledged{w.acknowledgedAt ? ` on ${new Date(Number(w.acknowledgedAt)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}
                </p>
              ) : (
                <button
                  className="mt-2 text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors"
                  style={{ borderColor: theme.cardBorder, color: theme.text }}
                  disabled={ack.isPending}
                  onClick={() => ack.mutate({ id: w.id })}
                >
                  {ack.isPending ? "Saving…" : "I acknowledge this warning"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Batch 47: what the client said about this agent in the weekly meeting.
const FEEDBACK_TONE: Record<string, { label: string; color: string }> = {
  positive: { label: "Positive", color: "#16a34a" },
  neutral: { label: "Neutral", color: "#64748b" },
  needs_improvement: { label: "Needs improvement", color: "#d97706" },
};
function MyClientFeedbackCard({ theme, showEmpty = false }: { theme: Theme; showEmpty?: boolean }) {
  const { data: rows = [], isLoading, isError, refetch } = trpc.clientFeedback.mine.useQuery();
  if (isLoading) return null;
  if (isError) {
    return (
      <div className="rounded-xl p-4 border mb-4" style={{ background: theme.cardBg, borderColor: theme.cardBorder }}>
        <p className="text-sm" style={{ color: theme.text }}>Client feedback could not be loaded.</p>
        <button className="mt-2 text-xs font-medium px-3 py-1.5 rounded-lg border" style={{ borderColor: theme.cardBorder, color: theme.text }} onClick={() => refetch()}>Try again</button>
      </div>
    );
  }
  if (rows.length === 0) {
    // On a full portal the card appears once the client has said something. On a restricted portal this tab can
    // otherwise be blank, so it says plainly that nothing has been written yet.
    if (!showEmpty) return null;
    return (
      <div className="rounded-xl p-4 border mb-4" style={{ background: theme.cardBg, borderColor: theme.cardBorder }}>
        <p className="text-sm font-semibold" style={{ color: theme.text }}>Client feedback</p>
        <p className="text-xs mt-1" style={{ color: theme.textMuted }}>No client feedback has been written for you yet. It appears here week by week.</p>
      </div>
    );
  }
  return (
    <div className="rounded-xl p-4 border mb-4" style={{ background: theme.cardBg, borderColor: theme.cardBorder }}>
      <p className="text-sm font-semibold" style={{ color: theme.text }}>Client feedback</p>
      <p className="text-xs" style={{ color: theme.textMuted }}>What the client said about your work, week by week.</p>
      <div className="mt-3 space-y-3">
        {rows.map(r => {
          const tone = FEEDBACK_TONE[r.sentiment] ?? FEEDBACK_TONE.neutral!;
          return (
            <div key={r.id} className="rounded-lg p-3 border" style={{ borderColor: theme.cardBorder }}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold" style={{ color: theme.text }}>Week of {new Date(`${r.weekOf}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full border" style={{ borderColor: tone.color, color: tone.color }}>{tone.label}</span>
              </div>
              {(() => {
                // Batch 59: constructive format — Overview, Areas of strength, Areas of improvement.
                const parts = parseFeedback(r.feedback);
                if (!parts.structured) return <p className="text-sm mt-1 whitespace-pre-wrap" style={{ color: theme.text }}>{r.feedback}</p>;
                return FEEDBACK_SECTIONS.filter(sec => parts[sec.key]).map(sec => (
                  <div key={sec.key} className="mt-2">
                    <p className="text-xs font-semibold" style={{ color: theme.textMuted }}>{sec.heading}</p>
                    <p className="text-sm whitespace-pre-wrap" style={{ color: theme.text }}>{parts[sec.key]}</p>
                  </div>
                ));
              })()}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AgentCommentsTab({ theme, restricted = false }: { theme: Theme; restricted?: boolean }) {
  return (
    <>
      <MyClientFeedbackCard theme={theme} showEmpty={restricted} />
      <MyWarningsCard theme={theme} />
      {/* A restricted portal shows what is addressed to the employee (client feedback, warnings) and nothing more. */}
      {!restricted && <AgentCommentsList theme={theme} />}
    </>
  );
}

function AgentCommentsList({ theme }: { theme: Theme }) {
  const { data: comments = [], isLoading, refetch } = trpc.agentComments.listMine.useQuery();
  const acknowledge = trpc.agentComments.acknowledge.useMutation({ onSuccess: () => refetch() });

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map(i => (
          <div key={i} className="h-20 rounded-xl animate-pulse" style={{ background: theme.surface }} />
        ))}
      </div>
    );
  }

  if (comments.length === 0) {
    return (
      <div className="text-center py-16">
        <Bell className="w-10 h-10 mx-auto mb-3 opacity-30" style={{ color: theme.textFaint }} />
        <p className="font-medium" style={{ color: theme.text }}>No comments yet</p>
        <p className="text-sm mt-1" style={{ color: theme.textMuted }}>Your manager will post notes or feedback here.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm mb-4" style={{ color: theme.textMuted }}>
        Comments and feedback from your management team.
      </p>
      {comments.map((c) => {
        const tag = c.tag as keyof typeof COMMENT_TAG_CONFIG;
        const cfg = COMMENT_TAG_CONFIG[tag] ?? COMMENT_TAG_CONFIG.note;
        return (
          <div
            key={c.id}
            className="rounded-xl p-4 border"
            style={{ background: theme.cardBg, borderColor: theme.cardBorder }}
          >
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              <span className={`text-xs font-medium px-2 py-0.5 rounded-full border ${cfg.color} ${cfg.border}`}>
                {cfg.label}
              </span>
              <span className="text-xs" style={{ color: theme.textMuted }}>from {c.adminName}</span>
              <span className="text-xs" style={{ color: theme.textFaint }}>
                {new Date(c.createdAt).toLocaleDateString("en-US", {
                  month: "short", day: "numeric", year: "numeric",
                  hour: "2-digit", minute: "2-digit",
                })}
              </span>
            </div>
            <p className="text-sm whitespace-pre-wrap" style={{ color: theme.text }}>{c.content}</p>
            {tag === "warning" && (
              (c as { acknowledgedAt?: number | null }).acknowledgedAt ? (
                <p className="text-xs mt-2" style={{ color: theme.textMuted }}>
                  ✓ Acknowledged on {new Date(Number((c as { acknowledgedAt?: number | null }).acknowledgedAt)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                </p>
              ) : (
                <button
                  className="mt-2 text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors"
                  style={{ borderColor: theme.cardBorder, color: theme.text }}
                  disabled={acknowledge.isPending}
                  onClick={() => acknowledge.mutate({ id: c.id })}
                >
                  {acknowledge.isPending ? "Saving…" : "I acknowledge this warning"}
                </button>
              )
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── Commission Tracker Tab ───────────────────────────────────────────────────
function CommissionTrackerTab({ theme }: { theme: Theme }) {
  const currentCycleKey = (() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`; })();
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);

  // Fetch available leaderboard cycles from DB (replaces hardcoded 6-month list)
  const { data: leaderboardCycles = [] } = trpc.commission.getLeaderboardCycles.useQuery();
  // Default to latest available cycle, fall back to current month
  const [selectedCycle, setSelectedCycle] = useState<string>(currentCycleKey);
  const [cycleInitialized, setCycleInitialized] = useState(false);
  // Once cycles load, update selectedCycle to the latest one
  useEffect(() => {
    const cyc = leaderboardCycles as { cycleKey: string; performanceMonth: string | null }[];
    if (!cycleInitialized && cyc.length > 0) {
      setSelectedCycle(cyc[0].cycleKey);
      setCycleInitialized(true);
    }
  }, [leaderboardCycles, cycleInitialized]);
  const effectiveCycle = selectedCycle;

  // Available months for commission data
  const { data: availableMonths = [], isLoading: loadingMonths } =
    trpc.cycleTracker.getMyCommissionMonthsAgent.useQuery();

  const activeMonth = selectedMonth ?? availableMonths[0] ?? (() => {
    const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`;
  })();

  const monthIdx = availableMonths.indexOf(activeMonth);
  const prevMonth = availableMonths[monthIdx + 1] ?? null;
  const nextMonth = availableMonths[monthIdx - 1] ?? null;

  // Commission data for selected month
  const { data: commData, isLoading: loadingComm } =
    trpc.cycleTracker.getMyCommissionMonthAgent.useQuery(
      { month: activeMonth },
      { enabled: !!activeMonth }
    );

  // Client logouts
  const { data: logouts = [], isLoading: loadingLogouts } =
    trpc.cycleTracker.getMyClientLogoutsAgent.useQuery(undefined, { staleTime: 0, refetchOnWindowFocus: true });

  // Quality flags (QA results — visible to the agent only, never affects pay)
  const { data: qualityFlags = [], isLoading: loadingQuality } =
    trpc.cycleTracker.getMyQualityFlagsAgent.useQuery(undefined, { staleTime: 0, refetchOnWindowFocus: true });

  // Campaign ranking for selected cycle (own stats)
  const { data: ranking, isLoading: loadingRanking } =
    trpc.cycleTracker.getMyCampaignRankingAgent.useQuery(
      { cycleKey: effectiveCycle },
      { enabled: !!effectiveCycle }
    );

  // Full leaderboard for selected cycle (all agents)
  const { data: fullLeaderboard = [], isLoading: loadingLeaderboard } =
    trpc.commission.getFullLeaderboardAgent.useQuery(
      { cycleKey: effectiveCycle },
      { enabled: !!effectiveCycle }
    );

  // Find own row in leaderboard (uses existing myTraineeCode from below)
  // myCommissionEgp and myRank computed after fullLeaderboard loads

  // My own crdts for highlighting
  const { data: myProfile } = trpc.workforce.getMyProfile.useQuery();
  const myCrdts = (myProfile as { crdts?: string } | null)?.crdts ?? null;
  const myTraineeCode = (myProfile as { traineeCode?: string } | null)?.traineeCode ?? null;

  // Upcoming commission records for this agent — keyed by CRDTS (matches the commissions table)
  const { data: upcomingCommissions = [] } = trpc.commission.getMyUpcomingCommission.useQuery(
    undefined,
    { enabled: !!myCrdts }
  );
  const pendingCommissions = useMemo(() => (upcomingCommissions as Array<{ id: number; paymentCycle: string; commissionEgp: string | null; performanceMonth: string | null; paymentStatus: string | null }>)
    .filter(c => c.paymentStatus !== "paid"), [upcomingCommissions]);

  // Leaderboard campaign tab state
  const [leaderboardCampaign, setLeaderboardCampaign] = useState<string>("all");

  // Derive unique campaign names from leaderboard data
  const leaderboardCampaigns = useMemo(() => ["all", ...Array.from(new Set((fullLeaderboard as Array<{ campaignName: string }>).map(r => r.campaignName))).sort()], [fullLeaderboard]);

  // Filtered leaderboard rows
  type LeaderboardRow = { rank: number; crdts: string; alias: string; campaignName: string; profit: number; revenue: number; loginHours: number; revPerHr: number; commissionEgp: number };
  const allLeaderboardRows = fullLeaderboard as LeaderboardRow[];
  const filteredLeaderboard = useMemo(() => leaderboardCampaign === "all"
    ? allLeaderboardRows
    : allLeaderboardRows.filter(r => r.campaignName === leaderboardCampaign), [allLeaderboardRows, leaderboardCampaign]);

  // My own row in the leaderboard (for showing profit/rank from uploaded file)
  const myLeaderboardRow = useMemo(() => allLeaderboardRows.find(
    r => (myCrdts && r.crdts === myCrdts) || (myTraineeCode && r.crdts === myTraineeCode)
  ) ?? null, [allLeaderboardRows, myCrdts, myTraineeCode]);

  function formatMonthLabel(m: string) {
    const [y, mo] = m.split("-");
    return new Date(parseInt(y), parseInt(mo) - 1).toLocaleString("en-US", { month: "long", year: "numeric" });
  }

  function fmtNum(v: unknown, suffix = "") {
    if (v == null) return "—";
    const n = typeof v === "number" ? v : parseFloat(String(v));
    if (isNaN(n)) return "—";
    return n.toLocaleString("en-EG", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + suffix;
  }

  const rows = (commData?.rows ?? []) as Array<{
    date: string; loginHours: string | null; totalCalls: number | null;
    revenue: string | null; cost: string | null; profit: string | null; revPerHr: string | null;
  }>;
  const totals = commData?.totals ?? { loginHours: 0, totalCalls: 0, revenue: 0, cost: 0, profit: 0 };

  // Group logouts by cycle
  const { logoutsByCycle, logoutCycles } = useMemo(() => {
    const grouped = logouts.reduce((acc, l) => {
      const key = l.cycleKey ?? "unknown";
      if (!acc[key]) acc[key] = [];
      acc[key].push(l);
      return acc;
    }, {} as Record<string, typeof logouts>);
    return { logoutsByCycle: grouped, logoutCycles: Object.keys(grouped).sort().reverse() };
  }, [logouts]);

  const rankColor = ranking?.rank === 1 ? "oklch(0.75 0.18 55)" : ranking?.rank && ranking.rank <= 3 ? "oklch(0.65 0.15 142)" : theme.text;

  return (
    <div className="space-y-4">
      {/* Help banner */}
      <div className="rounded-xl p-4 flex gap-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <BarChart2 className="w-5 h-5 mt-0.5 flex-shrink-0" style={{ color: BRAND }} />
        <div>
          <p className="text-sm font-semibold mb-0.5" style={{ color: theme.text }}>Commission Tracker</p>
          <p className="text-xs leading-relaxed" style={{ color: theme.textFaint }}>View your daily performance stats by month, campaign ranking, and client logout history.</p>
        </div>
      </div>

      {/* ── Upcoming Commission Card ── */}
      {pendingCommissions.length > 0 && (
        <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${BRAND}44` }}>
          <div className="px-4 py-3 flex items-center gap-2" style={{ borderBottom: `1px solid ${BRAND}22`, background: `${BRAND}0d` }}>
            <DollarSign className="w-4 h-4" style={{ color: BRAND }} />
            <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: BRAND }}>Upcoming Commission</p>
          </div>
          <div className="divide-y" style={{ borderColor: theme.cardBorder }}>
            {pendingCommissions.map(c => {
              const amount = parseFloat(c.commissionEgp ?? "0");
              const [y, mo] = c.paymentCycle.split("-");
              // Payroll month M pays on the 1st of M+1 (e.g. the July cycle pays 1 Aug), so add a month.
              const payDate = new Date(parseInt(y), parseInt(mo), 1).toLocaleString("en-US", { month: "long", year: "numeric" });
              return (
                <div key={c.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-semibold" style={{ color: theme.text }}>
                      {c.performanceMonth ? `Commission — ${c.performanceMonth}` : "Commission"}
                    </p>
                    <p className="text-xs mt-0.5" style={{ color: theme.textFaint }}>Due on 1st {payDate} payslip</p>
                  </div>
                  <div className="text-right">
                    <p className="text-base font-bold" style={{ color: BRAND }}>EGP {amount.toLocaleString("en-EG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}</p>
                    <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: "oklch(0.75 0.18 55 / 0.15)", color: "oklch(0.65 0.18 55)" }}>Pending</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Section 1: Monthly Performance ── */}
      <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
          <div className="flex items-center gap-2">
            <DollarSign className="w-4 h-4" style={{ color: BRAND }} />
            <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>Monthly Performance</p>
          </div>
          {/* Month navigation */}
          <div className="flex items-center gap-2">
            <button disabled={!prevMonth} onClick={() => setSelectedMonth(prevMonth!)}
              className="h-7 w-7 rounded-lg flex items-center justify-center disabled:opacity-30"
              style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}`, color: theme.text }}>&#8249;</button>
            <span className="text-xs font-medium min-w-[110px] text-center" style={{ color: theme.text }}>
              {loadingMonths ? "…" : formatMonthLabel(activeMonth)}
            </span>
            <button disabled={!nextMonth} onClick={() => setSelectedMonth(nextMonth!)}
              className="h-7 w-7 rounded-lg flex items-center justify-center disabled:opacity-30"
              style={{ background: theme.surface, border: `1px solid ${theme.surfaceBorder}`, color: theme.text }}>&#8250;</button>
          </div>
        </div>

        {loadingComm ? (
          <div className="h-32 animate-pulse" style={{ background: theme.surface }} />
        ) : rows.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm" style={{ color: theme.textFaint }}>No data for this month.</div>
        ) : (
          <>
            {/* Totals row */}
            <div className="grid grid-cols-3 gap-3 px-4 py-3" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
              {[
                { label: "Login Hours", value: fmtHM(totals.loginHours) },
                { label: "Revenue", value: `$${fmtNum(totals.revenue)}` },
                { label: "Profit", value: `$${fmtNum(totals.profit)}` },
              ].map(({ label, value }) => (
                <div key={label} className="text-center">
                  <p className="text-xs" style={{ color: theme.textFaint }}>{label}</p>
                  <p className="text-sm font-semibold mt-0.5" style={{ color: theme.text }}>{value}</p>
                </div>
              ))}
            </div>
            {/* Daily rows */}
            <div className="overflow-x-auto max-h-56">
              <table className="w-full text-xs">
                <thead className="sticky top-0" style={{ background: theme.surface }}>
                  <tr style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
                    {["Date", "Login Hrs", "Revenue", "Cost", "Profit", "Rev/Hr"].map(h => (
                      <th key={h} className="text-left px-3 py-2 font-medium" style={{ color: theme.textFaint }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
                      <td className="px-3 py-2 font-mono" style={{ color: theme.textMuted }}>{r.date}</td>
                      <td className="px-3 py-2" style={{ color: theme.text }}>{fmtHM(r.loginHours)}</td>
                      <td className="px-3 py-2" style={{ color: theme.text }}>${fmtNum(r.revenue)}</td>
                      <td className="px-3 py-2" style={{ color: theme.text }}>${fmtNum(r.cost)}</td>
                      <td className="px-3 py-2 font-medium" style={{ color: parseFloat(String(r.profit ?? 0)) >= 0 ? "oklch(0.55 0.18 145)" : "#ef4444" }}>
                        ${fmtNum(r.profit)}
                      </td>
                      <td className="px-3 py-2" style={{ color: theme.textMuted }}>${fmtNum(r.revPerHr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Section 2: Campaign Leaderboard */}
      <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        {/* Header */}
        <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
          <div className="flex items-center gap-2">
            <Trophy className="w-4 h-4" style={{ color: "oklch(0.75 0.18 55)" }} />
            <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>Campaign Leaderboard</p>
          </div>
          <select
            value={effectiveCycle}
            onChange={e => { setSelectedCycle(e.target.value); setLeaderboardCampaign("all"); }}
            className="text-xs rounded-lg px-2 py-1 border"
            style={{ background: theme.surface, borderColor: theme.surfaceBorder, color: theme.text }}
          >
            {(leaderboardCycles as { cycleKey: string; performanceMonth: string | null }[]).length > 0
              ? (() => {
                  const seen = new Set<string>();
                  return (leaderboardCycles as { cycleKey: string; performanceMonth: string | null }[]).filter(c => {
                    const label = (c.performanceMonth || formatMonthLabel(c.cycleKey)).trim().toLowerCase();
                    if (seen.has(label)) return false;
                    seen.add(label);
                    return true;
                  }).map(c => (
                    <option key={c.cycleKey} value={c.cycleKey}>{c.performanceMonth || formatMonthLabel(c.cycleKey)}</option>
                  ));
                })()
              : recentMonths(6).map(k => <option key={k} value={k}>{formatMonthLabel(k)}</option>)
            }
          </select>
        </div>

        {/* My stats summary — sourced from uploaded leaderboard data */}
        {(myLeaderboardRow || ranking) && (() => {
          // Prefer leaderboard row (from uploaded commission file) over cycleStats ranking
          const myRank = myLeaderboardRow?.rank ?? ranking?.rank ?? null;
          const myProfit = myLeaderboardRow != null ? Number(myLeaderboardRow.profit) : Number(ranking?.profit ?? 0);
          const myCommission = myLeaderboardRow != null ? Number(myLeaderboardRow.commissionEgp) : 0;
          const totalAgents = allLeaderboardRows.length > 0 ? allLeaderboardRows.length : (ranking?.total ?? 0);
          const campaignLabel = myLeaderboardRow?.campaignName ?? ranking?.campaignName ?? null;
          const rankMedal = myRank === 1 ? "🥇" : myRank === 2 ? "🥈" : myRank === 3 ? "🥉" : myRank != null ? `#${myRank}` : "—";
          const rankDisplayColor = myRank != null && myRank <= 3 ? "oklch(0.75 0.18 55)" : rankColor;
          const fmtMoneySummary = (v: number) => v < 0 ? `-$${fmtNum(Math.abs(v))}` : `$${fmtNum(v)}`;
          return (
            <div className="px-4 py-3 flex items-center gap-6 flex-wrap" style={{ borderBottom: `1px solid ${theme.cardBorder}`, background: theme.surface }}>
              {/* Commission as hero */}
              <div className="flex-1 min-w-[140px]">
                <p className="text-xs" style={{ color: theme.textFaint }}>Your Commission This Cycle</p>
                {myCommission > 0 ? (
                  <p className="text-3xl font-bold mt-0.5" style={{ color: "oklch(0.55 0.18 145)" }}>EGP {fmtNum(myCommission)}</p>
                ) : (
                  <p className="text-3xl font-bold mt-0.5" style={{ color: theme.textMuted }}>EGP 0</p>
                )}
                {myCommission === 0 && <p className="text-xs mt-0.5" style={{ color: theme.textFaint }}>Not yet uploaded for this cycle</p>}
              </div>
              <div>
                <p className="text-xs" style={{ color: theme.textFaint }}>Your Rank</p>
                <p className="text-xl font-bold" style={{ color: rankDisplayColor }}>
                  {rankMedal}
                  {totalAgents > 0 && <span className="text-sm font-normal ml-1" style={{ color: theme.textFaint }}>/ {totalAgents}</span>}
                </p>
              </div>
              <div>
                <p className="text-xs" style={{ color: theme.textFaint }}>Your Profit</p>
                <p className="text-base font-semibold" style={{ color: myProfit < 0 ? "#ef4444" : theme.text }}>{fmtMoneySummary(myProfit)}</p>
              </div>
              {campaignLabel && (
                <div className="ml-auto">
                  <span className="text-xs px-2 py-1 rounded-full font-medium" style={{ background: `${BRAND}22`, color: BRAND }}>{campaignLabel}</span>
                </div>
              )}
            </div>
          );
        })()}

        {/* Campaign tabs */}
        {leaderboardCampaigns.length > 1 && (
          <div className="flex gap-1 px-4 pt-3 pb-1 flex-wrap">
            {leaderboardCampaigns.map(c => (
              <button key={c} onClick={() => setLeaderboardCampaign(c)}
                className="text-xs px-3 py-1 rounded-full font-medium transition-colors"
                style={{
                  background: leaderboardCampaign === c ? BRAND : theme.surface,
                  color: leaderboardCampaign === c ? "#fff" : theme.textMuted,
                  border: `1px solid ${leaderboardCampaign === c ? BRAND : theme.surfaceBorder}`,
                }}>
                {c === "all" ? "All Campaigns" : c}
              </button>
            ))}
          </div>
        )}

        {/* Leaderboard table */}
        {loadingLeaderboard ? (
          <div className="h-32 animate-pulse m-4 rounded-lg" style={{ background: theme.surface }} />
        ) : filteredLeaderboard.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm" style={{ color: theme.textFaint }}>No data for this cycle yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
                  <th className="px-4 py-2 text-left font-semibold" style={{ color: theme.textFaint }}>Rank</th>
                  <th className="px-4 py-2 text-left font-semibold" style={{ color: theme.textFaint }}>Alias</th>
                  <th className="px-4 py-2 text-left font-semibold" style={{ color: theme.textFaint }}>Campaign</th>
                  <th className="px-4 py-2 text-right font-semibold" style={{ color: theme.textFaint }}>Profit ($)</th>
                </tr>
              </thead>
              <tbody>
                {filteredLeaderboard.map((row, idx) => {
                  const isMe = (myCrdts && row.crdts === myCrdts) ||
                    (myTraineeCode && row.crdts === myTraineeCode);
                  const medal = row.rank === 1 ? "🥇" : row.rank === 2 ? "🥈" : row.rank === 3 ? "🥉" : null;
                  const fmtMoney = (v: number) => v < 0 ? `-$${fmtNum(Math.abs(v))}` : `$${fmtNum(v)}`;
                  const profitColor = (v: number) => v < 0 ? "#ef4444" : "oklch(0.65 0.15 142)";
                  const commAmt = Number(row.commissionEgp ?? 0);
                  return (
                    <tr key={`${row.crdts}-${row.campaignName}`}
                      style={{
                        background: isMe ? `${BRAND}18` : idx % 2 === 0 ? "transparent" : `${theme.surface}88`,
                        border: isMe ? `1px solid ${BRAND}44` : undefined,
                      }}>
                      <td className="px-4 py-2.5 font-bold" style={{ color: row.rank <= 3 ? "oklch(0.75 0.18 55)" : theme.textMuted }}>
                        {medal ? <span>{medal} #{row.rank}</span> : `#${row.rank}`}
                      </td>
                      <td className="px-4 py-2.5 font-medium" style={{ color: theme.text }}>
                        {row.alias}
                        {isMe && <span className="ml-1.5 text-xs px-1.5 py-0.5 rounded-full font-semibold" style={{ background: `${BRAND}33`, color: BRAND }}>You</span>}
                      </td>
                      <td className="px-4 py-2.5" style={{ color: theme.textMuted }}>{row.campaignName}</td>
                      <td className="px-4 py-2.5 text-right font-semibold" style={{ color: profitColor(Number(row.profit)) }}>{fmtMoney(Number(row.profit))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Section 3: Client Logouts ── */}
      <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <div className="px-4 py-3 flex items-center gap-2" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
          <PhoneOff className="w-4 h-4" style={{ color: "#ef4444" }} />
          <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>Logout Summary</p>
          {logouts.length > 0 && (
            <span className="ml-auto text-xs font-bold px-2 py-0.5 rounded-full" style={{ background: "oklch(0.55 0.22 25 / 0.15)", color: "#ef4444" }}>
              {logouts.length} total
            </span>
          )}
        </div>
        {loadingLogouts ? (
          <div className="h-24 animate-pulse" style={{ background: theme.surface }} />
        ) : logouts.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium" style={{ color: "oklch(0.55 0.18 145)" }}>No logouts on record.</p>
            <p className="text-xs mt-1" style={{ color: theme.textFaint }}>Keep up the great work!</p>
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: theme.cardBorder }}>
            {logoutCycles.map(cycle => (
              <div key={cycle} className="px-4 py-3">
                <p className="text-xs font-semibold mb-2 flex items-center justify-between" style={{ color: theme.textMuted }}>
                  <span>{formatMonthLabel(cycle)}</span>
                  <span style={{ color: "#ef4444" }}>{logoutsByCycle[cycle].length} logout{logoutsByCycle[cycle].length === 1 ? "" : "s"}</span>
                </p>
                <div className="space-y-1">
                  {logoutsByCycle[cycle].map((l, i) => (
                    <div key={i} className="flex items-center gap-3 text-xs rounded-lg px-3 py-2"
                      style={{ background: "oklch(0.55 0.22 25 / 0.08)", border: "1px solid oklch(0.55 0.22 25 / 0.2)" }}>
                      <PhoneOff className="w-3 h-3 flex-shrink-0" style={{ color: "#ef4444" }} />
                      <span className="font-mono" style={{ color: theme.textMuted }}>{l.date}</span>
                      <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: "oklch(0.55 0.22 25 / 0.15)", color: "#ef4444" }}>Logged Out</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Section 4: Quality (QA results — visible only, never affects pay) ── */}
      <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <div className="px-4 py-3 flex items-center gap-2" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
          <AlertCircle className="w-4 h-4" style={{ color: "#f59e0b" }} />
          <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>Quality (QA)</p>
          {qualityFlags.length > 0 && (
            <span className="ml-auto text-xs font-bold px-2 py-0.5 rounded-full" style={{ background: "oklch(0.7 0.15 75 / 0.15)", color: "#f59e0b" }}>
              {qualityFlags.length} flagged
            </span>
          )}
        </div>
        {loadingQuality ? (
          <div className="h-24 animate-pulse" style={{ background: theme.surface }} />
        ) : qualityFlags.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium" style={{ color: "oklch(0.55 0.18 145)" }}>No quality flags on record.</p>
            <p className="text-xs mt-1" style={{ color: theme.textFaint }}>Keep up the great work!</p>
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: theme.cardBorder }}>
            {(qualityFlags as Array<{ date: string; violation: string | null; score: string | null; deductionEgp: string | null }>).map((q, i) => (
              <div key={i} className="px-4 py-3 flex items-center gap-3 text-xs">
                <AlertCircle className="w-3 h-3 flex-shrink-0" style={{ color: "#f59e0b" }} />
                <span className="font-mono" style={{ color: theme.textMuted }}>{q.date}</span>
                <span className="flex-1" style={{ color: theme.text }}>{q.violation || "—"}</span>
                {q.score != null && String(q.score) !== "" && (
                  <span className="text-xs px-1.5 py-0.5 rounded" style={{ background: theme.surface, color: theme.textMuted }}>{Math.round(Number(q.score))}/100</span>
                )}
                {q.deductionEgp != null && Number(q.deductionEgp) > 0 && (
                  <span className="text-xs px-1.5 py-0.5 rounded font-semibold" style={{ background: "oklch(0.7 0.15 75 / 0.15)", color: "#f59e0b" }}>−{Math.round(Number(q.deductionEgp))} EGP</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Performance History Tab ──────────────────────────────────────────────────
type PerfHistoryCycle = { cycleKey: string; loginHours: number; totalCalls: number; revenue: number; profit: number; days: number; revPerHr: number; };
function PerformanceHistoryTab({ theme }: { theme: Theme }) {
  const { data: rawCycles = [], isLoading } = trpc.cycleTracker.getMyPerformanceHistoryAgent.useQuery();
  const cycles = rawCycles as PerfHistoryCycle[];
  const [selectedCycle, setSelectedCycle] = useState<string | null>(null);
  const activeCycle = selectedCycle ?? (cycles[0]?.cycleKey ?? null);

  const { data: dailyData, isLoading: loadingDaily } = trpc.cycleTracker.getMyDailyStats.useQuery(
    { cycleKey: activeCycle! },
    { enabled: !!activeCycle }
  );

  function fmtEGP(v: number | null | undefined) {
    if (v == null) return "—";
    return `EGP ${Number(v).toLocaleString("en-EG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  }
  function fmtHr(v: number | null | undefined) {
    if (v == null) return "—";
    return fmtHM(Number(v));
  }

  return (
    <div className="space-y-4">
      {/* Help banner */}
      <div className="rounded-xl p-4 flex gap-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <TrendingUp className="w-5 h-5 mt-0.5 flex-shrink-0" style={{ color: BRAND }} />
        <div>
          <p className="text-sm font-semibold mb-0.5" style={{ color: theme.text }}>Performance History</p>
          <p className="text-xs leading-relaxed" style={{ color: theme.textFaint }}>
            Your per-cycle performance summary — revenue, calls, login hours, and daily breakdown.
          </p>
        </div>
      </div>

      {/* Month Summary Table */}
      {cycles.length > 0 && (
        <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
          <div className="px-4 py-3" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
            <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>Month Summary</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr style={{ background: theme.surface, borderBottom: `1px solid ${theme.cardBorder}` }}>
                  {["Cycle","Days","Login Hrs","Revenue","Cost","Profit","Rev/Hr"].map(h => (
                    <th key={h} className="px-3 py-2 text-right font-medium first:text-left" style={{ color: theme.textFaint }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(cycles as Array<{ cycleKey: string; loginHours: number; totalCalls: number; revenue: number; profit: number; days: number; revPerHr: number; cost?: number }>).map((c,i) => (
                  <tr key={c.cycleKey} style={{ borderBottom: `1px solid ${theme.cardBorder}`, background: i%2===0 ? "transparent" : theme.surface }}>
                    <td className="px-3 py-2 font-semibold font-mono" style={{ color: theme.text }}>{c.cycleKey}</td>
                    <td className="px-3 py-2 text-right" style={{ color: theme.textMuted }}>{c.days}</td>
                    <td className="px-3 py-2 text-right" style={{ color: theme.textMuted }}>{fmtHr(c.loginHours)}</td>
                    <td className="px-3 py-2 text-right font-semibold" style={{ color: "oklch(0.55 0.18 145)" }}>{fmtEGP(c.revenue)}</td>
                    <td className="px-3 py-2 text-right" style={{ color: "#ef4444" }}>{fmtEGP(c.cost ?? (c.revenue - c.profit))}</td>
                    <td className="px-3 py-2 text-right font-bold" style={{ color: c.profit >= 0 ? "oklch(0.55 0.18 145)" : "#ef4444" }}>{fmtEGP(c.profit)}</td>
                    <td className="px-3 py-2 text-right" style={{ color: theme.textMuted }}>{fmtEGP(c.revPerHr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Cycle selector */}
      <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <div className="px-4 py-3 flex items-center justify-between" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
          <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>All Cycles</p>
        </div>
        {isLoading ? (
          <div className="h-24 animate-pulse" style={{ background: theme.surface }} />
        ) : cycles.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm" style={{ color: theme.textFaint }}>No performance data yet.</div>
        ) : (
          <div className="divide-y" style={{ borderColor: theme.cardBorder }}>
            {(cycles as Array<{ cycleKey: string; loginHours: number; totalCalls: number; revenue: number; profit: number; days: number; revPerHr: number }>).map(c => (
              <button
                key={c.cycleKey}
                onClick={() => setSelectedCycle(c.cycleKey === activeCycle ? null : c.cycleKey)}
                className="w-full px-4 py-3 flex items-center justify-between text-left transition-all"
                style={{
                  background: c.cycleKey === activeCycle ? "oklch(0.32 0.18 28 / 0.08)" : "transparent",
                  borderLeft: c.cycleKey === activeCycle ? `3px solid ${BRAND}` : "3px solid transparent",
                }}
              >
                <div>
                  <p className="text-sm font-semibold" style={{ color: theme.text }}>{c.cycleKey}</p>
                  <p className="text-xs mt-0.5" style={{ color: theme.textFaint }}>{c.days} days · {fmtHr(c.loginHours)} login</p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-bold" style={{ color: "oklch(0.55 0.18 145)" }}>{fmtEGP(c.revenue)}</p>
                  <p className="text-xs" style={{ color: theme.textFaint }}>{fmtEGP(c.revPerHr)}/hr</p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Charts for selected cycle */}
      {activeCycle && dailyData && dailyData.daily.length > 0 && (() => {
        const days = dailyData.daily as Array<{ date: string; loginHours: number; revenue: number; totalCalls: number; profit: number }>;
        let cumul = 0;
        const chartData = days.map(d => { cumul += d.profit; return { date: d.date.slice(5), profit: d.profit, cumul: Math.round(cumul*100)/100, hours: d.loginHours }; });
        const maxProfit = Math.max(...chartData.map(d => Math.abs(d.profit)), 1);
        const bestDay  = days.reduce((a,b) => b.profit > a.profit ? b : a, days[0]);
        const worstDay = days.reduce((a,b) => b.profit < a.profit ? b : a, days[0]);
        return (
          <div className="space-y-4">
            {/* Personal Bests */}
            <div className="grid grid-cols-3 gap-3">
              {[
                { label: "Best Day", value: fmtEGP(bestDay.profit), sub: bestDay.date, positive: true },
                { label: "Worst Day", value: fmtEGP(worstDay.profit), sub: worstDay.date, positive: worstDay.profit >= 0 },
                { label: "Most Hours", value: fmtHM(Math.max(...days.map(d=>d.loginHours))), sub: days.reduce((a,b)=>b.loginHours>a.loginHours?b:a,days[0]).date, positive: true },
              ].map((card,i) => (
                <div key={i} className="rounded-xl p-3" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
                  <p className="text-[10px] uppercase tracking-wider mb-1" style={{ color: theme.textFaint }}>{card.label}</p>
                  <p className="text-base font-bold" style={{ color: card.positive ? "oklch(0.55 0.18 145)" : "#ef4444" }}>{card.value}</p>
                  <p className="text-[10px] mt-0.5 font-mono" style={{ color: theme.textMuted }}>{card.sub}</p>
                </div>
              ))}
            </div>

            {/* Daily Profit Bar Chart */}
            <div className="rounded-xl p-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
              <p className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: theme.textFaint }}>Daily Profit</p>
              <div className="flex items-end gap-1 h-24 overflow-x-auto">
                {chartData.map((d,i) => {
                  const h = Math.abs(d.profit) / maxProfit * 100;
                  const isPos = d.profit >= 0;
                  return (
                    <div key={i} className="flex flex-col items-center gap-0.5 flex-shrink-0" style={{ minWidth: 14 }} title={`${d.date}: ${fmtEGP(d.profit)}`}>
                      {isPos && <div style={{ height: `${h}%`, minHeight: 2, width: 10, background: "oklch(0.55 0.18 145)", borderRadius: 2 }} />}
                      <div style={{ width: 1, height: 2, background: theme.cardBorder }} />
                      {!isPos && <div style={{ height: `${h}%`, minHeight: 2, width: 10, background: "#ef4444", borderRadius: 2 }} />}
                    </div>
                  );
                })}
              </div>
              <p className="text-[10px] mt-2" style={{ color: theme.textFaint }}>Green = profitable · Red = below cost</p>
            </div>

            {/* Cumulative Profit Trend */}
            <div className="rounded-xl p-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
              <p className="text-xs font-semibold uppercase tracking-wider mb-3" style={{ color: theme.textFaint }}>Cumulative Profit Trend</p>
              <div className="relative h-20 overflow-x-auto">
                <svg width={Math.max(chartData.length * 20, 200)} height="80" style={{ overflow: "visible" }}>
                  {(() => {
                    const vals = chartData.map(d => d.cumul);
                    const minV = Math.min(...vals, 0);
                    const maxV = Math.max(...vals, 0.01);
                    const range = maxV - minV || 1;
                    const pts = vals.map((v,i) => `${i*20+10},${60 - ((v-minV)/range)*50}`).join(" ");
                    const zeroY = 60 - ((0-minV)/range)*50;
                    return <>
                      <line x1="0" y1={zeroY} x2={chartData.length*20} y2={zeroY} stroke={theme.cardBorder} strokeWidth="1" strokeDasharray="4,2"/>
                      <polyline points={pts} fill="none" stroke={vals[vals.length-1] >= 0 ? "oklch(0.55 0.18 145)" : "#ef4444"} strokeWidth="2"/>
                      {vals.map((v,i) => <circle key={i} cx={i*20+10} cy={60-((v-minV)/range)*50} r="3" fill={v>=0?"oklch(0.55 0.18 145)":"#ef4444"} aria-label={`${chartData[i].date}: ${fmtEGP(v)}`}/>)}
                    </>;
                  })()}
                </svg>
              </div>
              <div className="flex justify-between text-[10px] mt-1" style={{ color: theme.textFaint }}>
                <span>{chartData[0]?.date}</span>
                <span className="font-bold" style={{ color: chartData[chartData.length-1]?.cumul >= 0 ? "oklch(0.55 0.18 145)" : "#ef4444" }}>
                  Final: {fmtEGP(chartData[chartData.length-1]?.cumul)}
                </span>
                <span>{chartData[chartData.length-1]?.date}</span>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Daily breakdown for selected cycle */}
      {activeCycle && (
        <div className="rounded-xl overflow-hidden" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
          <div className="px-4 py-3 flex items-center gap-2" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
            <Activity className="w-4 h-4" style={{ color: BRAND }} />
            <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: theme.textFaint }}>
              Daily Breakdown — {activeCycle}
            </p>
          </div>
          {loadingDaily ? (
            <div className="h-24 animate-pulse" style={{ background: theme.surface }} />
          ) : !dailyData || dailyData.daily.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm" style={{ color: theme.textFaint }}>No daily data for this cycle.</div>
          ) : (
            <>
              {/* Logout warning */}
              {dailyData.logoutDates.length > 0 && (
                <div className="px-4 py-2 flex items-center gap-2 text-xs"
                  style={{ background: "oklch(0.55 0.22 25 / 0.08)", borderBottom: `1px solid ${theme.cardBorder}` }}>
                  <PhoneOff className="w-3.5 h-3.5 flex-shrink-0" style={{ color: "#ef4444" }} />
                  <span style={{ color: "#ef4444" }}>
                    {dailyData.logoutDates.length} client logout{dailyData.logoutDates.length !== 1 ? "s" : ""} this cycle:&nbsp;
                    {dailyData.logoutDates.join(", ")}
                  </span>
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${theme.cardBorder}`, background: theme.surface }}>
                      <th className="px-4 py-2 text-left font-medium" style={{ color: theme.textFaint }}>Date</th>
                      <th className="px-4 py-2 text-right font-medium" style={{ color: theme.textFaint }}>Login Hrs</th>
                      <th className="px-4 py-2 text-right font-medium" style={{ color: theme.textFaint }}>Revenue</th>
                      <th className="px-4 py-2 text-right font-medium" style={{ color: theme.textFaint }}>Profit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(dailyData.daily as Array<{ date: string; loginHours: number; revenue: number; totalCalls: number; profit: number }>).map(d => {
                      const isLogout = dailyData.logoutDates.includes(d.date);
                      return (
                        <tr key={d.date} style={{
                          borderBottom: `1px solid ${theme.cardBorder}`,
                          background: isLogout ? "oklch(0.55 0.22 25 / 0.06)" : "transparent",
                        }}>
                          <td className="px-4 py-2 font-mono flex items-center gap-1.5" style={{ color: theme.text }}>
                            {d.date}
                            {isLogout && <span className="text-[10px] px-1.5 py-0.5 rounded font-medium" style={{ background: "oklch(0.55 0.22 25 / 0.15)", color: "#ef4444" }}>Logout</span>}
                          </td>
                          <td className="px-4 py-2 text-right" style={{ color: theme.textMuted }}>{fmtHr(d.loginHours)}</td>
                          <td className="px-4 py-2 text-right font-semibold" style={{ color: "oklch(0.55 0.18 145)" }}>{fmtEGP(d.revenue)}</td>
                          <td className="px-4 py-2 text-right" style={{ color: theme.textMuted }}>{fmtEGP(d.profit)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Unified Performance Tab (Cycle / Calendar Month / All-Time) ──────────────
/**
 * MyRecords — the agent's own adherence / quality / coaching / OT, synced
 * nightly from the sheets. DISPLAY ONLY: their payslip is calculated separately,
 * so nothing here changes their pay.
 */
/** Tanis Academy — the agent's assigned courses and their progress. */
/** Tanis Academy — the agent's own training home. */
function AcademyTab({ theme, traineeCode }: { theme: Theme; traineeCode?: string | null }) {
  const [view, setView] = useState<"courses" | "english">("courses");
  return (
    <div className="space-y-5">
      <div className="rounded-xl p-4 flex items-start gap-3" style={{ background: `${BRAND}12`, border: `1px solid ${BRAND}33` }}>
        <GraduationCap className="w-4 h-4 mt-0.5 shrink-0" style={{ color: BRAND }} />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold" style={{ color: BRAND }}>Tanis Academy</p>
          <p className="text-xs mt-0.5" style={{ color: theme.textMuted }}>Your training courses and progress.</p>
        </div>
        <button onClick={() => setView(view === "english" ? "courses" : "english")}
          className="text-xs px-3 py-1.5 rounded-lg shrink-0"
          style={view === "english" ? { background: BRAND, color: "#fff" } : { background: theme.inputBg, color: theme.textMuted }}>
          🇬🇧 English Level
        </button>
      </div>
      {view === "courses" ? <MyCourses theme={theme} /> : <EnglishLevelQuiz theme={theme} traineeCode={traineeCode ?? undefined} />}
    </div>
  );
}

function MyCourses({ theme }: { theme: Theme }) {
  const utils = trpc.useUtils();
  const { data } = trpc.academy.myCourses.useQuery();
  const complete = trpc.academy.completeModule.useMutation({
    onSuccess: () => utils.academy.myCourses.invalidate(),
  });
  const [openId, setOpenId] = useState<number | null>(null);

  type A = { id: number; courseId: number; status: string; dueDate: string | null; score: number | null };
  type C = { id: number; title: string; description: string | null; category: string | null; isMandatory: boolean; passMark: number | null };
  type M = { id: number; courseId: number; title: string; contentType: string; contentUrl: string | null; body: string | null };
  type P = { moduleId: number };

  const assignments = (data?.assignments ?? []) as A[];
  const courses = (data?.courses ?? []) as C[];
  const modules = (data?.modules ?? []) as M[];
  const doneIds = new Set(((data?.progress ?? []) as P[]).map(p => p.moduleId));
  if (assignments.length === 0) {
    return (
      <div className="rounded-2xl p-8 text-center" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
        <p className="text-sm font-medium" style={{ color: theme.text }}>No courses assigned yet.</p>
        <p className="text-xs mt-1" style={{ color: theme.textMuted }}>Training assigned to you will appear here.</p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl p-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
      <p className="text-sm font-semibold mb-1" style={{ color: theme.text }}>My Courses</p>
      <p className="text-xs mb-3" style={{ color: theme.textMuted }}>Training assigned to you.</p>

      <div className="space-y-2">
        {assignments.map(a => {
          const course = courses.find(c => c.id === a.courseId);
          if (!course) return null;
          const mods = modules.filter(m => m.courseId === course.id).sort((x, y) => x.id - y.id);
          const done = mods.filter(m => doneIds.has(m.id)).length;
          const pct = mods.length ? Math.round((done / mods.length) * 100) : 0;
          const open = openId === course.id;
          return (
            <div key={a.id} className="rounded-xl p-3" style={{ border: `1px solid ${theme.cardBorder}` }}>
              <button className="w-full text-left" onClick={() => setOpenId(open ? null : course.id)}>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium" style={{ color: theme.text }}>
                      {course.title}
                      {course.isMandatory && <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded-full" style={{ background: "#fee2e2", color: "#b91c1c" }}>Required</span>}
                    </p>
                    <p className="text-xs" style={{ color: theme.textMuted }}>
                      {done}/{mods.length} modules{a.dueDate ? ` · due ${a.dueDate}` : ""}
                    </p>
                  </div>
                  <span className="text-xs font-bold shrink-0" style={{ color: pct === 100 ? "#16a34a" : theme.text }}>{pct}%</span>
                </div>
                <div className="h-1.5 rounded-full mt-2 overflow-hidden" style={{ background: theme.inputBg }}>
                  <div className="h-full rounded-full" style={{ width: `${pct}%`, background: pct === 100 ? "#16a34a" : BRAND }} />
                </div>
              </button>

              {open && (
                <div className="mt-3 pt-2 space-y-1.5" style={{ borderTop: `1px solid ${theme.cardBorder}` }}>
                  {mods.length === 0 && <p className="text-xs" style={{ color: theme.textMuted }}>No modules yet.</p>}
                  {mods.map(m => {
                    const isDone = doneIds.has(m.id);
                    return (
                      <div key={m.id} className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs" style={{ color: theme.text }}>{m.title}</p>
                          {m.contentUrl && (
                            <a href={m.contentUrl} target="_blank" rel="noreferrer" className="text-[11px] underline" style={{ color: BRAND }}>
                              Open {m.contentType}
                            </a>
                          )}
                        </div>
                        <button
                          disabled={isDone || complete.isPending}
                          onClick={() => complete.mutate({ courseId: course.id, moduleId: m.id })}
                          className="text-[11px] px-2 py-1 rounded-lg shrink-0"
                          style={{ background: isDone ? "#dcfce7" : BRAND, color: isDone ? "#166534" : "#fff" }}>
                          {isDone ? "Done" : "Mark done"}
                        </button>
                      </div>
                    );
                  })}

                  {(course.passMark ?? 0) > 0 && (
                    <AgentQuiz
                      theme={theme}
                      courseId={course.id}
                      passMark={course.passMark ?? 0}
                      modulesDone={mods.length > 0 && done >= mods.length}
                      status={a.status}
                      savedScore={a.score}
                    />
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Agent-facing assessment: unlocks after all modules are done. Questions come
 *  from getQuiz (answers stripped); grading is server-side in submitQuiz.
 *  Passing (score >= passMark) completes the course; failing allows retakes. */
function AgentQuiz({ theme, courseId, passMark, modulesDone, status, savedScore }: {
  theme: Theme; courseId: number; passMark: number; modulesDone: boolean; status: string; savedScore: number | null;
}) {
  const utils = trpc.useUtils();
  const [taking, setTaking] = useState(false);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [result, setResult] = useState<null | { score: number; passed: boolean; correctCount: number; totalQuestions: number }>(null);

  const { data: quiz, isLoading } = trpc.academy.getQuiz.useQuery({ courseId }, { enabled: taking });
  const submit = trpc.academy.submitQuiz.useMutation({
    onSuccess: (r) => { setResult(r); utils.academy.myCourses.invalidate(); },
  });

  const passed = status === "completed";
  const boxStyle = { borderTop: `1px dashed ${theme.cardBorder}` };

  // Already passed — show the badge, nothing else to do.
  if (passed) {
    return (
      <div className="pt-2 mt-1" style={boxStyle}>
        <div className="rounded-lg px-3 py-2 flex items-center gap-2" style={{ background: "#dcfce7" }}>
          <ClipboardCheck className="w-4 h-4 shrink-0" style={{ color: "#166534" }} />
          <p className="text-xs font-medium" style={{ color: "#166534" }}>
            Assessment passed{savedScore != null ? ` — ${savedScore}%` : ""} (pass mark {passMark}%)
          </p>
        </div>
      </div>
    );
  }

  // Modules not finished yet — assessment locked.
  if (!modulesDone) {
    return (
      <div className="pt-2 mt-1" style={boxStyle}>
        <p className="text-[11px]" style={{ color: theme.textMuted }}>
          🔒 Final assessment unlocks when all modules are done · pass mark {passMark}%
        </p>
      </div>
    );
  }

  // Result screen (just submitted).
  if (result) {
    return (
      <div className="pt-2 mt-1" style={boxStyle}>
        <div className="rounded-lg px-3 py-3 text-center" style={{ background: result.passed ? "#dcfce7" : "#fee2e2" }}>
          <p className="text-2xl font-bold" style={{ color: result.passed ? "#166534" : "#b91c1c" }}>{result.score}%</p>
          <p className="text-xs mt-0.5" style={{ color: result.passed ? "#166534" : "#b91c1c" }}>
            {result.correctCount}/{result.totalQuestions} correct · pass mark {passMark}%
          </p>
          <p className="text-xs font-semibold mt-1" style={{ color: result.passed ? "#166534" : "#b91c1c" }}>
            {result.passed ? "Passed — course complete! 🎉" : "Not passed — review the modules and try again."}
          </p>
          {!result.passed && (
            <button className="text-[11px] px-3 py-1.5 rounded-lg mt-2 text-white" style={{ background: BRAND }}
              onClick={() => { setResult(null); setAnswers({}); }}>
              Retake assessment
            </button>
          )}
        </div>
      </div>
    );
  }

  // Not started yet.
  if (!taking) {
    return (
      <div className="pt-2 mt-1" style={boxStyle}>
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px]" style={{ color: theme.textMuted }}>
            Final assessment · pass mark {passMark}%
            {savedScore != null ? ` · last attempt ${savedScore}%` : ""}
          </p>
          <button className="text-[11px] px-3 py-1.5 rounded-lg text-white shrink-0" style={{ background: BRAND }}
            onClick={() => setTaking(true)}>
            {savedScore != null ? "Retake assessment" : "Take assessment"}
          </button>
        </div>
      </div>
    );
  }

  // Taking the quiz.
  const questions = quiz?.questions ?? [];
  const allAnswered = questions.length > 0 && questions.every(q => answers[q.id] != null);

  return (
    <div className="pt-2 mt-1 space-y-3" style={boxStyle}>
      {isLoading ? (
        <p className="text-xs" style={{ color: theme.textMuted }}>Loading assessment…</p>
      ) : questions.length === 0 ? (
        <p className="text-xs" style={{ color: theme.textMuted }}>No questions in this assessment yet — check back later.</p>
      ) : (
        <>
          <p className="text-xs font-semibold" style={{ color: theme.text }}>
            Final assessment — {questions.length} question{questions.length === 1 ? "" : "s"} · pass mark {passMark}%
          </p>
          {questions.map((q, qi) => (
            <div key={q.id}>
              <p className="text-xs font-medium mb-1.5" style={{ color: theme.text }}>{qi + 1}. {q.question}</p>
              <div className="space-y-1">
                {q.options.map((opt, oi) => {
                  const selected = answers[q.id] === oi;
                  return (
                    <button key={oi} type="button"
                      onClick={() => setAnswers({ ...answers, [q.id]: oi })}
                      className="w-full text-left text-xs px-2.5 py-1.5 rounded-lg"
                      style={{
                        border: `1px solid ${selected ? BRAND : theme.cardBorder}`,
                        background: selected ? `${BRAND}12` : "transparent",
                        color: selected ? BRAND : theme.text,
                        fontWeight: selected ? 600 : 400,
                      }}>
                      {String.fromCharCode(65 + oi)}. {opt}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px]" style={{ color: theme.textMuted }}>
              {Object.keys(answers).length}/{questions.length} answered
            </p>
            <button
              disabled={!allAnswered || submit.isPending}
              className="text-xs px-4 py-2 rounded-lg text-white font-semibold shrink-0 disabled:opacity-50"
              style={{ background: allAnswered ? BRAND : theme.textMuted }}
              onClick={() => submit.mutate({
                courseId,
                answers: questions.map(q => ({ questionId: q.id, answerIndex: answers[q.id] })),
              })}>
              {submit.isPending ? "Submitting…" : "Submit answers"}
            </button>
          </div>
          {submit.error && <p className="text-[11px]" style={{ color: "#b91c1c" }}>{submit.error.message}</p>}
        </>
      )}
    </div>
  );
}

function MyRecords({ theme, view }: { theme: Theme; view: "cycle" | "month" | "all" | "compare" }) {
  const { data } = trpc.agent.myRecords.useQuery();
  // Match the range toggle above exactly:
  //   cycle = the 26th→25th payroll cycle we're currently in
  //   month = the calendar month
  //   all   = everything
  const now = new Date();
  // String-key math: comparing Date objects dropped the 25th (the last day of
  // every cycle) because local-midnight cycleEnd < the row's UTC-parsed date.
  const pad = (n: number) => String(n).padStart(2, "0");
  const cs = now.getDate() >= 26
    ? { y: now.getFullYear(), m: now.getMonth() }
    : (now.getMonth() === 0 ? { y: now.getFullYear() - 1, m: 11 } : { y: now.getFullYear(), m: now.getMonth() - 1 });
  const ce = cs.m === 11 ? { y: cs.y + 1, m: 0 } : { y: cs.y, m: cs.m + 1 };
  const cycleStartKey = `${cs.y}-${pad(cs.m + 1)}-26`;
  const cycleEndKey = `${ce.y}-${pad(ce.m + 1)}-25`;
  const thisMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const inRange = (d: string) => {
    if (!d) return false;
    const key = d.slice(0, 10);
    if (view === "all") return true;
    if (view === "month") return key.slice(0, 7) === thisMonth;
    return key >= cycleStartKey && key <= cycleEndKey;
  };
  type V = { id: number; date: string; type: string; hours: string | null; deduction: string | null; description: string | null };
  type O = { id: number; date: string; otType: string; hours: string | null; egpAmount: string | null };
  type C = { id: number; sessionDate: string; sessionType: string | null; coachingHours: string | null; bonusAmount: string | null; notes: string | null };

  const adherence = (Array.isArray(data?.adherence) ? data.adherence as V[] : []).filter(r => inRange(r.date));
  const quality = (Array.isArray(data?.quality) ? data.quality as V[] : []).filter(r => inRange(r.date));
  const coaching = (Array.isArray(data?.coaching) ? data.coaching as C[] : []).filter(r => inRange(r.sessionDate));
  const ot = (Array.isArray(data?.ot) ? data.ot as O[] : []).filter(r => inRange(r.date));
  if (!adherence.length && !quality.length && !coaching.length && !ot.length) return null;

  const n = (v: unknown) => Number(v || 0);
  const Row = ({ label, sub, amount, positive }: { label: string; sub?: string | null; amount: number; positive: boolean }) => (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <p className="text-sm" style={{ color: theme.text }}>{label}</p>
        {sub && <p className="text-xs" style={{ color: theme.textMuted }}>{sub}</p>}
      </div>
      {amount > 0 && (
        <p className="text-sm font-semibold shrink-0" style={{ color: positive ? "#16a34a" : "#dc2626" }}>
          {positive ? "+" : "−"}{amount.toLocaleString()} EGP
        </p>
      )}
    </div>
  );

  const Section = ({ title, count, children }: { title: string; count: number; children: React.ReactNode }) =>
    count === 0 ? null : (
      <div className="mb-3">
        <p className="text-xs font-medium mb-1" style={{ color: theme.textMuted }}>{title} ({count})</p>
        {children}
      </div>
    );

  return (
    <div className="rounded-2xl p-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
      <p className="text-sm font-semibold mb-1" style={{ color: theme.text }}>My Records</p>
      <p className="text-xs mb-3" style={{ color: theme.textMuted }}>
        {view === "all" ? "All time." : view === "month" ? "This month." : "This cycle."} Adherence, quality, coaching and overtime.
      </p>

      <Section title="Overtime" count={ot.length}>
        {ot.slice(0, 10).map(o => (
          <Row key={`o${o.id}`} positive amount={n(o.egpAmount)}
            label={`Overtime ${o.otType}`} sub={`${o.date} · ${n(o.hours)} hrs`} />
        ))}
      </Section>

      <Section title="Coaching" count={coaching.length}>
        {coaching.slice(0, 10).map(c => (
          <Row key={`c${c.id}`} positive amount={n(c.bonusAmount)}
            label={c.sessionType || "Coaching"}
            sub={`${c.sessionDate}${c.coachingHours ? ` · ${n(c.coachingHours)} hrs` : ""}${c.notes ? ` · ${c.notes}` : ""}`} />
        ))}
      </Section>

      <Section title="Quality" count={quality.length}>
        {quality.slice(0, 10).map(v => (
          <Row key={`q${v.id}`} positive={false} amount={n(v.deduction)}
            label={v.type} sub={`${v.date}${v.hours ? ` · ${n(v.hours)} hrs` : ""}`} />
        ))}
      </Section>

      <Section title="Adherence" count={adherence.length}>
        {adherence.slice(0, 10).map(v => (
          <Row key={`a${v.id}`} positive={false} amount={n(v.deduction)}
            label={v.type} sub={`${v.date}${v.hours ? ` · ${n(v.hours)} hrs` : ""}`} />
        ))}
      </Section>
    </div>
  );
}

function PerformanceTab({ theme }: { theme: Theme }) {
  const [view, setView] = useState<"cycle" | "month" | "all" | "compare">("cycle");
  return (
    <div className="space-y-5">
      {/* Time-range toggle: This Cycle (salary basis) · This Month (commission basis) · All-Time */}
      <div className="inline-flex rounded-xl p-1 flex-wrap" style={{ background: theme.inputBg, border: `1px solid ${theme.cardBorder}` }}>
        {([["cycle", "This Cycle"], ["month", "This Month"], ["compare", "↔ Compare"], ["all", "All-Time"]] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setView(id)}
            className="px-4 py-1.5 rounded-lg text-sm font-medium transition-colors"
            style={{
              background: view === id ? BRAND : "transparent",
              color: view === id ? "#ffffff" : theme.textMuted,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {view === "cycle" && <PerformanceErrorBoundary theme={theme}><CycleTrackerTab theme={theme} /></PerformanceErrorBoundary>}
      {view === "month" && <ThisMonthView theme={theme} />}
      {view === "compare" && <MonthCompareView theme={theme} />}
      {view === "all" && <PerformanceErrorBoundary theme={theme}><PerformanceHistoryTab theme={theme} /></PerformanceErrorBoundary>}

      {/* Records sit BELOW the performance cards, filtered by the same range toggle */}
      <PerformanceErrorBoundary theme={theme}><MyRecords theme={theme} view={view} /></PerformanceErrorBoundary>
    </div>
  );
}

// ─── This Month (calendar month — the basis used for commission) ──────────────
function ThisMonthView({ theme }: { theme: Theme }) {
  // "This Cycle" shows an OT card, so this view gets one too — scoped to the
  // calendar month rather than the pay-cycle.
  const { data: myRec } = trpc.agent.myRecords.useQuery();
  const now = new Date();
  const [offset, setOffset] = useState(0); // 0 = current month, -1 = previous, etc.
  const sel = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const monthPrefix = `${sel.getFullYear()}-${String(sel.getMonth() + 1).padStart(2, "0")}`;
  // A calendar month spans two pay-cycles (26th→25th): days 1–25 live in the
  // cycle keyed to this month; days 26–end live in next month's cycle. We pull
  // both and filter to this calendar month's dates.
  const nextMonth = new Date(sel.getFullYear(), sel.getMonth() + 1, 1);
  const cycleA = monthPrefix;
  const cycleB = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, "0")}`;

  const qA = trpc.cycleTracker.getMyDailyStats.useQuery({ cycleKey: cycleA });
  const qB = trpc.cycleTracker.getMyDailyStats.useQuery({ cycleKey: cycleB });
  const loading = qA.isLoading || qB.isLoading;

  const rows = [...(qA.data?.daily ?? []), ...(qB.data?.daily ?? [])].filter(r => r.date.startsWith(monthPrefix));
  const hours = rows.reduce((s, r) => s + Number(r.loginHours ?? 0), 0);
  const revenue = rows.reduce((s, r) => s + Number(r.revenue ?? 0), 0);
  const profit = rows.reduce((s, r) => s + Number(r.profit ?? 0), 0);
  const cost = revenue - profit;
  const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
  const revPerHour = hours > 0 ? revenue / hours : 0;
  const monthLabel = sel.toLocaleString("en-US", { month: "long", year: "numeric" });
  const isCurrentMonth = offset === 0;
  const money = (v: number) => `$${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  return (
    <div className="space-y-6">
      {/* Commission-basis note */}
      <div className="rounded-xl p-4 flex items-start gap-3" style={{ background: `${BRAND}12`, border: `1px solid ${BRAND}33` }}>
        <TrendingUp className="w-4 h-4 mt-0.5 shrink-0" style={{ color: BRAND }} />
        <div>
          <p className="text-xs font-semibold" style={{ color: BRAND }}>Calendar Month</p>
          <p className="text-xs mt-0.5" style={{ color: theme.textMuted }}>Full calendar month totals — this is the basis used for commission.</p>
        </div>
      </div>

      {/* OT — this calendar month */}
      {(() => {
        const otM = ((myRec?.ot ?? []) as { id: number; date: string; otType: string; hours: string | null; egpAmount: string | null }[])
          .filter(o => (o.date || "").slice(0, 7) === monthPrefix);
        if (otM.length === 0) return null;
        const hrs = otM.reduce((a, o) => a + Number(o.hours || 0), 0);
        const egp = otM.reduce((a, o) => a + Number(o.egpAmount || 0), 0);
        return (
          <div className="rounded-2xl p-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
            <div className="flex items-center justify-between mb-2">
              <p className="text-sm font-semibold" style={{ color: theme.text }}>OT This Month</p>
              <p className="text-sm font-bold" style={{ color: "#16a34a" }}>+{fmtHM(hrs)} &middot; EGP {egp.toLocaleString()}</p>
            </div>
            <div className="space-y-1">
              {otM.map(o => (
                <div key={o.id} className="flex items-center justify-between text-xs">
                  <span style={{ color: theme.textMuted }}>{o.date} &middot; OT {o.otType}</span>
                  <span style={{ color: theme.text }}>{fmtHM(Number(o.hours || 0))} &middot; +{Number(o.egpAmount || 0).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Month selector */}
      <div className="flex items-center gap-3">
        <button onClick={() => setOffset(offset - 1)}
          className="h-8 w-8 rounded-lg flex items-center justify-center text-lg"
          style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>&#8249;</button>
        <span className="text-base font-semibold min-w-[180px] text-center" style={{ color: theme.text }}>
          {monthLabel}
          {isCurrentMonth && <span className="ml-2 text-xs font-normal px-2 py-0.5 rounded-full" style={{ background: `${BRAND}22`, color: BRAND }}>Current</span>}
        </span>
        <button disabled={isCurrentMonth} onClick={() => setOffset(offset + 1)}
          className="h-8 w-8 rounded-lg flex items-center justify-center text-lg disabled:opacity-30"
          style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}`, color: theme.text }}>&#8250;</button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16">
          <div className="w-6 h-6 border-2 rounded-full animate-spin" style={{ borderColor: BRAND, borderTopColor: "transparent" }} />
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 gap-2">
          <Activity className="w-10 h-10" style={{ color: theme.textFaint }} />
          <p className="text-sm" style={{ color: theme.textMuted }}>No data for {monthLabel}.</p>
        </div>
      ) : (
        <div className="rounded-xl p-5 space-y-4" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4" style={{ color: BRAND }} />
            <h3 className="font-semibold text-sm" style={{ color: theme.text }}>{monthLabel} — Performance</h3>
            <span className="text-xs" style={{ color: theme.textFaint }}>{rows.length} days</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {[
              { label: "Login Hours", value: fmtHM(hours) },
              { label: "Revenue", value: money(revenue) },
              { label: "Cost", value: money(cost) },
              { label: "Profit", value: money(profit) },
              { label: "Revenue / Hour", value: `$${revPerHour.toFixed(2)}` },
            ].map(({ label, value }) => (
              <div key={label} className="rounded-lg p-3" style={{ background: theme.inputBg }}>
                <div className="text-base font-bold" style={{ color: theme.text }}>{value}</div>
                <div className="text-xs mt-0.5" style={{ color: theme.textFaint }}>{label}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── CEFR English Level Assessment (diversified: Grammar · Vocab · Reading · Listening) ──

// ── Question bank — grouped by skill ──────────────────────────────────────────
// Each bucket has 30 questions; we randomly pick 15 per skill = 60 total per attempt.
// This means every agent sees a different mix and order.

type CefrQ = { q: string; opts: [string,string,string,string]; a: number; level: string; skill: "grammar"|"vocab"|"reading"|"listening" };

const GRAMMAR_BANK: CefrQ[] = [
  { q: "She ___ to work every day.", opts: ["walks","walk","is walk","are walking"], a: 0, level: "A1", skill: "grammar" },
  { q: "They ___ students at this school.", opts: ["are","is","am","be"], a: 0, level: "A1", skill: "grammar" },
  { q: "I ___ from Egypt.", opts: ["am","is","are","be"], a: 0, level: "A1", skill: "grammar" },
  { q: "There ___ a cat on the roof.", opts: ["is","are","am","be"], a: 0, level: "A1", skill: "grammar" },
  { q: "He ___ like coffee.", opts: ["doesn't","don't","isn't","aren't"], a: 0, level: "A2", skill: "grammar" },
  { q: "I ___ TV when she called.", opts: ["was watching","watched","am watching","watch"], a: 0, level: "A2", skill: "grammar" },
  { q: "She ___ been to London twice.", opts: ["has","have","had","is"], a: 0, level: "A2", skill: "grammar" },
  { q: "We ___ go to the beach tomorrow.", opts: ["are going to","go","goes","went"], a: 0, level: "A2", skill: "grammar" },
  { q: "If I study hard, I ___ pass the exam.", opts: ["will","would","am","could"], a: 0, level: "B1", skill: "grammar" },
  { q: "By 2020, she ___ worked here for ten years.", opts: ["had","has","have","was"], a: 0, level: "B1", skill: "grammar" },
  { q: "The report ___ by the team last week.", opts: ["was written","wrote","is written","writes"], a: 0, level: "B1", skill: "grammar" },
  { q: "I wish I ___ more time to study.", opts: ["had","have","has","am having"], a: 0, level: "B1", skill: "grammar" },
  { q: "Had she arrived earlier, she ___ the meeting.", opts: ["would have attended","will attend","has attended","attends"], a: 0, level: "B2", skill: "grammar" },
  { q: "Rarely ___ such commitment in a junior employee.", opts: ["do I see","I see","I do see","did I saw"], a: 0, level: "B2", skill: "grammar" },
  { q: "It is vital that every agent ___ the protocol.", opts: ["follow","follows","is following","followed"], a: 0, level: "B2", skill: "grammar" },
  { q: "I'd rather you ___ tell the manager just yet.", opts: ["didn't","don't","won't","haven't"], a: 0, level: "B2", skill: "grammar" },
  { q: "Scarcely ___ begun when the power went out.", opts: ["had the meeting","the meeting had","the meeting has","has the meeting"], a: 0, level: "C1", skill: "grammar" },
  { q: "The legislation requires that all data ___ encrypted.", opts: ["be","is","are","were"], a: 0, level: "C1", skill: "grammar" },
  { q: "Not only ___ the deadline, but he also exceeded targets.", opts: ["did he meet","he met","he did meet","met he"], a: 0, level: "C1", skill: "grammar" },
  { q: "Were I in your position, I ___ accept the offer.", opts: ["would","will","am going to","could"], a: 0, level: "C1", skill: "grammar" },
  { q: "___ he been informed, the error ___ avoided.", opts: ["Had / would have been","If / will be","Was / could be","Were / had been"], a: 0, level: "C2", skill: "grammar" },
  { q: "The report, ___ findings contradicted prior research, sparked debate.", opts: ["whose","which","that","what"], a: 0, level: "C2", skill: "grammar" },
  { q: "So complex ___ the problem ___ no single solution sufficed.", opts: ["was / that","is / that","were / that","was / as"], a: 0, level: "C2", skill: "grammar" },
  { q: "The committee insisted that the decision ___ reversed.", opts: ["be","is","was","were"], a: 0, level: "C2", skill: "grammar" },
  { q: "This is ___ most interesting book I have ever read.", opts: ["the","a","an","—"], a: 0, level: "A1", skill: "grammar" },
  { q: "She gave ___ honest answer.", opts: ["an","a","the","—"], a: 0, level: "A1", skill: "grammar" },
  { q: "He ___ working here since 2019.", opts: ["has been","is","have been","was"], a: 0, level: "B1", skill: "grammar" },
  { q: "The earlier you start, ___ you'll finish.", opts: ["the sooner","sooner","more soon","the more soon"], a: 0, level: "B1", skill: "grammar" },
  { q: "She ___ the contract before signing it.", opts: ["should have read","should read","should reads","should be reading"], a: 0, level: "B2", skill: "grammar" },
  { q: "Despite ___ thoroughly, they found no evidence.", opts: ["having searched","searched","to search","search"], a: 0, level: "C1", skill: "grammar" },
];

const VOCAB_BANK: CefrQ[] = [
  { q: "The opposite of 'hot' is:", opts: ["cold","warm","cool","chilly"], a: 0, level: "A1", skill: "vocab" },
  { q: "Choose the word that means 'very big':", opts: ["enormous","tiny","narrow","shallow"], a: 0, level: "A1", skill: "vocab" },
  { q: "A 'physician' is a type of:", opts: ["doctor","lawyer","teacher","pilot"], a: 0, level: "A2", skill: "vocab" },
  { q: "If something is 'urgent', it needs to be done:", opts: ["immediately","slowly","carefully","quietly"], a: 0, level: "A2", skill: "vocab" },
  { q: "The word 'annual' means:", opts: ["every year","every month","every day","every decade"], a: 0, level: "B1", skill: "vocab" },
  { q: "'Concise' writing is:", opts: ["brief and clear","long and detailed","creative","informal"], a: 0, level: "B1", skill: "vocab" },
  { q: "To 'escalate' a problem means to:", opts: ["make it more serious","solve it quickly","ignore it","document it"], a: 0, level: "B1", skill: "vocab" },
  { q: "A 'discrepancy' is:", opts: ["a difference or inconsistency","an agreement","a solution","a schedule"], a: 0, level: "B2", skill: "vocab" },
  { q: "'Pragmatic' means:", opts: ["practical","idealistic","creative","strict"], a: 0, level: "B2", skill: "vocab" },
  { q: "To 'mitigate' a risk means to:", opts: ["reduce it","ignore it","increase it","report it"], a: 0, level: "B2", skill: "vocab" },
  { q: "'Ambiguous' language is:", opts: ["unclear, open to interpretation","very precise","formal","technical"], a: 0, level: "B2", skill: "vocab" },
  { q: "An 'impediment' to progress is:", opts: ["an obstacle","an advantage","a shortcut","a resource"], a: 0, level: "C1", skill: "vocab" },
  { q: "'Corroborate' means to:", opts: ["confirm or support","contradict","analyse","dismiss"], a: 0, level: "C1", skill: "vocab" },
  { q: "To 'exacerbate' a situation means to:", opts: ["make it worse","improve it","document it","postpone it"], a: 0, level: "C1", skill: "vocab" },
  { q: "'Tenacious' describes someone who is:", opts: ["persistent","careless","indifferent","impulsive"], a: 0, level: "C1", skill: "vocab" },
  { q: "'Obfuscate' means to:", opts: ["make confusing","clarify","translate","summarise"], a: 0, level: "C2", skill: "vocab" },
  { q: "'Perspicacious' describes someone who is:", opts: ["shrewd and insightful","clumsy","talkative","stubborn"], a: 0, level: "C2", skill: "vocab" },
  { q: "A 'laconic' response is:", opts: ["very brief","very detailed","very emotional","very technical"], a: 0, level: "C2", skill: "vocab" },
  { q: "'Equivocate' means to:", opts: ["be deliberately vague","speak clearly","agree","disagree"], a: 0, level: "C2", skill: "vocab" },
  { q: "Choose the correct word: 'The manager will ___ the new policy.'", opts: ["implement","implicate","imply","impose"], a: 0, level: "B1", skill: "vocab" },
  { q: "Choose the correct word: 'We need to ___ our goals for next quarter.'", opts: ["reassess","reassure","reattach","reapply"], a: 0, level: "B1", skill: "vocab" },
  { q: "'Redundant' in the workplace means:", opts: ["no longer needed","promoted","transferred","experienced"], a: 0, level: "B2", skill: "vocab" },
  { q: "Something 'mandatory' is:", opts: ["required","optional","recommended","forbidden"], a: 0, level: "A2", skill: "vocab" },
  { q: "A 'reimbursement' is:", opts: ["money paid back","a bonus","a penalty","a salary"], a: 0, level: "B1", skill: "vocab" },
  { q: "'Coherent' communication is:", opts: ["logical and clear","emotional","brief","technical"], a: 0, level: "B1", skill: "vocab" },
  { q: "To 'comply' with rules means to:", opts: ["follow them","break them","question them","rewrite them"], a: 0, level: "A2", skill: "vocab" },
  { q: "'Transparent' behaviour in a company means:", opts: ["open and honest","secretive","competitive","efficient"], a: 0, level: "B1", skill: "vocab" },
  { q: "An 'incentive' is something that:", opts: ["motivates action","discourages action","delays action","documents action"], a: 0, level: "B1", skill: "vocab" },
  { q: "'Proficient' at a skill means:", opts: ["competent and skilled","a beginner","learning","unqualified"], a: 0, level: "B1", skill: "vocab" },
  { q: "A 'benchmark' in business is:", opts: ["a standard for comparison","a type of meeting","a financial report","a training module"], a: 0, level: "B2", skill: "vocab" },
];

const READING_BANK: CefrQ[] = [
  { q: "Read: 'The store opens at 9 AM and closes at 9 PM.' What time does the store close?", opts: ["9 PM","9 AM","10 PM","8 PM"], a: 0, level: "A1", skill: "reading" },
  { q: "Read: 'Please return the form by Friday.' When is the deadline?", opts: ["Friday","Monday","Thursday","Wednesday"], a: 0, level: "A1", skill: "reading" },
  { q: "Read: 'Agents must log in before 8:30 AM or their shift is marked late.' An agent logs in at 8:45 AM. Their shift is:", opts: ["marked late","on time","cancelled","extended"], a: 0, level: "A2", skill: "reading" },
  { q: "Read: 'Commission is paid on the 1st of every month for the previous month's sales.' Sales made in March are paid:", opts: ["on April 1st","on March 1st","on March 31st","on May 1st"], a: 0, level: "A2", skill: "reading" },
  { q: "Read: 'Attendance deductions apply after three unexcused absences in a cycle.' An agent has two unexcused absences. Are they deducted?", opts: ["No","Yes","Only if they are late","Only with manager approval"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'Quality scores below 70% result in a coaching session. Below 50% results in a formal warning.' An agent scores 65%. What happens?", opts: ["A coaching session","A formal warning","Nothing","Termination"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'OT at 1.5x applies on weekdays; 2x on weekends; 3x on public holidays.' An agent works extra hours on a Saturday. Their OT rate is:", opts: ["2x","1.5x","3x","1x"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'The bonus is paid only if the agent achieves 100% of their target AND maintains quality above 75%.' An agent hits 100% target but scores 70% quality. Do they get the bonus?", opts: ["No","Yes","Half of it","They are asked to retake the quality test"], a: 0, level: "B2", skill: "reading" },
  { q: "Read: 'In the event that a client disconnects a call within 30 seconds, it is classified as a short call and excluded from quality review.' A 25-second call is:", opts: ["excluded from quality review","included in quality review","counted as a rejection","flagged for coaching"], a: 0, level: "B2", skill: "reading" },
  { q: "Read: 'Agents who are consistently in the top 10% of their campaign for three consecutive cycles qualify for a senior nesting badge.' An agent ranked top 10% in cycles 1, 2, and 4 (not cycle 3). Do they qualify?", opts: ["No — cycles must be consecutive","Yes","They need one more cycle","They must re-apply"], a: 0, level: "B2", skill: "reading" },
  { q: "Read the email subject: 'ACTION REQUIRED: Submit your timesheet by EOD Friday.' What does 'EOD' most likely mean?", opts: ["End of day","End of deal","Every other day","Extension of deadline"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'The policy is subject to change without prior notice.' This means:", opts: ["The policy can change at any time","The policy never changes","You will always be told before changes","Changes require your approval"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'Agents are expected to maintain a professional demeanour at all times, including during breaks.' This means agents should:", opts: ["behave professionally even during breaks","only be professional during calls","only be professional when supervisors are present","relax completely during breaks"], a: 0, level: "B2", skill: "reading" },
  { q: "Read: 'Pursuant to clause 4.2, any modification to the scope of work requires written consent from both parties.' A verbal agreement to change the project scope:", opts: ["is not valid under this clause","is fully valid","is valid if witnessed","is valid for 30 days"], a: 0, level: "C1", skill: "reading" },
  { q: "Read: 'The moratorium on new hires is in effect until Q3.' This means:", opts: ["No new hiring until Q3","All hires must be approved by Q3","Hiring accelerates in Q3","Existing hires are affected in Q3"], a: 0, level: "C1", skill: "reading" },
  { q: "Read: 'Notwithstanding the foregoing, either party may terminate this agreement with 30 days written notice.' The phrase 'notwithstanding the foregoing' means:", opts: ["Despite what was said before","In addition to the above","As a result of the above","Subject to the above"], a: 0, level: "C2", skill: "reading" },
  { q: "Read: 'The findings are at best inconclusive and at worst misleading.' The author's attitude toward the findings is:", opts: ["skeptical","supportive","neutral","enthusiastic"], a: 0, level: "C2", skill: "reading" },
  { q: "Read: 'While revenue increased by 12%, profitability declined — a paradox attributable to disproportionate cost escalation.' Why did profitability decline?", opts: ["Costs grew faster than revenue","Revenue fell","Taxes increased","The team was reduced"], a: 0, level: "C2", skill: "reading" },
  { q: "Read: 'Please note that access to the building is restricted after 8 PM. Exceptions require prior approval from security.' Can an agent enter at 9 PM without approval?", opts: ["No","Yes","Only on weekdays","Only with their badge"], a: 0, level: "A2", skill: "reading" },
  { q: "Read: 'Your call will be recorded for quality and training purposes.' Why is the call recorded?", opts: ["For quality and training","For billing","For legal purposes","For the client's records"], a: 0, level: "A1", skill: "reading" },
  { q: "Read: 'All expenses must be submitted within 30 days of the purchase date.' An agent bought something on March 5th. The latest submission date is:", opts: ["April 4th","March 30th","April 5th","March 20th"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'The meeting was postponed indefinitely.' This means the meeting:", opts: ["has no new date yet","was cancelled permanently","was moved to next week","was moved online"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'Salary increments are discretionary and subject to performance review.' This means raises are:", opts: ["not guaranteed","guaranteed annually","fixed at 10%","based only on seniority"], a: 0, level: "B2", skill: "reading" },
  { q: "Read: 'In lieu of overtime pay, employees may elect to receive compensatory time off.' 'In lieu of' means:", opts: ["instead of","in addition to","because of","regardless of"], a: 0, level: "C1", skill: "reading" },
  { q: "Read: 'The audit revealed significant irregularities in the expense reports.' 'Irregularities' most likely refers to:", opts: ["errors or fraud","normal patterns","missing signatures","late submissions"], a: 0, level: "C1", skill: "reading" },
  { q: "Read: 'Agents should always use active listening techniques.' Active listening means:", opts: ["fully concentrating and responding thoughtfully","speaking more than the customer","interrupting to show engagement","taking notes only"], a: 0, level: "B1", skill: "reading" },
  { q: "Read a sign: 'Wet floor — proceed with caution.' What should you do?", opts: ["Walk carefully","Run to avoid the wet area","Do not enter","Clean the floor"], a: 0, level: "A1", skill: "reading" },
  { q: "Read: 'The client expressed dissatisfaction with the resolution time.' The client was unhappy about:", opts: ["how long it took to resolve their issue","the quality of the product","the agent's tone","the price"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'The new system is intuitive and requires minimal training.' 'Intuitive' means:", opts: ["easy to understand naturally","complex","technical","slow"], a: 0, level: "B1", skill: "reading" },
  { q: "Read: 'Staff are reminded that personal calls are prohibited during working hours.' An agent makes a personal call at 2 PM. This is:", opts: ["against the rules","allowed if brief","allowed on breaks","the manager's decision"], a: 0, level: "A2", skill: "reading" },
];

const LISTENING_BANK: CefrQ[] = [
  { q: "A customer says: 'I've been waiting for 20 minutes!' The best response is:", opts: ["'I'm so sorry for the wait. Let me help you right away.'","'That's not our fault.'","'Please hold again.'","'Other customers wait too.'"], a: 0, level: "A2", skill: "listening" },
  { q: "A caller says: 'I need to speak to a manager NOW.' You should:", opts: ["Acknowledge their frustration and offer to escalate","Hang up","Tell them to call back","Ask why they are angry"], a: 0, level: "A2", skill: "listening" },
  { q: "A caller says: 'I already explained this to someone else!' The best response:", opts: ["'I understand — let me pull up your account so you don't repeat yourself.'","'I wasn't the one you spoke to.'","'Please explain again.'","'I can't access other agents' notes.'"], a: 0, level: "B1", skill: "listening" },
  { q: "A customer says: 'Your competitor offers the same thing for less.' The best response:", opts: ["'I understand. Let me tell you what makes our offer unique.'","'Then go with them.'","'That's not accurate.'","'Price isn't everything.'"], a: 0, level: "B1", skill: "listening" },
  { q: "A caller says: 'I'm not interested.' You should:", opts: ["Acknowledge politely and ask if you can share one key benefit","Hang up immediately","Keep pushing with the same pitch","Transfer to another agent"], a: 0, level: "B1", skill: "listening" },
  { q: "A customer says: 'Can you call me back later?' You should:", opts: ["Confirm a specific time and call back then","Say yes and forget","Say no","Transfer them now"], a: 0, level: "A2", skill: "listening" },
  { q: "A caller sounds confused about pricing. The best approach:", opts: ["Slow down, use simpler language, and confirm understanding","Repeat the same explanation faster","Transfer to billing","Read the price list verbatim"], a: 0, level: "B1", skill: "listening" },
  { q: "A customer says: 'This is the third time I've called about the same issue.' The best response:", opts: ["Apologise sincerely and commit to a resolution this time","Explain company procedures","Ask them to be patient","Tell them to email instead"], a: 0, level: "B1", skill: "listening" },
  { q: "A manager says in a briefing: 'Going forward, all escalations must be documented in the CRM within 15 minutes.' What must agents do?", opts: ["Log escalations in CRM within 15 minutes","Email the manager within 15 minutes","Verbally inform a supervisor","Document at end of shift"], a: 0, level: "B1", skill: "listening" },
  { q: "A caller says: 'I didn't authorise this charge!' The FIRST thing you should do is:", opts: ["Acknowledge their concern and access their account","Deny the charge","Transfer immediately","Ask them to prove it"], a: 0, level: "B1", skill: "listening" },
  { q: "In a team meeting, the TL says: 'Stats are down this week — I need everyone to tighten up on talk time.' This means:", opts: ["Reduce how long calls take","Talk more on each call","Avoid taking calls","Record all calls manually"], a: 0, level: "B1", skill: "listening" },
  { q: "A customer says: 'I want to cancel.' The best first response:", opts: ["'I'm sorry to hear that. Can I ask what's prompted this?'","'I'll process that now.'","'Are you sure?'","'That will take 30 days.'"], a: 0, level: "B2", skill: "listening" },
  { q: "A colleague says: 'Can you cover my shift — it's a matter of urgency?' 'A matter of urgency' means:", opts: ["It is very important and time-sensitive","It is optional","It would be helpful","It can wait"], a: 0, level: "B1", skill: "listening" },
  { q: "Your manager says: 'This is a ballpark figure.' This means:", opts: ["It is an approximate estimate","It is an exact number","It is a minimum","It is a maximum"], a: 0, level: "B2", skill: "listening" },
  { q: "A client says: 'We need to get our ducks in a row before the launch.' This idiom means:", opts: ["Get organised and prepared","Hire more staff","Delay the launch","Contact more clients"], a: 0, level: "B2", skill: "listening" },
  { q: "A manager says: 'I want this handled proactively, not reactively.' This means:", opts: ["Anticipate issues before they happen","Only act when problems arise","Document issues after they occur","Wait for client complaints"], a: 0, level: "B2", skill: "listening" },
  { q: "During a call, a customer speaks very fast. You should:", opts: ["Politely ask them to repeat or slow down","Guess what they said","Put them on hold","Transfer immediately"], a: 0, level: "A2", skill: "listening" },
  { q: "A customer says: 'I'd like to flag a concern.' 'Flag' here means:", opts: ["raise or bring attention to","remove","forget","postpone"], a: 0, level: "B1", skill: "listening" },
  { q: "In a training session, the trainer says: 'This is a non-negotiable.' This means:", opts: ["It cannot be changed or argued","It can be discussed","It is optional","It is a suggestion"], a: 0, level: "B1", skill: "listening" },
  { q: "A caller says: 'I was misled by your agent.' The best response:", opts: ["'I apologise for any miscommunication. Let me review this with you.'","'That agent was wrong.'","'You must have misunderstood.'","'I can't speak for other agents.'"], a: 0, level: "B2", skill: "listening" },
  { q: "Your TL says: 'Keep it concise on calls — no fluff.' 'No fluff' means:", opts: ["Don't include unnecessary words","Speak quietly","Be more friendly","Add more detail"], a: 0, level: "B1", skill: "listening" },
  { q: "A customer says: 'I'm at the end of my rope.' This idiom means they are:", opts: ["very frustrated and out of patience","calling from a different location","about to hang up the phone","speaking quietly"], a: 0, level: "B2", skill: "listening" },
  { q: "A manager says: 'Let's table this discussion.' In a business context, this typically means:", opts: ["Postpone it for now","Start the discussion now","Cancel it entirely","Write it on the whiteboard"], a: 0, level: "C1", skill: "listening" },
  { q: "A caller says very quickly: 'I need-to-renew-my-policy-before-the-end-of-the-month.' The key information is:", opts: ["Renew policy before end of month","Cancel policy","Get a new policy","Call back next month"], a: 0, level: "A2", skill: "listening" },
  { q: "Your manager says in a meeting: 'We need to be more circumspect in how we handle complaints.' 'Circumspect' means:", opts: ["careful and thorough","quick","dismissive","formal"], a: 0, level: "C1", skill: "listening" },
  { q: "A client says: 'I expect a more robust solution.' 'Robust' here means:", opts: ["strong and reliable","faster","cheaper","simpler"], a: 0, level: "C1", skill: "listening" },
  { q: "A caller says: 'Your service is subpar.' This means:", opts: ["Below the expected standard","Above average","Average","Excellent"], a: 0, level: "B2", skill: "listening" },
  { q: "During onboarding, the trainer says: 'Don't go off-script unless you're confident.' This means:", opts: ["Follow the script unless you are experienced enough to deviate","Never improvise","Always improvise","Scripts are optional"], a: 0, level: "B1", skill: "listening" },
  { q: "A customer says: 'I want a word-for-word transcript of our conversation.' You should:", opts: ["Explain the process for requesting call recordings/transcripts","Deny the request","Read the call script","Put them on hold indefinitely"], a: 0, level: "B2", skill: "listening" },
  { q: "A TL says: 'Your AHT is creeping up — let's workshop it.' 'AHT' in a call centre context stands for:", opts: ["Average Handle Time","Agent Hour Total","After-Hours Threshold","Automated Help Tool"], a: 0, level: "B2", skill: "listening" },
];

/** Seeded shuffle using agent's traineeCode so each agent gets a consistent
 *  but different order on the same day — retakes use a timestamp seed for variety. */
function seededShuffle<T>(arr: T[], seed: string): T[] {
  const copy = [...arr];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  for (let i = copy.length - 1; i > 0; i--) {
    hash = (hash * 1664525 + 1013904223) >>> 0;
    const j = hash % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildQuiz(seed: string): CefrQ[] {
  const pick = (bank: CefrQ[], n: number) => seededShuffle(bank, seed + bank[0].skill).slice(0, n);
  return [
    ...pick(GRAMMAR_BANK, 15),
    ...pick(VOCAB_BANK, 15),
    ...pick(READING_BANK, 15),
    ...pick(LISTENING_BANK, 15),
  ];
}

function getCefrLevel(score: number): { level: string; color: string; desc: string } {
  if (score >= 57) return { level: "C2", color: "#7c3aed", desc: "Mastery — near-native fluency" };
  if (score >= 47) return { level: "C1", color: "#2563eb", desc: "Advanced — nuanced, effective use" };
  if (score >= 37) return { level: "B2", color: "#0891b2", desc: "Upper Intermediate — handles complex topics" };
  if (score >= 27) return { level: "B1", color: "#059669", desc: "Intermediate — manages everyday situations" };
  if (score >= 17) return { level: "A2", color: "#d97706", desc: "Elementary — basic familiar communication" };
  return { level: "A1", color: "#dc2626", desc: "Beginner — limited to very basic phrases" };
}

const SKILL_LABELS: Record<string, string> = {
  grammar: "📝 Grammar",
  vocab: "📚 Vocabulary",
  reading: "📖 Reading",
  listening: "🎧 Listening / Context",
};

function EnglishLevelQuiz({ theme, traineeCode }: { theme: Theme; traineeCode?: string }) {
  const seed = traineeCode ? traineeCode + new Date().toDateString() : String(Date.now());
  const [questions] = useState<CefrQ[]>(() => buildQuiz(seed));
  const [started, setStarted] = useState(false);
  const [answers, setAnswers] = useState<number[]>(Array(60).fill(-1));
  const [submitted, setSubmitted] = useState(false);

  const { data: cefrEnabled = true } = trpc.academy.getCefrEnabled.useQuery();
  const submitScore = trpc.academy.submitCefrScore.useMutation({
    // The result is still shown, but say clearly when it was NOT recorded (e.g. retake within 24h).
    onError: (e) => toast.error(`Your result was not saved: ${e.message}`),
  });

  const score = answers.filter((a, i) => a === questions[i]?.a).length;
  const cefr = getCefrLevel(score);
  const answered = answers.filter(a => a >= 0).length;
  const skills = ["grammar", "vocab", "reading", "listening"] as const;

  if (!cefrEnabled) return (
    <div className="py-12 text-center space-y-2">
      <p className="text-2xl">🔒</p>
      <p className="text-sm font-semibold" style={{ color: theme.text }}>English Assessment Unavailable</p>
      <p className="text-xs" style={{ color: theme.textMuted }}>This assessment has been temporarily disabled. Check back later.</p>
    </div>
  );

  if (!started) return (
    <div className="space-y-4 py-6 text-center">
      <div className="text-4xl">🇬🇧</div>
      <p className="text-sm font-semibold" style={{ color: theme.text }}>English Level Assessment</p>
      <p className="text-xs max-w-sm mx-auto" style={{ color: theme.textMuted }}>
        60 questions across 4 skills: Grammar, Vocabulary, Reading, and Listening/Context.
        Takes 15–20 minutes. Your indicative CEFR-aligned level (A1 → C2) appears at the end — a self-assessment, not an official certificate.
      </p>
      <div className="flex justify-center gap-2 flex-wrap">
        {skills.map(s => <span key={s} className="text-[11px] px-2.5 py-1 rounded-full" style={{ background: theme.inputBg, color: theme.textMuted }}>{SKILL_LABELS[s]}</span>)}
      </div>
      <button onClick={() => setStarted(true)} className="text-sm px-6 py-2.5 rounded-lg text-white font-medium" style={{ background: BRAND }}>Start Assessment</button>
    </div>
  );

  if (submitted) return (
    <div className="space-y-4 py-4">
      <div className="rounded-2xl p-6 text-center" style={{ background: `${cefr.color}18`, border: `2px solid ${cefr.color}` }}>
        <p className="text-5xl font-black" style={{ color: cefr.color }}>{cefr.level}</p>
        <p className="text-sm font-semibold mt-1" style={{ color: cefr.color }}>{cefr.desc}</p>
        <p className="text-xs mt-2" style={{ color: theme.textMuted }}>{score}/60 correct ({Math.round(score/60*100)}%)</p>
      </div>
      <div className="space-y-3">
        {skills.map(sk => {
          const qs = questions.filter(q => q.skill === sk);
          const correct = qs.filter((q, _) => answers[questions.indexOf(q)] === q.a).length;
          return (
            <div key={sk}>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium" style={{ color: theme.text }}>{SKILL_LABELS[sk]}</span>
                <span className="text-xs" style={{ color: theme.textMuted }}>{correct}/{qs.length}</span>
              </div>
              <div className="rounded-full h-2 overflow-hidden" style={{ background: theme.inputBg }}>
                <div className="h-full rounded-full" style={{ width: `${(correct/qs.length)*100}%`, background: BRAND }} />
              </div>
            </div>
          );
        })}
      </div>
      <button onClick={() => { setStarted(false); setSubmitted(false); setAnswers(Array(60).fill(-1)); }} className="text-xs underline" style={{ color: theme.textMuted }}>Retake (new question mix)</button>
    </div>
  );

  // Group questions by skill section for display
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between sticky top-0 py-2 z-10" style={{ background: theme.bg }}>
        <p className="text-xs font-semibold" style={{ color: theme.text }}>English Level Assessment</p>
        <span className="text-xs" style={{ color: theme.textMuted }}>{answered}/60 answered</span>
      </div>

      {skills.map(sk => {
        const skillQs = questions.map((q, i) => ({ q, i })).filter(({ q }) => q.skill === sk);
        return (
          <div key={sk} className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold" style={{ color: theme.text }}>{SKILL_LABELS[sk]}</span>
              <span className="text-[10px] px-2 py-0.5 rounded-full" style={{ background: theme.inputBg, color: theme.textFaint }}>15 questions</span>
            </div>
            {skillQs.map(({ q, i }) => (
              <div key={i} className="rounded-xl p-4 space-y-2.5" style={{ background: theme.cardBg, border: `1px solid ${theme.cardBorder}` }}>
                <p className="text-xs font-medium" style={{ color: theme.text }}>
                  {i + 1}. {q.q}
                  <span className="text-[10px] font-normal px-1.5 py-0.5 rounded ml-1.5" style={{ background: theme.inputBg, color: theme.textFaint }}>{q.level}</span>
                </p>
                <div className="grid grid-cols-1 gap-1.5">
                  {q.opts.map((opt, oi) => {
                    const sel = answers[i] === oi;
                    return (
                      <button key={oi} type="button" onClick={() => { const a = [...answers]; a[i] = oi; setAnswers(a); }}
                        className="text-left text-xs px-3 py-2 rounded-lg"
                        style={{ border: `1px solid ${sel ? BRAND : theme.cardBorder}`, background: sel ? `${BRAND}15` : "transparent", color: sel ? BRAND : theme.text, fontWeight: sel ? 600 : 400 }}>
                        {String.fromCharCode(65+oi)}. {opt}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        );
      })}

      <button
        disabled={answered < 60}
        onClick={() => {
          setSubmitted(true);
          submitScore.mutate({ level: cefr.level, score, totalQuestions: 60 });
        }}
        className="w-full py-3 rounded-xl text-sm font-semibold text-white disabled:opacity-40"
        style={{ background: BRAND }}>
        {answered < 60 ? `Answer all questions (${60-answered} remaining)` : "Submit — See My Level"}
      </button>
    </div>
  );
}

// ─── Presence Panel ────────────────────────────────────────────────────────────
const STATUS_OPTIONS = [
  { value: "available", label: "Available", color: "#22c55e", emoji: "🟢" },
  { value: "on_break",  label: "On Break",  color: "#f59e0b", emoji: "🟡" },
  { value: "on_call",   label: "On Call",   color: "#ef4444", emoji: "🔴" },
  { value: "away",      label: "Away",      color: "#94a3b8", emoji: "⚪" },
] as const;

type PresenceStatus = "available" | "on_break" | "on_call" | "away";

function PresencePanel({ traineeCode, theme }: { traineeCode: string; theme: Theme }) {
  const [open, setOpen] = useState(true); // expanded by default
  const [myStatus, setMyStatus] = useState<PresenceStatus>("available");
  const [note, setNote] = useState("");
  const [editingStatus, setEditingStatus] = useState(false);

  const { data: presence = [] } = trpc.presence.listAll.useQuery(undefined, { refetchInterval: 30000 });
  const heartbeat = trpc.presence.heartbeat.useMutation();
  const setStatusMutation = trpc.presence.setStatus.useMutation();
  const offlineMutation = trpc.presence.offline.useMutation();

  // Heartbeat every 60s. Status/note are read through refs so typing a note or
  // changing status does NOT tear down the interval (which used to fire offline→online).
  const statusRef = useRef(myStatus);
  const noteRef = useRef(note);
  statusRef.current = myStatus;
  noteRef.current = note;
  useEffect(() => {
    const beat = () => heartbeat.mutate({ status: statusRef.current, customNote: noteRef.current || undefined });
    beat();
    const iv = setInterval(beat, 60000);
    return () => {
      clearInterval(iv);
      offlineMutation.mutate(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- heartbeat/offlineMutation are tRPC mutation objects
    // (new wrapper each render); statusRef/noteRef are intentionally read via refs so value changes
    // don't restart the interval. Only traineeCode should restart the heartbeat loop.
  }, [traineeCode]);

  const { onlineAgents, offlineAgents } = useMemo(() => {
    const now = Date.now();
    return {
      onlineAgents: (presence as AgentPresenceRow[]).filter(p => now - p.lastSeen < 5 * 60 * 1000),
      offlineAgents: (presence as AgentPresenceRow[]).filter(p => now - p.lastSeen >= 5 * 60 * 1000),
    };
  }, [presence]);
  const myPresence = onlineAgents.find(p => p.traineeCode === traineeCode);
  const myStatusConfig = STATUS_OPTIONS.find(s => s.value === myStatus) ?? STATUS_OPTIONS[0];

  type AgentPresenceRow = { traineeCode: string; alias?: string | null; fullName?: string | null; avatarUrl?: string | null; status: string; customNote?: string | null; lastSeen: number };

  const handleSetStatus = (status: PresenceStatus) => {
    setMyStatus(status);
    setStatusMutation.mutate({ status, customNote: note || undefined });
    setEditingStatus(false);
  };

  return (
    <>
      {/* Floating button */}
      <button
        onClick={() => setOpen(!open)}
        className="fixed right-4 bottom-20 sm:bottom-6 z-40 flex items-center gap-2 px-3 py-2 rounded-full shadow-lg border text-sm font-medium transition-all"
        style={{ background: theme.cardBg, borderColor: theme.cardBorder, color: theme.text }}
      >
        <span style={{ color: myStatusConfig.color }}>{myStatusConfig.emoji}</span>
        <span className="hidden sm:inline">{onlineAgents.length} online</span>
        <span className="sm:hidden">{onlineAgents.length}</span>
      </button>

      {/* Panel */}
      {open && (
        <div className="fixed right-4 bottom-24 sm:bottom-6 z-50 w-80 rounded-2xl shadow-2xl border overflow-hidden"
          style={{ background: theme.cardBg, borderColor: theme.cardBorder }}>

          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: theme.cardBorder }}>
            <div>
              <p className="text-sm font-semibold" style={{ color: theme.text }}>Team Directory</p>
              <p className="text-[11px] mt-0.5" style={{ color: theme.textMuted }}>
                <span style={{ color: "#22c55e" }}>●</span> {onlineAgents.length} online now · {(presence as AgentPresenceRow[]).length} active recently
              </p>
            </div>
            <button onClick={() => setOpen(false)} style={{ color: theme.textMuted }} className="text-lg leading-none">✕</button>
          </div>

          {/* My status */}
          <div className="px-4 py-3 border-b" style={{ borderColor: theme.cardBorder }}>
            <p className="text-[10px] font-semibold uppercase tracking-wider mb-2" style={{ color: theme.textFaint }}>My Status</p>
            {editingStatus ? (
              <div className="space-y-1.5">
                {STATUS_OPTIONS.map(s => (
                  <button key={s.value} onClick={() => handleSetStatus(s.value)}
                    className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-left text-sm transition-colors hover:opacity-80"
                    style={{ background: myStatus === s.value ? `${s.color}22` : "transparent", color: theme.text }}>
                    <span>{s.emoji}</span> {s.label}
                    {myStatus === s.value && <span className="ml-auto text-[10px]">✓</span>}
                  </button>
                ))}
                <input maxLength={30} value={note} onChange={e => setNote(e.target.value)}
                  placeholder="Custom note (30 chars)…"
                  className="w-full text-xs px-2 py-1.5 rounded-lg border mt-1 bg-background outline-none"
                  style={{ borderColor: theme.cardBorder, color: theme.text }} />
                <button onClick={() => { setStatusMutation.mutate({ traineeCode, status: myStatus, customNote: note || undefined }); setEditingStatus(false); }}
                  className="w-full text-xs py-1.5 rounded-lg font-medium text-white mt-1" style={{ background: BRAND }}>
                  Save
                </button>
              </div>
            ) : (
              <button onClick={() => setEditingStatus(true)}
                className="flex items-center gap-2 text-sm w-full text-left px-2 py-1 rounded-lg hover:opacity-80 transition-opacity"
                style={{ color: theme.text }}>
                <span>{myStatusConfig.emoji}</span>
                <span>{myStatusConfig.label}</span>
                {note && <span className="text-[11px]" style={{ color: theme.textMuted }}>· {note}</span>}
                <span className="ml-auto text-[10px]" style={{ color: theme.textFaint }}>Edit</span>
              </button>
            )}
          </div>

          {/* Online agents */}
          <div className="max-h-96 overflow-y-auto">
            {onlineAgents.length === 0 && (
              <p className="text-xs text-center py-4" style={{ color: theme.textMuted }}>No one else online right now</p>
            )}
            {onlineAgents.filter(p => p.traineeCode !== traineeCode).map(p => {
              const sc = STATUS_OPTIONS.find(s => s.value === p.status) ?? STATUS_OPTIONS[0];
              return (
                <div key={p.traineeCode} className="flex items-center gap-2.5 px-4 py-2.5">
                  <div className="relative shrink-0">
                    {p.avatarUrl ? (
                      <img src={p.avatarUrl} alt="" className="w-12 h-12 rounded-full object-cover" />
                    ) : (
                      <div className="w-12 h-12 rounded-full flex items-center justify-center text-sm font-bold" style={{ background: `${BRAND}22`, color: BRAND }}>
                        {(p.alias || p.fullName || p.traineeCode).charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white" style={{ background: sc.color }} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate" style={{ color: theme.text }}>{p.alias || p.fullName || p.traineeCode}</p>
                    <p className="text-[10px] truncate" style={{ color: theme.textMuted }}>
                      {sc.label}{p.customNote ? ` · ${p.customNote}` : ""}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Offline recently */}
          {offlineAgents.length > 0 && (
            <div className="border-t px-4 py-2" style={{ borderColor: theme.cardBorder }}>
              <p className="text-[10px] uppercase tracking-wider mb-1.5" style={{ color: theme.textFaint }}>Recently offline</p>
              {offlineAgents.slice(0, 5).map(p => (
                <div key={p.traineeCode} className="flex items-center gap-2 py-1">
                  <div className="w-2 h-2 rounded-full shrink-0 bg-gray-300" />
                  <p className="text-xs truncate" style={{ color: theme.textMuted }}>{p.alias || p.fullName || p.traineeCode}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ─── Agent Notifications Tab ──────────────────────────────────────────────────
function AgentNotificationsTab({ theme, candidateId }: { theme: Theme; candidateId: number | null }) {
  const { data: notifs = [], isLoading } = trpc.notifications.listMine.useQuery(
    { candidateId: candidateId ?? 0 },
    { enabled: !!candidateId, refetchInterval: 30000 }
  );
  const markShownMutation = trpc.notifications.markRead.useMutation();

  const typeConfig: Record<string, { emoji: string; color: string }> = {
    request_reply: { emoji: "💬", color: "#3b82f6" },
    referral_update: { emoji: "👥", color: "#8b5cf6" },
    campaign_assigned: { emoji: "📋", color: "#f59e0b" },
    profile_incomplete: { emoji: "⚠️", color: "#f59e0b" },
    payment_missing: { emoji: "💳", color: "#ef4444" },
    general: { emoji: "🔔", color: "#6b7280" },
  };

  const unread = (notifs as Array<Record<string,unknown>>).filter(n => !n.shown);

  const markAllRead = () => {
    for (const n of (notifs as Array<Record<string,unknown>>).filter(n2 => !n2.shown)) {
      markShownMutation.mutate({ candidateId: candidateId ?? 0 });
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-semibold" style={{ color: theme.text }}>Alerts & Notifications</p>
          <p className="text-xs" style={{ color: theme.textMuted }}>
            {unread.length > 0 ? `${unread.length} unread` : "All caught up ✓"}
          </p>
        </div>
        {unread.length > 0 && (
          <button onClick={markAllRead}
            className="text-xs px-3 py-1.5 rounded-lg font-medium transition-colors"
            style={{ background: `${BRAND}15`, color: BRAND }}>
            Mark all read
          </button>
        )}
      </div>

      {isLoading && <div className="space-y-2">{[1,2,3].map(i => <div key={i} className="h-16 rounded-xl animate-pulse" style={{ background: theme.surface }} />)}</div>}

      {!isLoading && (notifs as unknown[]).length === 0 && (
        <div className="py-12 text-center">
          <p className="text-2xl mb-2">🔔</p>
          <p className="text-sm font-medium" style={{ color: theme.text }}>No notifications yet</p>
          <p className="text-xs mt-1" style={{ color: theme.textMuted }}>Updates on requests, referrals, and your account will appear here</p>
        </div>
      )}

      <div className="space-y-2">
        {(notifs as Array<Record<string,unknown>>).map((n, i) => {
          const cfg = typeConfig[String(n.type ?? "general")] ?? typeConfig.general;
          const isUnread = !n.shown;
          return (
            <div key={i}
              className="flex items-start gap-3 rounded-xl p-3.5 transition-all"
              style={{ background: isUnread ? `${cfg.color}10` : theme.surface, border: `1px solid ${isUnread ? cfg.color + "30" : theme.cardBorder}` }}>
              <span className="text-lg shrink-0 mt-0.5">{cfg.emoji}</span>
              <div className="flex-1 min-w-0">
                <p className="text-sm" style={{ color: theme.text, fontWeight: isUnread ? 600 : 400 }}>
                  {String(n.message ?? "")}
                </p>
                <p className="text-[10px] mt-1" style={{ color: theme.textFaint }}>
                  {n.createdAt ? new Date(Number(n.createdAt)).toLocaleString("en-EG", { dateStyle: "short", timeStyle: "short" }) : ""}
                </p>
              </div>
              {isUnread && <div className="w-2 h-2 rounded-full shrink-0 mt-1" style={{ background: cfg.color }} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Month Compare View (Previous vs Current Month) ───────────────────────────
function MonthCompareView({ theme }: { theme: Theme }) {
  const now = new Date();
  const currPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevPrefix = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;

  // Current month: need two cycles (same logic as ThisMonthView)
  const nextDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const cycleB2 = `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, "0")}`;
  const qCurrA = trpc.cycleTracker.getMyDailyStats.useQuery({ cycleKey: currPrefix });
  const qCurrB = trpc.cycleTracker.getMyDailyStats.useQuery({ cycleKey: cycleB2 });

  // Previous month
  const prevNextDate = new Date(prevDate.getFullYear(), prevDate.getMonth() + 1, 1);
  const prevCycleB = `${prevNextDate.getFullYear()}-${String(prevNextDate.getMonth() + 1).padStart(2, "0")}`;
  const qPrevA = trpc.cycleTracker.getMyDailyStats.useQuery({ cycleKey: prevPrefix });
  const qPrevB = trpc.cycleTracker.getMyDailyStats.useQuery({ cycleKey: prevCycleB });

  // getMyDailyStats returns { daily: [], logoutDates: [] } — extract the daily array
  type DRow = { date?: string | null; revenue?: string | number | null; profit?: string | number | null; loginHours?: string | number | null; clientLogouts?: number | null };
  const extractDaily = (data: unknown): DRow[] => {
    if (!data) return [];
    if (Array.isArray(data)) return data as DRow[];
    if (typeof data === "object" && data !== null && "daily" in data) return (data as { daily: DRow[] }).daily ?? [];
    return [];
  };

  const filterToMonth = (rows: DRow[], prefix: string) =>
    rows.filter(r => typeof r.date === "string" && r.date.startsWith(prefix));

  const currRows = [
    ...filterToMonth(extractDaily(qCurrA.data), currPrefix),
    ...filterToMonth(extractDaily(qCurrB.data), currPrefix),
  ];
  const prevRows = [
    ...filterToMonth(extractDaily(qPrevA.data), prevPrefix),
    ...filterToMonth(extractDaily(qPrevB.data), prevPrefix),
  ];

  const sum = (rows: DRow[], key: keyof DRow) => rows.reduce((s, r) => s + parseFloat(String(r[key] ?? 0)), 0);
  const fmt$ = (v: number) => v === 0 ? "—" : `$${v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  const fmtH = (v: number) => v === 0 ? "—" : `${v.toFixed(1)}h`;
  const delta = (curr: number, prev: number) => {
    const d = curr - prev;
    const pct = prev > 0 ? Math.round((d / prev) * 100) : null;
    return { d, pct, color: d >= 0 ? "#16a34a" : "#ef4444" };
  };

  const metrics = [
    { label: "Revenue", curr: sum(currRows, "revenue"), prev: sum(prevRows, "revenue"), fmt: fmt$ },
    { label: "Profit", curr: sum(currRows, "profit"), prev: sum(prevRows, "profit"), fmt: fmt$ },
    { label: "Login Hours", curr: sum(currRows, "loginHours"), prev: sum(prevRows, "loginHours"), fmt: fmtH },
    { label: "Client Logouts", curr: sum(currRows, "clientLogouts"), prev: sum(prevRows, "clientLogouts"), fmt: (v: number) => v === 0 ? "—" : String(Math.round(v)) },
  ];

  const prevLabel = prevDate.toLocaleString("en-US", { month: "long", year: "numeric" });
  const currLabel = now.toLocaleString("en-US", { month: "long", year: "numeric" });

  const isLoading = qCurrA.isLoading || qPrevA.isLoading;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs" style={{ color: theme.textMuted }}>
        <span className="w-3 h-3 rounded-sm inline-block" style={{ background: "#3b82f6" }} /> {prevLabel}
        <span className="w-3 h-3 rounded-sm inline-block ml-2" style={{ background: BRAND }} /> {currLabel}
      </div>
      {isLoading ? (
        <div className="space-y-3">{[1,2,3,4].map(i => <div key={i} className="h-20 rounded-xl animate-pulse" style={{ background: theme.surface }} />)}</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {metrics.map(m => {
            const d = delta(m.curr, m.prev);
            return (
              <div key={m.label} className="rounded-xl p-4 space-y-2" style={{ background: theme.surface, border: `1px solid ${theme.cardBorder}` }}>
                <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: theme.textFaint }}>{m.label}</p>
                <div className="flex items-end gap-3">
                  <div>
                    <p className="text-[10px]" style={{ color: "#3b82f6" }}>{prevLabel}</p>
                    <p className="text-base font-bold" style={{ color: theme.text }}>{m.fmt(m.prev)}</p>
                  </div>
                  <div className="text-muted-foreground text-sm">→</div>
                  <div>
                    <p className="text-[10px]" style={{ color: BRAND }}>{currLabel}</p>
                    <p className="text-base font-bold" style={{ color: theme.text }}>{m.fmt(m.curr)}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold" style={{ color: d.color }}>
                    {d.d >= 0 ? "+" : ""}{m.fmt(d.d)}
                  </span>
                  {d.pct !== null && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full font-medium" style={{ background: `${d.color}18`, color: d.color }}>
                      {d.d >= 0 ? "+" : ""}{d.pct}%
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {!isLoading && currRows.length === 0 && prevRows.length === 0 && (
        <p className="text-center py-6 text-sm" style={{ color: theme.textMuted }}>No performance data for these months yet.</p>
      )}
    </div>
  );
}

// ─── Milestone / Birthday Banner ──────────────────────────────────────────────
function MilestoneBanner({ wfProfile, theme }: { wfProfile: Record<string,unknown> | null; theme: Theme }) {
  if (!wfProfile) return null;

  const today = new Date();
  const todayMMDD = `${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  // Birthday check
  const dob = wfProfile.dateOfBirth as string | null;
  const isBirthday = dob && typeof dob === "string" && dob.length >= 10 && dob.slice(5) === todayMMDD;

  // Work anniversary check
  const joinDate = wfProfile.joinDate as number | null;
  let anniversaryYears: number | null = null;
  if (joinDate) {
    const joined = new Date(joinDate);
    const joinMMDD = `${String(joined.getMonth() + 1).padStart(2, "0")}-${String(joined.getDate()).padStart(2, "0")}`;
    if (joinMMDD === todayMMDD) {
      const years = today.getFullYear() - joined.getFullYear();
      if (years >= 1) anniversaryYears = years;
    }
  }

  // 6-month milestone
  let isSixMonths = false;
  if (joinDate && !anniversaryYears) {
    const joined = new Date(joinDate);
    const sixMonthsLater = new Date(joined);
    sixMonthsLater.setMonth(sixMonthsLater.getMonth() + 6);
    isSixMonths = sixMonthsLater.toDateString() === today.toDateString();
  }

  if (!isBirthday && !anniversaryYears && !isSixMonths) return null;

  const banner = isBirthday
    ? { emoji: "🎂", title: `Happy Birthday, ${String(wfProfile.alias ?? wfProfile.fullName ?? "Champ")}!`, sub: "Wishing you a wonderful day from the Tanis team! 🎉", color: "#f59e0b" }
    : anniversaryYears
    ? { emoji: "🎊", title: `${anniversaryYears} Year${anniversaryYears > 1 ? "s" : ""} at Tanis!`, sub: `Congratulations on ${anniversaryYears} year${anniversaryYears > 1 ? "s" : ""} with us — thank you for everything you bring to the team.`, color: BRAND }
    : { emoji: "⭐", title: "6 Months Strong!", sub: "You've hit your 6-month milestone at Tanis — thank you for being part of the team. Keep it up!", color: "#16a34a" };

  return (
    <div className="rounded-2xl p-4 flex items-start gap-3 mb-4"
      style={{ background: `${banner.color}15`, border: `1.5px solid ${banner.color}40` }}>
      <span className="text-3xl">{banner.emoji}</span>
      <div>
        <p className="font-bold text-sm" style={{ color: banner.color }}>{banner.title}</p>
        <p className="text-xs mt-0.5" style={{ color: theme.textMuted }}>{banner.sub}</p>
      </div>
    </div>
  );
}

// ─── Mandatory Profile Completion Wall ───────────────────────────────────────
function ProfileCompletionWall({ agent, wfProfile }: { agent: { traineeCode: string; candidateId: number }; wfProfile: Record<string,unknown> | null }) {
  const utils = trpc.useUtils();
  const [nationalId, setNationalId] = useState(String(wfProfile?.nationalId ?? ""));
  const [dob, setDob] = useState(String(wfProfile?.dateOfBirth ?? ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = trpc.workforce.updateMyProfile.useMutation({
    onSuccess: () => { utils.workforce.getMyProfile.invalidate(); },
    onError: (e) => { setError(e.message); setSaving(false); },
  });

  const handleSave = () => {
    if (!nationalId.trim()) { setError("National ID is required."); return; }
    if (!dob) { setError("Date of birth is required."); return; }
    setSaving(true);
    setError("");
    save.mutate({ nationalId: nationalId.trim(), dateOfBirth: dob });
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6" style={{ background: "#0f0f0f" }}>
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center">
          <div className="text-5xl mb-3">📋</div>
          <h1 className="text-xl font-bold text-white">Complete Your Profile</h1>
          <p className="text-sm text-gray-400 mt-2">
            Please fill in your required personal information before accessing the portal.
            This is required by HR policy.
          </p>
        </div>

        <div className="rounded-2xl p-5 space-y-4" style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.1)" }}>
          <div>
            <label className="text-xs font-medium text-gray-400 block mb-1.5">National ID Number *</label>
            <input
              type="text"
              value={nationalId}
              onChange={e => setNationalId(e.target.value)}
              placeholder="Enter your national ID"
              className="w-full h-10 rounded-xl px-3 text-sm bg-white/10 text-white border border-white/20 outline-none focus:border-white/50 placeholder:text-gray-600"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-400 block mb-1.5">Date of Birth *</label>
            <input
              type="date"
              value={dob}
              onChange={e => setDob(e.target.value)}
              className="w-full h-10 rounded-xl px-3 text-sm bg-white/10 text-white border border-white/20 outline-none focus:border-white/50"
            />
          </div>
          {error && <p className="text-xs text-red-400">{error}</p>}
          <button
            onClick={handleSave}
            disabled={saving}
            className="w-full h-10 rounded-xl text-sm font-semibold text-white transition-opacity disabled:opacity-50"
            style={{ background: BRAND }}>
            {saving ? "Saving…" : "Save & Continue →"}
          </button>
        </div>

        <p className="text-center text-xs text-gray-600">
          Tanis Connect · This information is kept confidential and used for HR purposes only.
        </p>
      </div>
    </div>
  );
}

// ─── AUX Tracker Tab (Quantum agents only) ────────────────────────────────────
const AUX_TYPES = AUX_TYPE_OPTIONS;

/** The agent's LOCAL calendar day (YYYY-MM-DD) — never the UTC day. */
// Time-tracking "day" = US Eastern calendar day (Quantum works US hours) — same as the server and the admin pages.
function localDateKey(d = new Date()): string {
  return etDateKey(d.getTime());
}

function AuxTrackerTab({ theme, goToRequests }: { theme: Theme; goToRequests: () => void }) {
  const utils = trpc.useUtils();
  const today = localDateKey();

  // Today's logs (for the live timer card) — the server windows on the US-Eastern day
  const { data: auxLogs = [], refetch: refetchAux } = trpc.timeTracking.myAuxLogs.useQuery({ date: today }, { refetchInterval: 30000 });
  // Shift (clock in / out)
  const { data: todayShift, refetch: refetchShift } = trpc.timeTracking.myShiftToday.useQuery({ date: today }, { refetchInterval: 30000 });
  const clockIn = trpc.timeTracking.clockIn.useMutation({
    onSuccess: () => { refetchShift(); toast.success("Clocked in — have a great shift"); },
    onError: (e) => toast.error(e.message),
  });
  const clockOut = trpc.timeTracking.clockOut.useMutation({
    onSuccess: (res) => {
      refetchShift(); refetchAux(); utils.timeTracking.myAuxLogsAll.invalidate();
      const h = Math.floor(((res as { durationMs?: number }).durationMs ?? 0) / 3600000);
      const m = Math.floor((((res as { durationMs?: number }).durationMs ?? 0) % 3600000) / 60000);
      toast.success(`Clocked out — ${h}h ${m}m on shift`);
    },
    onError: (e) => toast.error(e.message),
  });
  const shift = todayShift as { id: number; clockIn: number; clockOut: number | null; durationMs: number | null } | null | undefined;
  const isClockedIn = !!shift && !shift.clockOut;
  // Full history
  const { data: allAuxLogs = [] } = trpc.timeTracking.myAuxLogsAll.useQuery();
  // Schedule
  const weekSun = (() => { const d = new Date(); d.setDate(d.getDate() - d.getDay()); return d.toISOString().slice(0, 10); })();
  const weekSat = (() => { const d = new Date(); d.setDate(d.getDate() + (6 - d.getDay())); return d.toISOString().slice(0, 10); })();
  const { data: myBreaks = [] } = trpc.breakSchedule.getMyBreaks.useQuery({ startDate: weekSun, endDate: weekSat });
  const { data: myOpPlan } = trpc.workforce.getMyOperationPlan.useQuery({ weekOffset: 0 });
  // Admin notes
  const { data: adminComments = [] } = trpc.agentComments.listMine.useQuery();

  const [showFullHistory, setShowFullHistory] = useState(false);

  const setState = trpc.timeTracking.setState.useMutation({
    onSuccess: (res) => { refetchAux(); utils.timeTracking.myAuxLogsAll.invalidate(); if (res.changed) toast.success(res.state === "available" ? "Back to Available" : `Now on ${AUX_TYPES.find(t => t.value === res.state)?.label ?? res.state}`); },
    onError: (e) => toast.error(e.message),
  });

  type AuxLog = { id: number; auxType: string; startTime: number; endTime: number | null; durationMs: number | null };
  const logs = auxLogs as AuxLog[];
  const allLogs = allAuxLogs as AuxLog[];
  // Newest open row is the live one (the server closes by explicit id, so there is never ambiguity).
  const active = [...logs].filter(l => !l.endTime).sort((a, b) => b.startTime - a.startTime)[0];
  const [, setTick] = useState(0);
  useEffect(() => { const iv = setInterval(() => setTick(t => t + 1), 30000); return () => clearInterval(iv); }, []);

  function fmtDur(startMs: number, endMs?: number | null) {
    const dur = (endMs ?? Date.now()) - startMs;
    const mins = Math.floor(dur / 60000);
    const hrs = Math.floor(mins / 60);
    return hrs > 0 ? `${hrs}h ${mins % 60}m` : `${mins}m`;
  }
  // Shift / AUX times are US Eastern (Quantum works US hours) — same clock the admins see.
  function fmtTime(ms: number) {
    return new Date(ms).toLocaleTimeString("en-US", { timeZone: TT_TZ, hour: "2-digit", minute: "2-digit", hour12: true }) + " " + TT_TZ_LABEL;
  }
  function fmtDate(ms: number) {
    return new Date(ms).toLocaleDateString("en-US", { timeZone: TT_TZ, weekday: "short", month: "short", day: "numeric" });
  }
  function to12h(t: string) {
    const [h, m] = t.split(":").map(Number);
    const ampm = h >= 12 ? "PM" : "AM";
    return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${ampm}`;
  }

  const cardStyle: React.CSSProperties = { background: theme.cardBg, border: `1px solid ${theme.cardBorder}`, borderRadius: 16, padding: 16 };
  const labelStyle: React.CSSProperties = { fontSize: 11, fontWeight: 600, color: theme.textMuted, display: "block", marginBottom: 4 };
  const inputStyle: React.CSSProperties = { background: theme.inputBg, border: `1px solid ${theme.inputBorder}`, borderRadius: 10, padding: "8px 12px", color: theme.text, fontSize: 13, width: "100%", outline: "none" };
  const sectionTitle = (icon: React.ReactNode, label: string) => (
    <p className="text-sm font-semibold mb-3 flex items-center gap-2" style={{ color: theme.text }}>{icon} {label}</p>
  );

  // Group full history by date
  const historyByDate = (() => {
    const m: Record<string, AuxLog[]> = {};
    for (const l of allLogs.filter(l => l.endTime)) {
      const d = localDateKey(new Date(l.startTime));
      (m[d] ??= []).push(l);
    }
    return Object.entries(m).sort(([a], [b]) => b.localeCompare(a)); // newest first
  })();

  type AdminComment = { id: number; content: string; tag: string; adminName: string | null; createdAt: number };
  const notes = (adminComments as unknown as AdminComment[]).filter(c => c.tag !== "resolved" || c.content.trim().length > 0);

  return (
    <div className="p-4 space-y-4 max-w-2xl mx-auto">

      {/* ── My Shift: clock in → state (Available / Break / Lunch …) → clock out, all in one place ── */}
      <div style={cardStyle}>
        {sectionTitle(<Clock className="w-4 h-4" style={{ color: BRAND_LIGHT }} />, "My Shift")}

        {!isClockedIn ? (
          <div className="space-y-3">
            {shift && shift.clockOut && (
              <p className="text-xs" style={{ color: theme.textMuted }}>
                Last shift · {fmtTime(shift.clockIn)} – {fmtTime(shift.clockOut)} · {fmtDur(shift.clockIn, shift.clockOut)}
              </p>
            )}
            <button
              onClick={() => clockIn.mutate()}
              disabled={clockIn.isPending}
              className="w-full h-11 rounded-xl text-sm font-semibold text-white transition-opacity disabled:opacity-50"
              style={{ background: BRAND }}
            >
              Clock In
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Current state */}
            <div
              className="rounded-xl px-4 py-3 flex items-center justify-between"
              style={active
                ? { background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.25)" }
                : { background: "rgba(34,197,94,0.08)", border: "1px solid rgba(34,197,94,0.25)" }}
            >
              <div>
                <p className="text-sm font-semibold" style={{ color: theme.text }}>
                  {active ? (AUX_TYPES.find(t => t.value === active.auxType)?.label ?? active.auxType) : "Available"}
                </p>
                <p className="text-[11px]" style={{ color: theme.textMuted }}>
                  {active ? `since ${fmtTime(active.startTime)}` : `on shift since ${fmtTime(shift!.clockIn)}`}
                </p>
              </div>
              <span className="text-xs font-semibold px-2 py-1 rounded-full"
                style={active ? { background: "rgba(251,191,36,0.15)", color: "#d97706" } : { background: "rgba(34,197,94,0.15)", color: "#15803d" }}>
                {active ? fmtDur(active.startTime) : fmtDur(shift!.clockIn)}
              </span>
            </div>

            {/* State buttons — tap to switch; the previous state ends automatically */}
            <div className="grid grid-cols-3 gap-2">
              <button
                onClick={() => setState.mutate({ state: "available" })}
                disabled={setState.isPending || !active}
                className="h-9 rounded-lg text-xs font-semibold transition-opacity disabled:opacity-40"
                style={!active ? { background: "rgba(34,197,94,0.15)", color: "#15803d", border: "1px solid rgba(34,197,94,0.35)" } : { background: theme.inputBg, border: `1px solid ${theme.inputBorder}`, color: theme.text }}
              >
                Available
              </button>
              {AUX_TYPES.map(t => {
                const on = active?.auxType === t.value;
                return (
                  <button
                    key={t.value}
                    onClick={() => setState.mutate({ state: t.value as AuxType })}
                    disabled={setState.isPending || on}
                    className="h-9 rounded-lg text-xs font-semibold transition-opacity disabled:opacity-40"
                    style={on ? { background: "rgba(251,191,36,0.15)", color: "#d97706", border: "1px solid rgba(251,191,36,0.4)" } : { background: theme.inputBg, border: `1px solid ${theme.inputBorder}`, color: theme.text }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            <button
              onClick={() => { if (confirm("Clock out now? This ends your shift for today.")) clockOut.mutate(); }}
              disabled={clockOut.isPending}
              className="w-full h-9 rounded-xl text-sm font-semibold transition-opacity disabled:opacity-50"
              style={{ background: theme.inputBg, border: `1px solid ${theme.inputBorder}`, color: theme.text }}
            >
              Clock Out
            </button>
          </div>
        )}

        {/* Today's timeline */}
        {logs.filter(l => l.endTime).length > 0 && (
          <div className="mt-3 space-y-1">
            <p style={{ fontSize: 11, color: theme.textMuted, marginBottom: 6, fontWeight: 600 }}>Today</p>
            {logs.filter(l => l.endTime).map(log => (
              <div key={log.id} className="flex items-center justify-between py-1" style={{ borderBottom: `1px solid ${theme.cardBorder}` }}>
                <span className="text-sm" style={{ color: theme.text }}>{AUX_TYPES.find(t => t.value === log.auxType)?.label ?? log.auxType}</span>
                <span className="text-xs" style={{ color: theme.textMuted }}>{fmtTime(log.startTime)} · {fmtDur(log.startTime, log.endTime)}</span>
              </div>
            ))}
            <div className="flex items-center justify-between pt-1">
              <span className="text-xs font-semibold" style={{ color: theme.textMuted }}>Total not-ready today</span>
              <span className="text-xs font-semibold" style={{ color: theme.text }}>
                {(() => {
                  const totalMs = logs.filter(l => l.durationMs).reduce((acc, l) => acc + (l.durationMs ?? 0), 0);
                  const mins = Math.floor(totalMs / 60000);
                  const hrs = Math.floor(mins / 60);
                  return hrs > 0 ? `${hrs}h ${mins % 60}m` : `${mins}m`;
                })()}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* ── Weekly Schedule ── */}
      <div style={cardStyle}>
        {sectionTitle(<CalendarDays className="w-4 h-4" style={{ color: BRAND_LIGHT }} />, "This Week's Schedule")}
        {myOpPlan && (() => {
          const opDays = (myOpPlan as { days: { date: string; label: string; status: string }[] }).days ?? [];
          return (
            <div className="space-y-3">
              <div className="grid grid-cols-7 gap-1 mb-2">
                {opDays.map(day => {
                  const isWork = day.status === "work";
                  return (
                    <div key={day.date} className="rounded-lg p-1.5 text-center" style={{ background: isWork ? "oklch(0.32 0.18 28 / 0.15)" : (theme.inputBg), border: `1px solid ${isWork ? "oklch(0.32 0.18 28 / 0.3)" : theme.cardBorder}` }}>
                      <p className="text-[9px] font-medium mb-0.5" style={{ color: theme.textFaint }}>{day.label}</p>
                      <p className="text-[10px] font-bold" style={{ color: isWork ? BRAND_LIGHT : theme.textMuted }}>{isWork ? "▪" : "○"}</p>
                    </div>
                  );
                })}
              </div>
              {(myOpPlan as { shiftHours?: string }).shiftHours && (
                <p className="text-xs" style={{ color: theme.textMuted }}>Shift: {(myOpPlan as { shiftHours: string }).shiftHours}</p>
              )}
            </div>
          );
        })()}
        {!myOpPlan && <p className="text-sm" style={{ color: theme.textMuted }}>No operation plan for this week.</p>}

        {/* Break schedule for the week */}
        <div className="mt-3 pt-3" style={{ borderTop: `1px solid ${theme.cardBorder}` }}>
          <p className="text-xs font-semibold mb-2 flex items-center gap-1.5" style={{ color: theme.textMuted }}>
            <Clock className="w-3.5 h-3.5" /> Break Schedule
          </p>
          {(myBreaks as Array<{ date: string; breakStart: string; breakEnd: string }>).length === 0 ? (
            <p className="text-xs" style={{ color: theme.textMuted }}>No break schedule set for this week.</p>
          ) : (() => {
            const grouped: Record<string, Array<{ breakStart: string; breakEnd: string }>> = {};
            for (const b of myBreaks as Array<{ date: string; breakStart: string; breakEnd: string }>) {
              (grouped[b.date] ??= []).push({ breakStart: b.breakStart, breakEnd: b.breakEnd });
            }
            return (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([date, slots]) => {
                  const d = new Date(date + "T00:00:00");
                  const dayLabel = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
                  return (
                    <div key={date} className="rounded-lg p-2.5" style={{ background: theme.inputBg, border: `1px solid ${theme.cardBorder}` }}>
                      <p className="text-[10px] font-semibold mb-1.5" style={{ color: theme.textMuted }}>{dayLabel}</p>
                      {slots.map((slot, i) => (
                        <p key={i} className="text-xs" style={{ color: theme.text }}>{to12h(slot.breakStart)} – {to12h(slot.breakEnd)}</p>
                      ))}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      </div>

      {/* ── AUX History ── */}
      <div style={cardStyle}>
        {sectionTitle(<History className="w-4 h-4" style={{ color: BRAND_LIGHT }} />, "AUX History")}
        {historyByDate.length === 0 ? (
          <p className="text-sm" style={{ color: theme.textMuted }}>No completed AUX sessions yet.</p>
        ) : (
          <div className="space-y-3">
            {(showFullHistory ? historyByDate : historyByDate.slice(0, 7)).map(([date, dayLogs]) => {
              const totalMs = dayLogs.reduce((acc, l) => acc + (l.durationMs ?? 0), 0);
              const totalMins = Math.floor(totalMs / 60000);
              const totalHrs = Math.floor(totalMins / 60);
              const totalStr = totalHrs > 0 ? `${totalHrs}h ${totalMins % 60}m` : `${totalMins}m`;
              const d = new Date(date + "T00:00:00");
              const isToday = date === today;
              return (
                <div key={date}>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-semibold" style={{ color: theme.textMuted }}>
                      {isToday ? "Today" : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                    </span>
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full" style={{ background: `${BRAND}20`, color: BRAND_LIGHT }}>{totalStr}</span>
                  </div>
                  <div className="space-y-1">
                    {dayLogs.map(log => (
                      <div key={log.id} className="flex items-center justify-between py-1 px-2 rounded-lg" style={{ background: theme.inputBg }}>
                        <span className="text-xs capitalize" style={{ color: theme.text }}>{log.auxType}</span>
                        <span className="text-xs" style={{ color: theme.textMuted }}>{fmtTime(log.startTime)} – {log.endTime ? fmtTime(log.endTime) : "…"} · {fmtDur(log.startTime, log.endTime)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
            {historyByDate.length > 7 && (
              <button
                onClick={() => setShowFullHistory(!showFullHistory)}
                className="w-full text-xs py-1.5 rounded-lg text-center transition-all"
                style={{ color: theme.textFaint, border: `1px solid ${theme.cardBorder}` }}
              >
                {showFullHistory ? "Show less" : `Show all ${historyByDate.length} days`}
              </button>
            )}
          </div>
        )}
      </div>

      {/* ── Admin Notes ── */}
      {notes.length > 0 && (
        <div style={{ ...cardStyle, border: `1px solid ${BRAND}30` }}>
          {sectionTitle(<StickyNote className="w-4 h-4" style={{ color: BRAND_LIGHT }} />, "Notes from HR / Management")}
          <div className="space-y-3">
            {notes.map(note => (
              <div key={note.id} className="rounded-xl p-3" style={{ background: theme.inputBg, border: `1px solid ${note.tag === "warning" ? "rgba(239,68,68,0.3)" : theme.cardBorder}` }}>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-semibold" style={{ color: note.tag === "warning" ? "#ef4444" : theme.textMuted }}>
                    {note.adminName ?? "HR"}{note.tag === "warning" && " · ⚠ Warning"}
                    {note.tag === "resolved" && " · ✓ Resolved"}
                  </span>
                  <span className="text-[10px]" style={{ color: theme.textFaint }}>{fmtDate(note.createdAt)}</span>
                </div>
                <p className="text-sm" style={{ color: theme.text }}>{note.content}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Late / early departure / PTO all go through the Request Center ── */}
      <button
        onClick={goToRequests}
        className="w-full flex items-center justify-center gap-2 h-11 rounded-xl text-sm font-semibold transition-opacity"
        style={{ background: theme.inputBg, border: `1px solid ${theme.inputBorder}`, color: theme.text }}
      >
        <AlertTriangle className="w-4 h-4" /> Request leave, report late arrival or early departure
      </button>
    </div>
  );
}
