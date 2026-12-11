import { canDo, whoCan, setAccessRole } from "@/lib/access";
import { useAuth } from "@/_core/hooks/useAuth";
import { canAccessPath, canSearchEmployees, hasAnyAccess, isFullAccess } from "@/lib/roleTabs";
import { trpc } from "@/lib/trpc";
import { useLocation as useWouter } from "wouter";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { getLoginUrl } from "@/const";
import { useIsMobile } from "@/hooks/useMobile";
import {
  LayoutDashboard, Users, LogOut, PanelLeft, GraduationCap, Inbox, Settings,
  Briefcase, Banknote, CreditCard, BarChart2, AlertCircle, Star, Wallet,
  FileText, Activity, ChevronDown, ChevronRight, TrendingUp, BookOpen, PhoneOff, DollarSign, UserCog, Building2, Zap, UserCircle, CalendarDays, Bell,
  UserX, ShieldAlert, ClipboardList, Clock, AlertTriangle,
} from "lucide-react";
import { CSSProperties, useEffect, useRef, useState, useCallback } from "react";
import React from "react";
import { useLocation } from "wouter";
import { useLang, applyDefaultLanguage } from "@/lib/i18n";
import { DashboardLayoutSkeleton } from "./DashboardLayoutSkeleton";
import { Button } from "./ui/button";

type NavLeaf = { icon: React.ElementType; label: string; path: string; roles?: string[] };
type NavGroup = { icon: React.ElementType; label: string; key: string; children: NavLeaf[] };
type NavItem = NavLeaf | NavGroup;
const isGroup = (item: NavItem): item is NavGroup => "children" in item;

const NAV: NavItem[] = [
  { icon: LayoutDashboard, label: "Dashboard",     path: "/" },
  { icon: GraduationCap,  label: "Training",      path: "/training" },
  {
    icon: Briefcase, label: "Operations", key: "operations",
    children: [
      { icon: Briefcase,   label: "Agents",        path: "/operations" },
      { icon: AlertCircle, label: "Adherence Log", path: "/adherence" },
      { icon: Star,        label: "Quality Log",   path: "/quality" },
      { icon: BookOpen,    label: "Coaching",      path: "/coaching-admin" },
      { icon: PhoneOff,    label: "Client Logouts", path: "/client-logouts" },
      { icon: PhoneOff,    label: "Client Feedback", path: "/client-feedback" },
      { icon: UserX,       label: "Former Agents",  path: "/former-agents" },
      { icon: Zap,         label: "Overtime",       path: "/ot" },
    ],
  },
  {
    icon: UserCog, label: "HR", key: "hr",
    children: [
      { icon: Users,       label: "Recruitment",         path: "/candidates" },
      { icon: UserCog,     label: "Agent Profiles",      path: "/agent-profiles" },
      { icon: UserCog,     label: "Management Profiles", path: "/management-profiles" },
      { icon: UserCog,     label: "Appraisals",          path: "/appraisals" },
      { icon: CalendarDays,label: "Leave Management",    path: "/leave-management" },
      { icon: AlertTriangle, label: "Warnings",           path: "/warnings" },
      { icon: Banknote,    label: "Salary",              path: "/payroll" },
      { icon: ShieldAlert, label: "Audit",                path: "/admin-audit",        roles: ["admin","owner"] },
      { icon: DollarSign,  label: "Commission",          path: "/commission" },
      { icon: Wallet,      label: "Payment Preferences", path: "/payment-preferences" },
      { icon: FileText,      label: "Documents",           path: "/all-documents" },
      { icon: ClipboardList, label: "Contracts",           path: "/contracts" },
      { icon: GraduationCap, label: "Tanis Academy",      path: "/academy" },
      { icon: Wallet,        label: "Salary Advances",     path: "/advances" },
    ],
  },
  { icon: Building2, label: "Clients",              path: "/clients" },
  { icon: Clock,     label: "Time Tracking",        path: "/time-tracking" },
  { icon: Clock,     label: "Management AUX",       path: "/management-aux" },
  { icon: Building2, label: "Business Development", path: "/business-development" },
  { icon: Activity, label: "Cycle Tracker", path: "/cycle-tracker" },
  { icon: TrendingUp, label: "Performance Reports", path: "/performance-reports" },
  { icon: Inbox,    label: "Requests",      path: "/requests" },
  { icon: UserCircle, label: "My Profile",   path: "/my-profile" },
  { icon: Settings, label: "Settings",      path: "/settings" },
];

const allLeaves = (items: NavItem[]): NavLeaf[] =>
  items.flatMap(i => isGroup(i) ? i.children : [i]);

// Filter the nav to only what a role may reach (owner/admin get everything).
function navForUser(role: string | undefined | null, permissions?: string[] | null): NavItem[] {
  if (isFullAccess(role, permissions)) return NAV;
  const out: NavItem[] = [];
  for (const item of NAV) {
    if (isGroup(item)) {
      const kids = item.children.filter(c => canAccessPath(role, c.path, permissions));
      if (kids.length) out.push({ ...item, children: kids });
    } else if (canAccessPath(role, item.path, permissions)) {
      out.push(item);
    }
  }
  return out;
}

const TANIS_LOGO_WHITE = "https://d2xsxph8kpxj0f.cloudfront.net/310419663028909162/GKQCuajYkpcdyw75NP8gmu/tanis-logo-white_d38279a7.png";
const SIDEBAR_WIDTH_KEY = "sidebar-width";
const DEFAULT_WIDTH = 240;
const MIN_WIDTH = 200;
const MAX_WIDTH = 320;

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_WIDTH_KEY);
      return saved ? parseInt(saved, 10) : DEFAULT_WIDTH;
    } catch { return DEFAULT_WIDTH; }
  });
  const { loading, user } = useAuth();

  useEffect(() => {
    try { localStorage.setItem(SIDEBAR_WIDTH_KEY, sidebarWidth.toString()); } catch { /* storage blocked */ }
  }, [sidebarWidth]);

  if (loading) return <DashboardLayoutSkeleton />;

  if (!user) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="flex flex-col items-center gap-6 p-8 max-w-sm w-full text-center">
          <img src={TANIS_LOGO_WHITE} alt="Tanis" className="w-14 h-14 object-contain" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Sign in to continue</h1>
            <p className="text-sm text-muted-foreground mt-1.5">Access requires authentication.</p>
          </div>
          <Button onClick={() => { window.location.href = getLoginUrl(); }} size="lg" className="w-full">
            Sign in
          </Button>
        </div>
      </div>
    );
  }

  return (
    <SidebarProvider style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
      <DashboardLayoutContent setSidebarWidth={setSidebarWidth}>
        {children}
      </DashboardLayoutContent>
    </SidebarProvider>
  );
}

const BD_ALLOWED = ["/business-development", "/operations"];
function useBdRole() {
  const { data: me } = trpc.bd.me.useQuery(undefined, { staleTime: 60000 });
  return { isBd: me?.kind === "bd" || me?.kind === "unlinked", loaded: !!me };
}
function BellBadge() {
  const { user } = useAuth();
  const role = (user as { role?: string; permissions?: string[] } | null)?.role;
  const _bellPerms = (user as { permissions?: string[] | null } | null)?.permissions;
  const { data: due = [] } = trpc.bd.dueReminders.useQuery(undefined, { refetchInterval: 120000, enabled: hasAnyAccess(role, _bellPerms) });
  const list = due as { id: number; title: string; reminderDate: string | null; reminderNote: string | null }[];
  const [open, setOpen] = useState(false);
  const count = list.length;
  if (count === 0) return null;
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="relative p-2 rounded-lg hover:bg-muted" title="Notifications">
        <Bell className="w-4 h-4" />
        <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[10px] flex items-center justify-center font-bold">{count}</span>
      </button>
      {open && (
        <div className="absolute right-0 top-10 z-50 w-72 rounded-xl border bg-background shadow-lg p-2 space-y-1">
          {list.length > 0 && <p className="text-xs font-semibold px-1.5 pt-1">⏰ Follow-ups due ({list.length})</p>}
          {list.slice(0, 8).map(d => (
            <a key={d.id} href="/business-development" className="block rounded-lg px-2 py-1.5 hover:bg-muted text-xs">
              <span className="font-medium">{d.title}</span>
              {d.reminderNote && <span className="text-muted-foreground"> — {d.reminderNote}</span>}
              <span className="block text-[10px] text-muted-foreground">{d.reminderDate}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
function DashboardLayoutContent({
  children,
  setSidebarWidth,
}: {
  children: React.ReactNode;
  setSidebarWidth: (w: number) => void;
}) {
  const { user, logout } = useAuth();
  setAccessRole((user as { role?: string } | null)?.role); // Batch 67: buttons know the role before they are drawn
  const [location, setLocation] = useLocation();
  const { state, toggleSidebar } = useSidebar();
  const { isBd } = useBdRole();
  const userRole = (user as { role?: string; permissions?: string[] } | null)?.role;
  const userPerms = (user as { permissions?: string[] } | null)?.permissions ?? null;
  const NAV_VISIBLE = isBd
    ? NAV.filter(n => { const item = n as NavGroup & NavLeaf; return item.key === "operations" || item.path === "/business-development"; })
    : navForUser(userRole, userPerms);
  const isCollapsed = state === "collapsed";
  const [isResizing, setIsResizing] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();

  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const item of NAV) {
      if (isGroup(item)) {
        initial[item.key] = item.children.some(
          c => location === c.path || (c.path !== "/" && location.startsWith(c.path))
        );
      }
    }
    return initial;
  });

  useEffect(() => {
    for (const item of NAV) {
      if (isGroup(item)) {
        const active = item.children.some(
          c => location === c.path || (c.path !== "/" && location.startsWith(c.path))
        );
        if (active) setOpenGroups(prev => ({ ...prev, [item.key]: true }));
      }
    }
  }, [location]);

  useEffect(() => {
    if (isCollapsed) setIsResizing(false);
  }, [isCollapsed]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing) return;
      const left = sidebarRef.current?.getBoundingClientRect().left ?? 0;
      const newWidth = e.clientX - left;
      if (newWidth >= MIN_WIDTH && newWidth <= MAX_WIDTH) setSidebarWidth(newWidth);
    };
    const handleMouseUp = () => {
      setIsResizing(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    if (isResizing) {
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    }
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isResizing, setSidebarWidth]);

  const initials = user?.name
    ? user.name.split(" ").map((n: string) => n[0]).join("").toUpperCase().slice(0, 2)
    : "R";

  // Batch 63: overtime requests waiting for this login's decision are part of the same number.
  const { data: overtimeWaiting = 0 } = trpc.overtimeRequests.countWaiting.useQuery(undefined, { refetchInterval: 30000, enabled: !!user, retry: false });
  const { data: unreadRequests = 0 } = trpc.requests.countUnread.useQuery(undefined, {
    refetchInterval: 30000,
    enabled: !!user,
  });
  const unreadCount = Number(unreadRequests) + Number(overtimeWaiting);

  // Batch 57: the menu follows the chosen language (العربية / English). Pages are translated batch by batch.
  const { lang, setLang, t } = useLang();
  // Batch 60: office support staff get Arabic without having to find the switch.
  useEffect(() => { applyDefaultLanguage(userRole); }, [userRole]);
  const renderLeaf = (item: NavLeaf, indent = false) => {
    const isActive = location === item.path || (item.path !== "/" && location.startsWith(item.path));
    const isRequests = item.path === "/requests";
    const showBadge = isRequests && Number(unreadCount) > 0;
    return (
      <SidebarMenuItem key={item.path}>
        <SidebarMenuButton
          isActive={isActive}
          onClick={() => setLocation(item.path)}
          tooltip={t(item.label)}
          className={`h-9 rounded-lg font-normal text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar-accent data-[active=true]:bg-white/10 data-[active=true]:text-sidebar-foreground${indent && !isCollapsed ? " pl-7" : ""}`}
        >
          <div className="relative shrink-0">
            <item.icon className="h-4 w-4" />
            {showBadge && (
              <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-red-500 text-white text-[8px] flex items-center justify-center font-bold leading-none">
                {Number(unreadCount) > 9 ? "9+" : unreadCount}
              </span>
            )}
          </div>
          <span className="text-sm flex-1">{t(item.label)}</span>
          {showBadge && !isCollapsed && (
            <span className="ml-auto text-[10px] font-bold text-red-400">{Number(unreadCount) > 9 ? "9+" : unreadCount} new</span>
          )}
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  const renderGroup = (group: NavGroup) => {
    const isOpen = openGroups[group.key] ?? false;
    const isAnyChildActive = group.children.some(
      c => location === c.path || (c.path !== "/" && location.startsWith(c.path))
    );
    const toggle = () => setOpenGroups(prev => ({ ...prev, [group.key]: !prev[group.key] }));

    if (isCollapsed) {
      return (
        <div key={group.key}>
          {group.children.map(child => renderLeaf(child, false))}
        </div>
      );
    }

    return (
      <div key={group.key}>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={isAnyChildActive && !isOpen}
            onClick={toggle}
            tooltip={t(group.label)}
            className={`h-9 rounded-lg font-normal text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar-accent${isAnyChildActive ? " text-sidebar-foreground" : ""}`}
          >
            <group.icon className="h-4 w-4 shrink-0" />
            <span className="text-sm flex-1">{t(group.label)}</span>
            {isOpen
              ? <ChevronDown className="h-3.5 w-3.5 text-sidebar-foreground/40 shrink-0" />
              : <ChevronRight className="h-3.5 w-3.5 text-sidebar-foreground/40 shrink-0" />
            }
          </SidebarMenuButton>
        </SidebarMenuItem>
        {isOpen && (
          <SidebarMenu className="gap-0.5 mt-0.5">
            {group.children.map(child => renderLeaf(child, true))}
          </SidebarMenu>
        )}
      </div>
    );
  };

  // No role assigned yet (and not a BD login) → hold at a waiting screen until an owner grants access.
  if (!isBd && !hasAnyAccess(userRole, userPerms)) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="flex flex-col items-center gap-5 p-8 max-w-sm w-full text-center">
          <img src={TANIS_LOGO_WHITE} alt="Tanis" className="w-14 h-14 object-contain" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Waiting for access</h1>
            <p className="text-sm text-muted-foreground mt-2">
              You're signed in as <span className="font-medium">{user?.email || user?.name}</span>, but you haven't been given access yet.
              An owner needs to assign your role. Check back once they have.
            </p>
          </div>
          <Button variant="outline" onClick={logout} className="w-full">Sign out</Button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="relative" ref={sidebarRef}>
        <Sidebar
          collapsible="icon"
          className="border-r border-sidebar-border"
          disableTransition={isResizing}
        >
          <SidebarHeader className="h-16 border-b border-sidebar-border">
            <div className="flex items-center gap-3 px-3 h-full">
              <button
                onClick={toggleSidebar}
                className="h-8 w-8 flex items-center justify-center rounded-lg hover:bg-sidebar-accent transition-colors shrink-0"
                aria-label="Toggle sidebar"
              >
                <PanelLeft className="h-4 w-4 text-sidebar-foreground/60" />
              </button>
              {!isCollapsed && (
                <div className="flex items-center gap-2.5 min-w-0">
                  <img src={TANIS_LOGO_WHITE} alt="Tanis" className="w-10 h-10 object-contain shrink-0 drop-shadow-sm" />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-sidebar-foreground truncate leading-none tracking-wide">Tanis Hub</p>
                    <p className="text-[10px] text-sidebar-foreground/50 truncate mt-0.5 uppercase tracking-widest">Operations</p>
                  </div>
                </div>
              )}
            </div>
          </SidebarHeader>

          <SidebarContent className="py-3 overflow-y-auto">
            <SidebarMenu className="px-2 gap-0.5">
              {NAV_VISIBLE.map(item => isGroup(item) ? renderGroup(item) : renderLeaf(item))}
            </SidebarMenu>
          </SidebarContent>

          {(userRole === "admin" || userRole === "owner") && <PortalLockToggle />}
          <SidebarFooter className="p-3 border-t border-sidebar-border">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-sidebar-accent transition-colors w-full text-left group-data-[collapsible=icon]:justify-center focus:outline-none">
                  <Avatar className="h-8 w-8 shrink-0 border border-white/10">
                    <AvatarFallback className="text-xs font-semibold bg-white/10 text-sidebar-foreground">
                      {initials}
                    </AvatarFallback>
                  </Avatar>
                  {!isCollapsed && (
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-sidebar-foreground truncate">{user?.name || "Recruiter"}</p>
                      <p className="text-[10px] text-sidebar-foreground/50 truncate">{user?.email || ""}</p>
                    </div>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="w-48 mb-1">
                <div className="px-2 py-1.5">
                  <p className="text-xs font-medium">{user?.name}</p>
                  <p className="text-xs text-muted-foreground truncate">{user?.email}</p>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setLang(lang === "ar" ? "en" : "ar")} className="cursor-pointer" data-testid="language-switch">
                  {lang === "ar" ? "English" : "العربية"}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={logout} className="text-destructive focus:text-destructive cursor-pointer">
                  <LogOut className="mr-2 h-3.5 w-3.5" />
                  {t("Sign out")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarFooter>
        </Sidebar>

        {!isCollapsed && (
          <div
            className="absolute top-0 right-0 w-1 h-full cursor-col-resize hover:bg-primary/30 transition-colors z-50"
            onMouseDown={() => !isCollapsed && setIsResizing(true)}
          />
        )}
      </div>

      <SidebarInset className="bg-background">
        {isMobile && (
          <div className="flex border-b h-14 items-center gap-3 bg-background/95 px-4 backdrop-blur sticky top-0 z-40">
            <SidebarTrigger className="h-8 w-8 rounded-lg" />
            <span className="ml-auto"><BellBadge /></span>
            <span className="text-sm font-medium">
              {t(allLeaves(NAV).find((m) => location === m.path || (m.path !== "/" && location.startsWith(m.path)))?.label ?? "Menu")}
            </span>
          </div>
        )}
        {!isMobile && (
          <div className="flex justify-between items-center px-6 pt-3 -mb-6">
            {/* Batch 60: no employee search for a login that cannot open any page listing employees */}
            {canSearchEmployees(userRole, userPerms) ? <GlobalSearch /> : <span />}
            <BellBadge />
          </div>
        )}
        <main className="flex-1 min-h-screen p-6">{children}</main>
      </SidebarInset>
    </>
  );
}

// ─── Global Search ──────────────────────────────────────────────────────────
function GlobalSearch() {
  const [, navigate] = useWouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  const { data: results = [] } = trpc.workforce.globalSearch.useQuery(
    { q: q.trim() },
    { enabled: q.trim().length >= 2 }
  );

  React.useEffect(() => {
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const STATUS_COLOR: Record<string, string> = {
    active: "text-emerald-600", resigned: "text-orange-500",
    terminated: "text-red-500", blacklisted: "text-gray-700",
  };

  return (
    <div ref={ref} className="relative w-64">
      <div className="flex items-center gap-2 border rounded-lg px-3 py-1.5 bg-background text-sm">
        <svg className="w-3.5 h-3.5 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
        <input
          className="flex-1 outline-none bg-transparent placeholder:text-muted-foreground text-xs"
          placeholder="Search agent, CRDTS, T-code…"
          value={q}
          onChange={e => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
        />
        {q && <button onClick={() => { setQ(""); setOpen(false); }} className="text-muted-foreground hover:text-foreground">✕</button>}
      </div>
      {open && q.trim().length >= 2 && (
        <div className="absolute top-full mt-1 left-0 w-80 rounded-xl border bg-background shadow-lg z-50 overflow-hidden">
          {(results as Array<Record<string,unknown>>).length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">No agents found</p>
          ) : (
            <div className="divide-y max-h-72 overflow-y-auto">
              {(results as Array<Record<string,unknown>>).map((r, i) => (
                <button key={i} className="w-full text-left px-4 py-2.5 hover:bg-muted/40 transition-colors"
                  onClick={() => {
                    navigate(`/operations/agents/${encodeURIComponent(String(r.traineeCode ?? ""))}`);
                    setQ(""); setOpen(false);
                  }}>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">{String(r.alias ?? r.fullName ?? r.traineeCode)}</p>
                      {r.alias && r.fullName ? <p className="text-xs text-muted-foreground">{String(r.fullName)}</p> : null}
                      <p className="text-xs text-muted-foreground font-mono">{String(r.traineeCode)} · {String(r.crdts ?? "")}</p>
                    </div>
                    <span className={`text-[10px] font-medium capitalize ${STATUS_COLOR[String(r.agentStatus ?? "")] ?? "text-muted-foreground"}`}>
                      {String(r.agentStatus ?? "")}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Portal Lock Toggle ───────────────────────────────────────────────────────
function PortalLockToggle() {
  const [showForm, setShowForm] = useState(false);
  const [message, setMessage] = useState("");
  const { user } = useAuth();
  const { data: lockState } = trpc.documents.getPortalLock.useQuery(undefined, { refetchInterval: 30000, enabled: isFullAccess((user as { role?: string } | null)?.role) });
  const setLock = trpc.documents.setPortalLock.useMutation({ onSuccess: () => setShowForm(false) });
  const isLocked = lockState?.locked ?? false;
  return (
    <div className="px-2 py-2 border-t">
      <button onClick={() => setShowForm(!showForm)}
        className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${isLocked ? "bg-red-100 text-red-700 hover:bg-red-200" : "bg-muted/40 text-muted-foreground hover:bg-muted/70"}`}>
        <span className="text-base">{isLocked ? "🔒" : "🔓"}</span>
        <span>{isLocked ? "Portal LOCKED" : "Lock Agent Portal"}</span>
        {isLocked && <span className="ml-auto w-2 h-2 rounded-full bg-red-500 animate-pulse" />}
      </button>
      {showForm && (
        <div className="mt-2 p-3 rounded-xl border bg-background shadow-lg space-y-2">
          <p className="text-xs font-semibold">{isLocked ? "🔒 Portal is locked" : "🔓 Portal is open"}</p>
          <textarea className="w-full text-xs border rounded-lg px-2 py-1.5 resize-none bg-background" rows={2}
            placeholder="Message agents see (optional)" defaultValue={lockState?.message ?? ""}
            onChange={e => setMessage(e.target.value)} />
          <div className="flex gap-2">
            {!isLocked && (
              <button title={whoCan("documents.setPortalLock")} onClick={() => setLock.mutate({ locked: true, message: message || "The agent portal is temporarily locked. Please contact your manager." })}
                disabled={!canDo("documents.setPortalLock") || setLock.isPending}
                className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">
                🔒 Lock Now
              </button>
            )}
            {isLocked && (
              <button title={whoCan("documents.setPortalLock")} onClick={() => setLock.mutate({ locked: false })} disabled={!canDo("documents.setPortalLock") || setLock.isPending}
                className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">
                🔓 Unlock
              </button>
            )}
            <button onClick={() => setShowForm(false)} className="px-3 py-1.5 rounded-lg text-xs border hover:bg-muted/50">Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
