import { useMemo, useState, useRef } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { ManualPayrollEntry } from "@/components/ManualPayrollEntry";
import { ManagementPayrollEntry } from "@/components/ManagementPayrollEntry";
import { useIdempotencyKeys } from "@/lib/idempotency";
import { missingPayrollColumns, findDuplicatePayrollRows } from "@shared/payrollImport";
import { shouldShowCommissionAlarm } from "@shared/commissionAlarm";
import { QueryError } from "@/components/QueryError";
import { currentCycleMonth, payrollWorkingMonth } from "@/lib/cycle";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Upload, Download, ChevronDown, ChevronUp, FileSpreadsheet, CheckCircle2, Clock, Trash2, Pencil, AlertTriangle, Info, PlusCircle, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { toDecimalHours, round2 } from "@shared/hours";
import { finalPay, sumAdjustments } from "@shared/pay";

// ─── Types ────────────────────────────────────────────────────────────────────

type ParsedRow = {
  crdts: string;
  alias?: string;
  agentCode?: string;
  workingHours?: number;
  baseSalary?: number;
  ot1x5Hours?: number;
  ot1x5Pay?: number;
  ot2xHours?: number;
  ot2xPay?: number;
  ot3xHours?: number;
  ot3xPay?: number;
  coachingBonus?: number;
  qualityDeductions?: number;
  attendanceDeductions?: number;
  totalDeductions?: number;
  netPay?: number;
  qualityDetail?: string;
  attendanceDetail?: string;
};

type StatusRecord = {
  id: number;
  crdts: string | null;
  alias: string | null;
  agentCode: string | null;
  traineeCode: string | null;
  agentStatus: string | null;
  fullName: string | null;
  baseSalary: string | null;
  workingHours: string | null;
  ot1x5Hours: string | null;
  ot1x5Pay: string | null;
  ot2xHours: string | null;
  ot2xPay: string | null;
  ot3xHours: string | null;
  ot3xPay: string | null;
  coachingBonus: string | null;
  qualityDeductions: string | null;
  attendanceDeductions: string | null;
  totalDeductions: string | null;
  commissionEgp: string | null;
  netPay: string | null;
  qualityDetail: string | null;
  attendanceDetail: string | null;
  paymentStatus: string | null;
  paidAt: number | null;
  month: string;
  pendingLeave?: { effectiveAt: number | null; lastWorkingDay: string | null } | null;
  advances?: Array<{ id: number; amountEgp: string; issuedDate: string; deductCycle: string | null; reason: string | null }>;
  advanceTotalEgp?: number;
  /** Uploaded commission for this agent and month — an alarm only, never copied into the row. */
  commissionOnFileEgp?: number;
  /** A matching uploaded commission record exists, even when its amount is zero. */
  commissionOnFile?: boolean;
  /** No agent in the roster holds this row's number. */
  unknownAgent?: boolean;
  adjustments?: Array<{ type: string; label: string; amount: string | number }>;
};

type Warning = { crdts: string; alias?: string; type: string; message: string };

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(val: string | number | null | undefined, prefix = ""): string {
  if (val == null || val === "") return "—";
  const n = typeof val === "number" ? val : parseFloat(val as string);
  if (isNaN(n)) return "—";
  return `${prefix}${n.toLocaleString("en-EG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}
function fmtEGP(val: string | number | null | undefined): string { return fmt(val, "EGP "); }
function fmtHrs(val: string | number | null | undefined): string {
  if (val == null || val === "") return "—";
  const dec = parseFloat(String(val));
  if (isNaN(dec)) return String(val);
  const h = Math.floor(dec);
  const m = Math.round((dec - h) * 60);
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function formatMonthLabel(m: string) {
  const [y, mo] = m.split("-");
  return new Date(parseInt(y), parseInt(mo) - 1).toLocaleString("en-US", { month: "long", year: "numeric" });
}

function n(v: string | number | null | undefined) {
  if (typeof v === "number") return isNaN(v) ? 0 : v;
  const parsed = parseFloat(v ?? "0");
  return isNaN(parsed) ? 0 : parsed;
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function PayrollPage() {
  const { user } = useAuth();
  const canManageManualPayroll = ["owner", "admin", "hr", "finance"].includes(user?.role ?? "");
  const utils = trpc.useUtils();
  const [activeTab, setActiveTab] = useState<"status" | "upload" | "adjustments" | "trainers" | "bulk" | "stats" | "manual_entry">("status");

  // Trainee Salaries tab state
  const [trainerMonth, setTrainerMonth] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const [trainerDialog, setTrainerDialog] = useState(false);
  const [trainerEditId, setTrainerEditId] = useState<number | null>(null);
  const [trainerForm, setTrainerForm] = useState<{ crdts: string; trainerName: string; salaryEgp: string; notes: string }>({ crdts: "", trainerName: "", salaryEgp: "", notes: "" });

  const [bulkMonth, setBulkMonth] = useState<string>(() => payrollWorkingMonth());
  const [statsMonth, setStatsMonth] = useState<string>(() => payrollWorkingMonth());
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [partialId, setPartialId] = useState<number | null>(null);
  const [bulkPartialAmt, setBulkPartialAmt] = useState("");
  const [showBulkPartial, setShowBulkPartial] = useState(false);
  const [partialAmt, setPartialAmt] = useState("");

  type BulkRow = { id: number; crdts: string | null; alias: string | null; agentCode: string | null; netPay: string | null; commissionEgp?: string | null; adjustments?: Array<{ type: string; amount: string | null }>; paymentStatus: string; paidAt: number | null; paidBy: string | null; amountPaid: string | null };
  const { data: bulkRows = [], isLoading: bulkLoading, error: bulkError, refetch: refetchBulk } = trpc.payrollV2.getStatusPage.useQuery({ month: bulkMonth }, { enabled: activeTab === "bulk" });
  const { data: statsData, isLoading: statsLoading } = trpc.payrollV2.statsForMonth.useQuery({ month: statsMonth }, { enabled: activeTab === "stats" });
  const bulkTyped = bulkRows as unknown as BulkRow[];
  const pending = bulkTyped.filter(r => r.paymentStatus !== "paid");
  const paid = bulkTyped.filter(r => r.paymentStatus === "paid");

  // Batch 6 item 5: every payment click carries an idempotency key; a retry re-sends the same key.
  const idem = useIdempotencyKeys();
  const bulkMarkPaid = trpc.payrollV2.bulkMarkPaid.useMutation({
    onSuccess: (r, v) => {
      idem.settle(v.idempotencyKey);
      toast.success(`${r.count} agents marked paid by ${r.paidBy}`);
      // Batch 10: say which rows were left alone and why (overpaid / nothing owed / settled legacy rows).
      const sk = (r as { skipped?: Array<{ reason: string }> }).skipped ?? [];
      const why = (k: string) => sk.filter(x => x.reason === k).length;
      const parts = [why("overpaid") && `${why("overpaid")} overpaid`, why("nothing_owed") && `${why("nothing_owed")} with nothing owed`, why("legacy_paid") && `${why("legacy_paid")} already settled`].filter(Boolean);
      if (parts.length) toast.warning(`Skipped ${parts.join(", ")} — see the Status tab.`);
      setSelectedIds(new Set()); refetchBulk();
    },
    onError: (e, v) => { idem.settleOnError(v.idempotencyKey, e); toast.error(e.message); },
  });
  const partialPay = trpc.payrollV2.partialPay.useMutation({
    onSuccess: (r, v) => { idem.settle(v.idempotencyKey); toast.success(`Paid EGP ${r.totalPaid.toLocaleString()} — EGP ${r.remaining.toLocaleString()} remaining`); setPartialId(null); setPartialAmt(""); refetchBulk(); },
    onError: (e, v) => { idem.settleOnError(v.idempotencyKey, e); toast.error(e.message); },
  });
  const payRemaining = trpc.payrollV2.payRemaining.useMutation({
    onSuccess: (r, v) => { idem.settle(v.idempotencyKey); toast.success(`Remaining paid by ${r.paidBy}`); refetchBulk(); },
    onError: (e, v) => { idem.settleOnError(v.idempotencyKey, e); toast.error(e.message); },
  });
  const bulkPartialPay = trpc.payrollV2.bulkPartialPay.useMutation({
    onSuccess: (r, v) => { idem.settle(v.idempotencyKey); toast.success(`EGP ${Number(bulkPartialAmt).toLocaleString()} paid to ${r.count} agents by ${r.paidBy}`); setSelectedIds(new Set()); setBulkPartialAmt(""); setShowBulkPartial(false); refetchBulk(); },
    onError: (e, v) => { idem.settleOnError(v.idempotencyKey, e); toast.error(e.message); },
  });

  // Previous month for stats comparison
  const prevStatsMonth = (() => { const [y,m] = statsMonth.split("-").map(Number); const d = new Date(y, m-2, 1); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`; })();
  const { data: prevStatsData } = trpc.payrollV2.statsForMonth.useQuery({ month: prevStatsMonth }, { enabled: activeTab === "stats" });

  const { data: trainerSalaries = [], refetch: refetchTrainers } = trpc.trainerSalaries.getForMonth.useQuery(
    { month: trainerMonth },
    { enabled: activeTab === "trainers" }
  );
  type TrainerRow = { id: number; crdts: string | null; trainerName: string; month: string; salaryEgp: string; notes: string | null; createdAt: number; updatedAt: number };
  const trainerRows = trainerSalaries as TrainerRow[];

  const upsertTrainerMutation = trpc.trainerSalaries.upsert.useMutation({
    onSuccess: () => {
      refetchTrainers();
      setTrainerDialog(false);
      setTrainerEditId(null);
      setTrainerForm({ crdts: "", trainerName: "", salaryEgp: "", notes: "" });
      toast.success(trainerEditId ? "Trainee salary updated" : "Trainee salary added");
    },
    onError: (e) => toast.error(e.message),
  });
  const deleteTrainerMutation = trpc.trainerSalaries.delete.useMutation({
    onSuccess: () => { refetchTrainers(); toast.success("Trainee salary deleted"); },
    onError: (e) => toast.error(e.message),
  });

  // Adjustments tab state
  const [adjMonth, setAdjMonth] = useState<string>(() => payrollWorkingMonth()); // Batch 10 (FIN-22): same default on every tab
  const [adjDialog, setAdjDialog] = useState(false);
  // active roster -> options for the CRDTS dropdown in Manual Adjustments (#8)
  const { data: wfAgents = [] } = trpc.workforce.list.useQuery({});
  const { data: allForDisplay = [] } = trpc.workforce.listForDisplay.useQuery();
  // Client filter data
  const { data: campaignsList = [] } = trpc.campaigns.list.useQuery();
  const { data: clientsList = [] } = trpc.clients.list.useQuery();
  const statusBadge = (status: string | null | undefined) => {
    if (!status || status === "active") return null;
    const cfg: Record<string, { label: string; color: string; bg: string }> = {
      resigned: { label: "Resigned", color: "#f97316", bg: "#fff7ed" },
      terminated: { label: "Terminated", color: "#ef4444", bg: "#fef2f2" },
      blacklisted: { label: "Blacklisted", color: "#374151", bg: "#f3f4f6" },
      frozen: { label: "Frozen", color: "#0ea5e9", bg: "#f0f9ff" },
      inactive: { label: "Inactive", color: "#6b7280", bg: "#f9fafb" },
    };
    const c = cfg[status] ?? { label: status, color: "#6b7280", bg: "#f9fafb" };
    return <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium ml-1" style={{ color: c.color, background: c.bg }}>{c.label}</span>;
  };
  const agentOptions = (wfAgents as Array<{ crdts: string | null; alias: string | null; fullName: string }>)
    .filter(a => a.crdts && String(a.crdts).trim())
    .map(a => { const primary = String(a.crdts).split(",")[0].trim(); return { crdts: primary, label: `${a.alias || a.fullName} — ${String(a.crdts).trim()}` }; })
    .sort((x, y) => x.label.localeCompare(y.label));
  const [adjForm, setAdjForm] = useState<{ crdts: string; type: "bonus" | "deduction"; label: string; amount: string }>({ crdts: "", type: "bonus", label: "", amount: "" });
  const [adjEditId, setAdjEditId] = useState<number | null>(null);

  const { data: adjustments = [], refetch: refetchAdj } = trpc.adjustments.getForMonth.useQuery(
    { month: adjMonth },
    { enabled: activeTab === "adjustments" }
  );
  type AdjRow = { id: number; crdts: string; month: string; type: string; label: string; amount: string; createdAt: number; createdBy: string | null };
  const adjRows = adjustments as AdjRow[];

  const addAdjMutation = trpc.adjustments.add.useMutation({
    onSuccess: () => {
      refetchAdj();
      utils.payrollV2.getStatusPage.invalidate({ month: adjMonth });
      setAdjDialog(false); setAdjForm({ crdts: "", type: "bonus", label: "", amount: "" }); setAdjEditId(null);
      toast.success("Adjustment added");
    },
    onError: (e) => toast.error(e.message),
  });
  const updateAdjMutation = trpc.adjustments.update.useMutation({
    onSuccess: () => {
      refetchAdj();
      utils.payrollV2.getStatusPage.invalidate({ month: adjMonth });
      setAdjDialog(false); setAdjForm({ crdts: "", type: "bonus", label: "", amount: "" }); setAdjEditId(null);
      toast.success("Adjustment updated");
    },
    onError: (e) => toast.error(e.message),
  });
  const deleteAdjMutation = trpc.adjustments.delete.useMutation({
    onSuccess: () => {
      refetchAdj();
      utils.payrollV2.getStatusPage.invalidate({ month: adjMonth });
      toast.success("Adjustment deleted");
    },
    onError: (e) => toast.error(e.message),
  });

  // Status tab
  const [statusMonth, setStatusMonth] = useState<string>(() => payrollWorkingMonth()); // Batch 10 (FIN-22): same default on every tab
  const [payrollClientFilter, setPayrollClientFilter] = useState<number | "all">("all");
  const [expandedRow, setExpandedRow] = useState<number | null>(null);
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [editingPaidAt, setEditingPaidAt] = useState<number | null>(null);
  const [editingRecordUpdatedAt, setEditingRecordUpdatedAt] = useState<number | null>(null);
  const [editValues, setEditValues] = useState<Partial<StatusRecord>>({});

  const { data: statusRecords = [], isLoading: loadingStatus, refetch: refetchStatus } =
    trpc.payrollV2.getStatusPage.useQuery({ month: statusMonth });

  // Batch 10 (FIN-01): "Unmark" became "Reverse payment" — it clears what was paid, so it asks for a reason.
  const [reverseRow, setReverseRow] = useState<{ id: number; label: string; paid: number } | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const setStatusMutation = trpc.payrollV2.setStatus.useMutation({
    onSuccess: (_r, v) => { idem.settle(v.idempotencyKey); refetchStatus(); setReverseRow(null); setReverseReason(""); toast.success(v.status === "pending" ? "Payment reversed" : "Status updated"); },
    onError: (e, v) => { idem.settleOnError(v.idempotencyKey, e); toast.error(e.message); },
  });

  const updateRecordMutation = trpc.payrollV2.updateRecord.useMutation({
    onError: (e) => { if (e.data?.code === "CONFLICT") toast.error("⚠️ " + e.message); else toast.error(e.message); },
    onSuccess: () => {
      refetchStatus();
      setEditingRow(null);
      setEditValues({});
      toast.success("Record updated");
    },
  });

  // Upload tab
  const [uploadDialog, setUploadDialog] = useState(false);
  const [uploadMonth, setUploadMonth] = useState<string>(() => payrollWorkingMonth()); // Batch 10 (FIN-22): same default on every tab
  // Commission cycle: the cycle this salary upload links to (default = same month)
  const [uploadCommissionCycle, setUploadCommissionCycle] = useState<string>(() => payrollWorkingMonth()); // Batch 10 (FIN-22): same default on every tab
  const [uploadNote, setUploadNote] = useState<string>("");
  const [parsedRows, setParsedRows] = useState<ParsedRow[]>([]);
  const [parsedColumns, setParsedColumns] = useState<string[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [uploadWarnings, setUploadWarnings] = useState<Warning[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const uploadMutation = trpc.payrollV2.uploadPayrollV2.useMutation({
    onSuccess: (data) => {
      const warns = (data as { count: number; warnings: Warning[] }).warnings ?? [];
      if (warns.length > 0) {
        setUploadWarnings(warns);
        toast.success(`Uploaded ${(data as { count: number }).count} records — ${warns.length} warnings`);
      } else {
        toast.success(`Uploaded ${(data as { count: number }).count} payroll records for ${formatMonthLabel(uploadMonth)}`);
        setUploadDialog(false);
        setParsedRows([]);
      }
      setStatusMonth(uploadMonth);
      setActiveTab("status");
      utils.payrollV2.getStatusPage.invalidate({ month: uploadMonth });
    },
    onError: (e) => toast.error(e.message),
  });

  // ── Excel parsing ──
  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    setParsedRows([]);
    setUploadWarnings([]);

    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const data = new Uint8Array(ev.target!.result as ArrayBuffer);
        const wb = XLSX.read(data, { type: "array" });
        // Find "Payroll" tab or fall back to first sheet
        const sheetName = wb.SheetNames.find(n => n.toLowerCase() === "payroll") ?? wb.SheetNames[0];
        const ws = wb.Sheets[sheetName];
        const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: null });
        const fmtRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: null, raw: false });

        if (raw.length === 0) { setParseError("The file appears to be empty."); return; }
        // Batch 6 item 6: the header row must carry every required column.
        const headerRow = ((XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, blankrows: false })[0] ?? []) as unknown[]).map(h => String(h ?? "").trim()).filter(Boolean);
        const missingCols = missingPayrollColumns(headerRow);
        if (missingCols.length) { setParseError(`Missing required column(s): ${missingCols.join(", ")}. Nothing was loaded.`); return; }

        const norm = (k: string) => k.toLowerCase().replace(/[\s()%_-]/g, "");
        const rejects: string[] = [];
        const rows: ParsedRow[] = raw.map((r, i) => {
          const fr = fmtRows[i] ?? {};
          const get = (key: string) => {
            const found = Object.keys(r).find(k => norm(k) === norm(key));
            return found ? r[found] : null;
          };
          const getFmt = (key: string) => {
            const found = Object.keys(fr).find(k => norm(k) === norm(key));
            return found ? fr[found] : null;
          };
          // F08: strict money parsing. A non-blank cell that is not a plain number ("EGP 10000",
          // "#VALUE!", "100abc") REJECTS the upload instead of silently becoming a blank salary.
          const crdtsLabel = String(get("CRDTS") ?? "");
          const num = (v: unknown, label = "money"): number | undefined => {
            if (v == null || v === "") return undefined;
            if (typeof v === "number") {
              if (Number.isFinite(v)) return v;
              rejects.push(`row ${i + 2} (${crdtsLabel}): ${label} is not a finite number`);
              return undefined;
            }
            const clean = String(v).replace(/[,\s]/g, "");
            if (clean === "") return undefined;
            if (!/^-?\d+(\.\d+)?$/.test(clean)) {
              rejects.push(`row ${i + 2} (${crdtsLabel}): unreadable ${label} "${String(v)}"`);
              return undefined;
            }
            return Number(clean);
          };
          const money = (...keys: string[]) => {
            for (const k of keys) { const raw = get(k); if (raw != null && raw !== "") return num(raw, k); }
            return undefined;
          };
          // Hours: "166:48", 166.8, time-cells — all handled. Unreadable → row rejected (never silently dropped).
          const hrs = (key: string): number | undefined => {
            const v = get(key);
            if (v == null || v === "") return undefined;
            const h = toDecimalHours(v, getFmt(key));
            if (h == null) { rejects.push(`row ${i + 2} (${String(get("CRDTS") ?? "")}): unreadable ${key} "${v}"`); return undefined; }
            return round2(h);
          };
          return {
            crdts: String(get("CRDTS") ?? "").trim(),
            alias: String(get("Alias") ?? "").trim(),
            agentCode: (String(get("Agent Code") ?? "").trim() || String(get("CRDTS") ?? "").trim()),
            // If alias is missing, look it up from workforce list by CRDTS
            agentName: String(get("Alias") ?? get("alias") ?? get("Agent Name") ?? get("agent name") ?? "").trim() || undefined,
            workingHours: hrs("Working Hours"),
            baseSalary: money("Base Salary (EGP)"),
            ot1x5Hours: hrs("OT 1.5x Hours"),
            ot1x5Pay: money("OT 1.5x Pay (EGP)"),
            ot2xHours: hrs("OT 2x Hours"),
            ot2xPay: money("OT 2x Pay (EGP)"),
            ot3xHours: hrs("OT 3x Hours"),
            ot3xPay: money("OT 3x Pay (EGP)"),
            coachingBonus: money("Coaching Bonus (EGP)"),
            qualityDeductions: money("Quality/Attendance Deductions (EGP)", "Quality Deductions (EGP)"),
            attendanceDeductions: money("Attendance Deductions (EGP)"),
            totalDeductions: money("Total Deductions (EGP)"),
            netPay: money("NET PAY (EGP)", "Net Pay (EGP)"),
            qualityDetail: String(get("Quality Detail") ?? "").trim(),
            attendanceDetail: String(get("Attendance Detail") ?? "").trim(),
          };
        }).filter(r => r.crdts !== "");

        for (const r of rows) {
          if (r.baseSalary == null) rejects.push(`CRDTS ${r.crdts}: Base Salary is missing`);
          if (r.workingHours == null) rejects.push(`CRDTS ${r.crdts}: Working Hours is missing`);
          if (r.totalDeductions == null) rejects.push(`CRDTS ${r.crdts}: Total Deductions is missing`);
          if (r.netPay == null) rejects.push(`CRDTS ${r.crdts}: NET PAY is missing`);
        }
        // A row that names an employee (alias / agent code) but has no CRDTS is an error, not something to
        // drop silently. A totals/summary row (no name, or labelled "Total") is ignored.
        const pick = (r0: Record<string, unknown>, key: string) => { const f = Object.keys(r0).find(k => norm(k) === norm(key)); return f ? String(r0[f] ?? "").trim() : ""; };
        const namedNoCrdts = raw.filter(r0 => {
          if (pick(r0, "CRDTS")) return false;
          const label = pick(r0, "Alias") || pick(r0, "Agent Code") || pick(r0, "Agent Name");
          return !!label && !/^(grand\s*)?totals?$/i.test(label);
        }).length;
        if (namedNoCrdts > 0) rejects.push(`${namedNoCrdts} named row(s) have no CRDTS`);
        // Duplicate employees are refused ("last row wins" hid mistakes).
        rejects.push(...findDuplicatePayrollRows(rows));
        if (rejects.length > 0) {
          setParseError(`${rejects.length} problem(s) found (unreadable hours/amounts or missing salary) — nothing was loaded. Fix the sheet and re-upload. ${rejects.slice(0, 6).join("; ")}${rejects.length > 6 ? ` … +${rejects.length - 6} more` : ""}`);
          return;
        }
        if (rows.length === 0) {
          setParseError("No valid rows found. Make sure the 'CRDTS' column is present.");
          return;
        }
        setParsedRows(rows);
        setParsedColumns(headerRow);
      } catch {
        setParseError("Failed to parse the file. Please use the Python-generated payroll file.");
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function downloadTemplate() {
    const headers = [
      "CRDTS", "Alias", "Working Hours", "Base Salary (EGP)",
      "OT 1.5x Hours", "OT 1.5x Pay (EGP)",
      "OT 2x Hours", "OT 2x Pay (EGP)",
      "OT 3x Hours", "OT 3x Pay (EGP)",
      "Coaching Bonus (EGP)",
      "Quality/Attendance Deductions (EGP)", "Total Deductions (EGP)", "NET PAY (EGP)",
      "Quality Detail", "Attendance Detail",
    ];
    const example = ["67164", "Alex", 166, 12450, 12, 1350, 8, 1200, 0, 0, 75, 150, 150, 14925, "Lateness: 75 EGP", ""];
    const ws = XLSX.utils.aoa_to_sheet([headers, example]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Payroll");
    XLSX.writeFile(wb, "payroll_template.xlsx");
  }

  // Sanitize cell values to prevent CSV/Excel formula injection
  const sanitizeCell = (val: unknown): string => {
    const s = String(val ?? "");
    // Strip leading =, +, -, @ which are Excel formula triggers
    if (s.length > 0 && '=+-@'.includes(s[0])) return "'" + s; return s;
  };

  function exportStatusCSV() {
    const rows = (statusRecords as StatusRecord[]).map(r => ({
      CRDTS: sanitizeCell(r.crdts),
      "Agent Code": sanitizeCell(r.agentCode),
      Alias: sanitizeCell(r.alias),
      "Working Hours": r.workingHours ?? "",
      "Base Salary (EGP)": r.baseSalary ?? "",
      "OT 1.5x Hours": r.ot1x5Hours ?? "",
      "OT 1.5x Pay (EGP)": r.ot1x5Pay ?? "",
      "OT 2x Hours": r.ot2xHours ?? "",
      "OT 2x Pay (EGP)": r.ot2xPay ?? "",
      "OT 3x Hours": r.ot3xHours ?? "",
      "OT 3x Pay (EGP)": r.ot3xPay ?? "",
      "Coaching Bonus (EGP)": r.coachingBonus ?? "",
      "Commission (EGP)": r.commissionEgp ?? "",
      "Total Deductions (EGP)": r.totalDeductions ?? "",
      "Net Pay (EGP)": r.netPay ?? "",
      "Final Total (Net + Commission + Adjustments) (EGP)": finalPay(r, (r as StatusRecord).adjustments ?? []).toString(), // a legitimate 0 exports as "0", not blank
      Status: r.paymentStatus ?? "pending",
      "Paid By": (r as Record<string,unknown>).paidBy as string ?? "",
      "Paid At": r.paidAt ? new Date(r.paidAt).toLocaleDateString("en-EG") : "",
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb2 = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb2, ws, "Payroll Status");
    XLSX.writeFile(wb2, `payroll_status_${statusMonth}.xlsx`);
  }

  // Build traineeCode → clientId lookup for client filter
  const tcToClientId = (() => {
    type WfAgent = { traineeCode: string; campaignId?: number | null };
    type CampaignItem = { id: number; clientId?: number | null };
    const camMap = new Map<number, number | null | undefined>(
      (campaignsList as CampaignItem[]).map(c => [c.id, c.clientId])
    );
    const m = new Map<string, number | null | undefined>();
    (wfAgents as WfAgent[]).forEach(a => {
      if (a.traineeCode) m.set(a.traineeCode, a.campaignId != null ? camMap.get(a.campaignId) : null);
    });
    return m;
  })();

  const allRecords = statusRecords as StatusRecord[];
  const records = payrollClientFilter === "all"
    ? allRecords
    : allRecords.filter(r => {
        const clientId = r.traineeCode ? tcToClientId.get(r.traineeCode) : undefined;
        return clientId === payrollClientFilter;
      });

  // Net manual adjustment for a record: + bonuses − deductions.
  const adjNet = (r: StatusRecord) => sumAdjustments(r.adjustments ?? []);
  // Final pay an agent actually receives = net pay + commission + adjustments — from the SHARED formula.
  const rowTotal = (r: StatusRecord) => finalPay(r, r.adjustments ?? []);
  // Aggregate payroll totals — memoized to avoid 10+ reduce passes on every render.
  const { paidCount, pendingCount, totalNetPay, totalPaidNetPay, totalPendingNetPay,
    totalBaseSalary, totalOtPay, totalCoachingBonus, totalCommission,
    totalAdjBonuses, totalDeductions, totalAdjDeductions } = useMemo(() => {
    const _rowTotal = (r: StatusRecord) => finalPay(r, r.adjustments ?? []);
    const _paidOf = (r: StatusRecord) => {
      const paid = n((r as Record<string, unknown>).amountPaid as string | undefined);
      if (paid > 0) return paid;
      return r.paymentStatus === "paid" ? _rowTotal(r) : 0;
    };
    const pc = records.filter(r => r.paymentStatus === "paid").length;
    const tnp = records.reduce((sum, r) => sum + _rowTotal(r), 0);
    const tpnp = records.reduce((sum, r) => sum + _paidOf(r), 0);
    return {
      paidCount: pc, pendingCount: records.length - pc,
      totalNetPay: tnp, totalPaidNetPay: tpnp,
      totalPendingNetPay: Math.max(0, tnp - tpnp),
      totalBaseSalary: records.reduce((sum, r) => sum + n(r.baseSalary), 0),
      totalOtPay: records.reduce((sum, r) => sum + n(r.ot1x5Pay) + n(r.ot2xPay) + n(r.ot3xPay), 0),
      totalCoachingBonus: records.reduce((sum, r) => sum + n(r.coachingBonus), 0),
      totalCommission: records.reduce((sum, r) => sum + n(r.commissionEgp), 0),
      totalAdjBonuses: records.reduce((sum, r) => sum + (r.adjustments ?? []).filter(a => a.type === "bonus").reduce((s, a) => s + n(a.amount), 0), 0),
      totalDeductions: records.reduce((sum, r) => sum + n(r.totalDeductions), 0),
      totalAdjDeductions: records.reduce((sum, r) => sum + (r.adjustments ?? []).filter(a => a.type === "deduction").reduce((s, a) => s + n(a.amount), 0), 0),
    };
  }, [records]);

  return (
    <div className="space-y-6">
      <QueryError error={bulkError} onRetry={() => refetchBulk()} />
      {/* Batch 10 (FIN-01): reversing a payment clears what was paid — only for money returned / never sent. */}
      <Dialog open={reverseRow !== null} onOpenChange={o => { if (!o) { setReverseRow(null); setReverseReason(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Reverse payment — {reverseRow?.label}</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            <p>This sets <strong>EGP {(reverseRow?.paid ?? 0).toLocaleString()}</strong> back to unpaid. Use it only if the money was returned or the transfer never happened.</p>
            <p className="rounded-md border border-amber-200 bg-amber-50 text-amber-800 px-3 py-2 text-xs">
              To <strong>correct an amount</strong>, don't reverse: use the pencil (edit) or add an adjustment. What was already paid is kept and only the difference becomes due.
            </p>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Reason (required)</label>
              <Input value={reverseReason} onChange={e => setReverseReason(e.target.value)} placeholder="e.g. bank transfer bounced on 2 Nov" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setReverseRow(null); setReverseReason(""); }}>Cancel</Button>
            <Button className="bg-amber-600 hover:bg-amber-700 text-white"
              disabled={!reverseRow || reverseReason.trim().length < 5 || setStatusMutation.isPending}
              onClick={() => reverseRow && setStatusMutation.mutate({ id: reverseRow.id, status: "pending", reason: reverseReason.trim(), idempotencyKey: idem.keyFor("setStatus", [reverseRow.id, "pending"]) })}>
              Reverse payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Payroll</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Manage monthly agent payroll — upload, track, and confirm payments</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={downloadTemplate}>
            <Download className="h-3.5 w-3.5" /> Download Template
          </Button>
          <Button size="sm" className="gap-1.5" onClick={() => { setParsedRows([]); setParseError(null); setUploadWarnings([]); setUploadDialog(true); }}>
            <Upload className="h-3.5 w-3.5" /> Upload Payroll Sheet
          </Button>
        </div>
      </div>

      {/* Commission reminder banner */}
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 flex gap-3">
        <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 flex-shrink-0" />
        <p className="text-xs text-amber-800">
          <strong>Don't forget commission:</strong> After uploading this payroll, go to the{" "}
          <strong>Commission</strong> tab and upload commission for 2 months ago
          (e.g. if this is May payroll → upload March commission).
          Commission is separate from salary and must be uploaded independently.
        </p>
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 border-b overflow-x-auto">
        {(["status", "bulk", "stats", "adjustments", "trainers", "upload", "manual_entry"] as const).filter(tab => tab !== "manual_entry" || canManageManualPayroll).map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              activeTab === tab
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab === "status" ? "Payment Status" : tab === "bulk" ? "Bulk Pay" : tab === "stats" ? "Stats" : tab === "adjustments" ? "Manual Adjustments" : tab === "trainers" ? "Trainee Salaries" : tab === "manual_entry" ? "Manual Entry" : "Upload History"}
          </button>
        ))}
      </div>

      {/* ── Payment Status Tab ── */}
      {activeTab === "status" && (
        <div className="space-y-4">
          {/* Client filter chips (show only when more than one client exists) */}
          {(clientsList as Array<{ id: number; name: string; colorHex: string; isActive: boolean }>).filter(cl => cl.isActive).length > 1 && (
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setPayrollClientFilter("all")}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition-all ${
                  payrollClientFilter === "all"
                    ? "bg-primary text-primary-foreground border-primary"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                All Clients
              </button>
              {(clientsList as Array<{ id: number; name: string; colorHex: string; isActive: boolean }>)
                .filter(cl => cl.isActive)
                .map(cl => (
                  <button
                    key={cl.id}
                    onClick={() => setPayrollClientFilter(cl.id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium border transition-all ${
                      payrollClientFilter === cl.id ? "text-white border-transparent" : "border-border text-muted-foreground hover:text-foreground"
                    }`}
                    style={payrollClientFilter === cl.id ? { backgroundColor: cl.colorHex } : {}}
                  >
                    {cl.name}
                  </button>
                ))}
            </div>
          )}

          {/* Month picker */}
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <label className="text-sm font-medium">Month:</label>
              <input
                type="month"
                value={statusMonth}
                onChange={e => setStatusMonth(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
              />
            </div>
            <div className="flex items-center gap-3">
              <span className="text-sm text-muted-foreground">
                <span className="font-medium text-emerald-600">{paidCount} Paid</span>
                {" · "}
                <span className="font-medium text-amber-500">{pendingCount} Pending</span>
                {" · "}
                {records.length} total
              </span>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={exportStatusCSV} disabled={records.length === 0}>
                <Download className="h-3.5 w-3.5" /> Export
              </Button>
            </div>
          </div>

          {/* ── Totals Summary Bar ── */}
          {records.length > 0 && (
            <div className="grid grid-cols-3 gap-3">
              <Card>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground mb-1">Total to Disburse</p>
                  <p className="text-xl font-bold text-foreground">{fmtEGP(totalNetPay)}</p>
                  <p className="text-xs text-muted-foreground mt-1">{records.length} agents</p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground mb-1">Paid</p>
                  <p className="text-xl font-bold text-emerald-600">{fmtEGP(totalPaidNetPay)}</p>
                  <p className="text-xs text-muted-foreground mt-1">{paidCount} agents</p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground mb-1">Pending</p>
                  <p className="text-xl font-bold text-amber-500">{fmtEGP(totalPendingNetPay)}</p>
                  <p className="text-xs text-muted-foreground mt-1">{pendingCount} agents</p>
                </CardContent>
              </Card>
            </div>
          )}

          {/* ── Breakdown Bar ── */}
          {records.length > 0 && (
            <div className="rounded-xl border bg-muted/30 px-5 py-3">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Breakdown</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-1.5 text-sm">
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Base Salaries</span><span className="font-medium">{fmtEGP(totalBaseSalary)}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">OT Pay</span><span className="font-medium">{fmtEGP(totalOtPay)}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Coaching Bonus</span><span className="font-medium text-emerald-600">{fmtEGP(totalCoachingBonus)}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Commission</span><span className="font-medium text-blue-600">{fmtEGP(totalCommission)}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Other Bonuses</span><span className="font-medium text-emerald-600">{fmtEGP(totalAdjBonuses)}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Deductions</span><span className="font-medium text-red-500">−{fmtEGP(totalDeductions)}</span></div>
                <div className="flex justify-between gap-2"><span className="text-muted-foreground">Other Deductions</span><span className="font-medium text-red-500">−{fmtEGP(totalAdjDeductions)}</span></div>
                <div className="flex justify-between gap-2 font-semibold border-t pt-1.5 col-span-2 sm:col-span-4"><span>Total to Disburse</span><span className="text-emerald-700">{fmtEGP(totalNetPay)}</span></div>
              </div>
            </div>
          )}
          {loadingStatus ? (
            <div className="space-y-2">{[1,2,3,4,5].map(i => <div key={i} className="h-12 rounded-lg bg-muted/40 animate-pulse" />)}</div>
          ) : records.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-16 gap-3">
                <FileSpreadsheet className="h-10 w-10 text-muted-foreground/40" />
                <p className="text-base font-medium text-muted-foreground">No payroll data for {formatMonthLabel(statusMonth)}</p>
                <p className="text-sm text-muted-foreground/70">Upload a payroll sheet to see records here</p>
                <Button size="sm" className="mt-2 gap-1.5" onClick={() => setUploadDialog(true)}>
                  <Upload className="h-3.5 w-3.5" /> Upload Payroll Sheet
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/30">
                        <th className="text-left px-4 py-3 font-medium w-8"></th>
                        <th className="text-left px-4 py-3 font-medium">CRDTS</th>
                        <th className="text-left px-4 py-3 font-medium">Name</th>
                        <th className="text-left px-4 py-3 font-medium">Alias</th>
                        <th className="text-right px-4 py-3 font-medium">Base + OT</th>
                        <th className="text-right px-4 py-3 font-medium text-blue-600">Commission</th>
                        <th className="text-right px-4 py-3 font-medium text-emerald-600">Total Salary</th>
                        <th className="text-center px-4 py-3 font-medium">Status</th>
                        <th className="text-center px-4 py-3 font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {records.map((r) => (
                        <>
                          <tr key={r.id} className="hover:bg-muted/20 transition-colors">
                            {/* Expand toggle */}
                            <td className="px-2 py-3">
                              <button
                                onClick={() => setExpandedRow(expandedRow === r.id ? null : r.id)}
                                className="text-muted-foreground hover:text-foreground"
                              >
                                {expandedRow === r.id ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                              </button>
                            </td>
                            <td className="px-4 py-3 font-mono font-medium">{r.crdts ?? "—"}</td>
                            <td className="px-4 py-3">{r.fullName ?? "—"}</td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span>{r.alias?.replace(/\s*\(\d+\)$/, "") || (() => { const a = (allForDisplay as Array<Record<string,unknown>>).find(x => x.crdts === r.crdts || x.traineeCode === r.agentCode); return a ? String(a.alias ?? a.fullName ?? "") : ""; })() || r.agentCode || "—"}</span>
                        {statusBadge((allForDisplay as Array<Record<string,unknown>>).find(x => x.crdts === r.crdts || x.traineeCode === r.agentCode)?.agentStatus as string | null)}
                                {r.agentCode && r.alias && <span className="text-xs text-muted-foreground font-mono">{r.agentCode}</span>}
                                {r.agentStatus === "resigned" && <span className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-orange-100 text-orange-700 border border-orange-200">Resigned</span>}
                                {r.agentStatus === "terminated" && <span className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-red-100 text-red-700 border border-red-200">Terminated</span>}
                                {r.pendingLeave && <span className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-amber-100 text-amber-700 border border-amber-200">Leaving {r.pendingLeave.lastWorkingDay ?? ""}</span>}
                                {(r.advances?.length ?? 0) > 0 && (
                                  <span
                                    className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-purple-100 text-purple-700 border border-purple-200"
                                    title={(r.advances ?? []).map(a => `EGP ${Number(a.amountEgp).toLocaleString()} on ${a.issuedDate}${a.deductCycle ? ` → ${a.deductCycle}` : ""}${a.reason ? ` — ${a.reason}` : ""}`).join("\n") + "\nNot deducted automatically — handle in the Advances page."}
                                  >
                                    Took salary advance · EGP {Number(r.advanceTotalEgp ?? 0).toLocaleString()}
                                  </span>
                                )}
                                {shouldShowCommissionAlarm(r.commissionOnFile, Number(r.commissionOnFileEgp ?? 0), n(r.commissionEgp)) && (
                                  <span
                                    className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-blue-100 text-blue-700 border border-blue-200"
                                    title={"The commission file has a different amount than this row.\nNothing is added automatically — type the commission on the row (Edit)."}
                                  >
                                    Commission on file · EGP {Number(r.commissionOnFileEgp ?? 0).toLocaleString()}{n(r.commissionEgp) > 0 ? ` (row has ${n(r.commissionEgp).toLocaleString()})` : " — not on this row"}
                                  </span>
                                )}
                                {r.unknownAgent && (
                                  <span
                                    className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium bg-red-100 text-red-700 border border-red-200"
                                    title="No agent in the Hub holds this number. Check the number in the payroll file or on the agent's profile before paying."
                                  >
                                    Unknown agent
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right text-muted-foreground">{fmtEGP(n(r.netPay))}</td>
                            <td className="px-4 py-3 text-right font-medium text-blue-600">{n(r.commissionEgp) > 0 ? fmtEGP(n(r.commissionEgp)) : <span className="text-muted-foreground/40">—</span>}</td>
                            <td className="px-4 py-3 text-right font-semibold text-emerald-600">
                              {fmtEGP(rowTotal(r))}
                              {adjNet(r) !== 0 && (
                                <span className={`block text-[10px] font-medium ${adjNet(r) > 0 ? "text-emerald-600" : "text-red-600"}`}>
                                  {adjNet(r) > 0 ? "+" : "−"}{fmtEGP(Math.abs(adjNet(r)))} adj
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-center">
                              {r.paymentStatus === "paid" ? (
                                <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 gap-1">
                                  <CheckCircle2 className="h-3 w-3" /> Paid
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="text-amber-600 border-amber-300 gap-1">
                                  <Clock className="h-3 w-3" /> Pending
                                </Badge>
                              )}
                            </td>
                            <td className="px-4 py-3 text-center">
                              <div className="flex items-center justify-center gap-1">
                                <Button
                                  variant="ghost" size="sm"
                                  className="text-xs h-7 text-blue-600 hover:text-blue-700"
                                  onClick={() => { setEditingRow(r.id); setEditValues({ ...r }); setEditingPaidAt((r as Record<string,unknown>).paidAt as number | null ?? null); setEditingRecordUpdatedAt((r as Record<string,unknown>).recordUpdatedAt as number | null ?? null); }}
                                >
                                  <Pencil className="h-3 w-3" />
                                </Button>
                                {r.paymentStatus === "paid" ? (
                                  <Button variant="ghost" size="sm" className="text-xs h-7 text-amber-600 hover:text-amber-700"
                                    title="Only when the money was returned or the payment never happened"
                                    onClick={() => { setReverseRow({ id: r.id, label: String(r.alias ?? r.crdts ?? r.id), paid: n((r as Record<string, unknown>).amountPaid as string | undefined) || rowTotal(r) }); setReverseReason(""); }}
                                    disabled={setStatusMutation.isPending}>
                                    Reverse
                                  </Button>
                                ) : (
                                  <Button variant="ghost" size="sm" className="text-xs h-7 text-emerald-600 hover:text-emerald-700"
                                    onClick={() => setStatusMutation.mutate({ id: r.id, status: "paid", idempotencyKey: idem.keyFor("setStatus", [r.id, "paid"]) })}
                                    disabled={setStatusMutation.isPending}>
                                    Mark Paid
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                          {/* Expanded breakdown row */}
                          {expandedRow === r.id && (
                            <tr key={`${r.id}-expand`} className="bg-muted/10">
                              <td colSpan={9} className="px-8 py-4">
                                <div className="grid grid-cols-3 gap-6">
                                  {/* Col 1: Earnings */}
                                  <div>
                                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Earnings Breakdown</p>
                                    <div className="space-y-1 text-xs">
                                      <div className="flex justify-between"><span>Base Salary</span><span className="font-medium">{fmtEGP(r.baseSalary)}</span></div>
                                      <div className="flex justify-between text-muted-foreground"><span>Working Hours</span><span>{fmtHrs(r.workingHours)}</span></div>
                                      {n(r.ot1x5Hours) > 0 && <>
                                        <div className="flex justify-between text-blue-600"><span>OT 1.5× ({fmtHrs(r.ot1x5Hours)})</span><span className="font-medium">{fmtEGP(r.ot1x5Pay)}</span></div>
                                      </>}
                                      {n(r.ot2xHours) > 0 && <>
                                        <div className="flex justify-between text-blue-600"><span>OT 2× ({fmtHrs(r.ot2xHours)})</span><span className="font-medium">{fmtEGP(r.ot2xPay)}</span></div>
                                      </>}
                                      {n(r.ot3xHours) > 0 && <>
                                        <div className="flex justify-between text-blue-600"><span>OT 3× ({fmtHrs(r.ot3xHours)})</span><span className="font-medium">{fmtEGP(r.ot3xPay)}</span></div>
                                      </>}
                                      {n(r.coachingBonus) > 0 && (
                                        <div className="flex justify-between text-green-600"><span>Coaching Bonus</span><span className="font-medium">{fmtEGP(r.coachingBonus)}</span></div>
                                      )}
                                      <div className="flex justify-between text-red-500 border-t pt-1 mt-1">
                                        <span>Deductions</span><span>-{fmtEGP(r.totalDeductions)}</span>
                                      </div>
                                      <div className="flex justify-between text-emerald-600 font-semibold border-t pt-1 mt-1">
                                        <span>Net Pay</span><span>{fmtEGP(r.netPay)}</span>
                                      </div>
                                      {n(r.commissionEgp) > 0 && (
                                        <div className="flex justify-between text-blue-600"><span>Commission</span><span>+{fmtEGP(r.commissionEgp)}</span></div>
                                      )}
                                      {(r.adjustments ?? []).map((a, i) => (
                                        <div key={i} className={`flex justify-between ${a.type === "deduction" ? "text-red-500" : "text-green-600"}`}>
                                          <span>{a.label || (a.type === "deduction" ? "Other Deduction" : "Other Bonus")}</span>
                                          <span>{a.type === "deduction" ? "−" : "+"}{fmtEGP(Math.abs(n(a.amount)))}</span>
                                        </div>
                                      ))}
                                      {(n(r.commissionEgp) > 0 || adjNet(r) !== 0) && (
                                        <div className="flex justify-between text-emerald-700 font-bold border-t pt-1 mt-1">
                                          <span>Final Total</span><span>{fmtEGP(rowTotal(r))}</span>
                                        </div>
                                      )}
                                      {n((r as StatusRecord & { amountPaid?: string | null }).amountPaid) > 0 && r.paymentStatus !== "paid" && (
                                        <>
                                          <div className="flex justify-between text-blue-600 mt-1">
                                            <span>Paid so far</span><span>{fmtEGP(n((r as StatusRecord & { amountPaid?: string | null }).amountPaid))}</span>
                                          </div>
                                          <div className="flex justify-between text-amber-600 font-medium">
                                            <span>Remaining</span><span>{fmtEGP(Math.max(0, rowTotal(r) - n((r as StatusRecord & { amountPaid?: string | null }).amountPaid)))}</span>
                                          </div>
                                        </>
                                      )}
                                      {r.paidAt && (
                                        <div className="flex justify-between text-muted-foreground mt-1">
                                          <span>Paid</span><span>{new Date(r.paidAt).toLocaleDateString("en-EG")}</span>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                  {/* Col 2: Deduction detail */}
                                  <div>
                                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Deduction Detail</p>
                                    <div className="space-y-1 text-xs">
                                      {r.qualityDetail && r.qualityDetail !== "" ? (
                                        <div>
                                          <p className="text-muted-foreground font-medium mb-0.5">Quality:</p>
                                          <p className="text-red-500">{r.qualityDetail}</p>
                                        </div>
                                      ) : <p className="text-muted-foreground/50">No quality deductions</p>}
                                      {r.attendanceDetail && r.attendanceDetail !== "" && (
                                        <div className="mt-2">
                                          <p className="text-muted-foreground font-medium mb-0.5">Attendance:</p>
                                          <p className="text-red-500">{r.attendanceDetail}</p>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                  {/* Col 3: Payment preferences */}
                                  <PaymentPreferencesInline agentCode={r.traineeCode ?? r.agentCode} />
                                </div>
                              </td>
                            </tr>
                          )}
                        </>
                      ))}
                    </tbody>
                    {/* Totals footer */}
                    <tfoot>
                      <tr className="border-t bg-muted/30 font-semibold">
                        <td colSpan={4} className="px-4 py-3 text-right text-sm">Totals:</td>
                        <td className="px-4 py-3 text-right text-sm">{fmtEGP(records.reduce((s, r) => s + n(r.netPay), 0))}</td>
                        <td className="px-4 py-3 text-right text-sm text-blue-600">{fmtEGP(records.reduce((s, r) => s + n(r.commissionEgp), 0))}</td>
                        <td className="px-4 py-3 text-right text-sm text-emerald-600">{fmtEGP(totalNetPay)}</td>
                        <td colSpan={2} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* ── Manual Adjustments Tab ── */}
      {activeTab === "bulk" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <input type="month" value={bulkMonth} onChange={e => { setBulkMonth(e.target.value); setSelectedIds(new Set()); }} className="border rounded-md px-3 py-1.5 text-sm bg-background" />
            <span className="text-sm text-muted-foreground">{pending.length} pending · {paid.length} paid</span>
            {selectedIds.size > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <Button size="sm" disabled={bulkMarkPaid.isPending} onClick={() => {
                  if (confirm(`Mark ${selectedIds.size} agent(s) as fully paid?`))
                    { const ids = Array.from(selectedIds).sort((a, b) => a - b); bulkMarkPaid.mutate({ ids, month: bulkMonth, idempotencyKey: idem.keyFor("bulkMarkPaid", [ids, bulkMonth]) }); }
                }} className="text-white" style={{ background: "oklch(0.55 0.18 145)" }}>
                  ✓ Mark {selectedIds.size} fully paid
                </Button>
                <Button size="sm" variant="outline" onClick={() => setShowBulkPartial(!showBulkPartial)}>
                  Partial pay {selectedIds.size} agents
                </Button>
                {showBulkPartial && (
                  <div className="flex items-center gap-2">
                    <Input
                      type="number" placeholder="EGP amount each" value={bulkPartialAmt}
                      onChange={e => setBulkPartialAmt(e.target.value)}
                      className="h-8 w-40 text-sm"
                    />
                    <Button size="sm" className="h-8 text-white" style={{ background: "oklch(0.55 0.18 145)" }}
                      disabled={bulkPartialPay.isPending || !bulkPartialAmt}
                      onClick={() => {
                        const a = parseFloat(bulkPartialAmt);
                        if (!a || a <= 0) return toast.error("Enter a valid amount");
                        if (!confirm(`Pay EGP ${a.toLocaleString()} to each of ${selectedIds.size} agents?`)) return;
                        { const ids = Array.from(selectedIds).sort((x, y) => x - y); bulkPartialPay.mutate({ ids, amountEach: a, month: bulkMonth, idempotencyKey: idem.keyFor("bulkPartialPay", [ids, a, bulkMonth]) }); }
                      }}>
                      {bulkPartialPay.isPending ? "Paying…" : "Pay"}
                    </Button>
                    <Button size="sm" variant="ghost" className="h-8" onClick={() => { setShowBulkPartial(false); setBulkPartialAmt(""); }}>✕</Button>
                  </div>
                )}
              </div>
            )}
          </div>
          {bulkLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : (
            <div className="rounded-xl border overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="border-b bg-muted/30">
                  <th className="px-3 py-2 w-8"><input type="checkbox" checked={selectedIds.size === pending.length && pending.length > 0} onChange={e => setSelectedIds(e.target.checked ? new Set(pending.map((r: BulkRow) => r.id)) : new Set())} /></th>
                  <th className="px-3 py-2 text-left">Agent</th><th className="px-3 py-2 text-right">Total Owed</th><th className="px-3 py-2 text-right">Paid So Far</th><th className="px-3 py-2 text-center">Status</th><th className="px-3 py-2 text-left">Paid By</th><th className="px-3 py-2"></th>
                </tr></thead>
                <tbody>
                  {bulkTyped.map((r: BulkRow) => {
                    // What bulk "Mark paid" will actually record: net + commission + adjustments.
                    const net = finalPay(r, r.adjustments ?? []);
                    const amtPaid = parseFloat(String(r.amountPaid ?? "0"));
                    const partial = amtPaid > 0 && r.paymentStatus !== "paid";
                    return (
                      <tr key={r.id} className="border-b last:border-0">
                        <td className="px-3 py-2 text-center">
                          {r.paymentStatus !== "paid" && <input type="checkbox" checked={selectedIds.has(r.id)} onChange={e => { const s = new Set(selectedIds); e.target.checked ? s.add(r.id) : s.delete(r.id); setSelectedIds(s); }} />}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-medium">
                              {(() => {
                                const cleanAlias = r.alias?.replace(/\s*\(\d+\)$/, "").trim();
                                if (cleanAlias) return cleanAlias;
                                const found = (allForDisplay as Array<Record<string,unknown>>).find(x => x.crdts === r.crdts || x.traineeCode === r.agentCode);
                                return found ? String(found.alias ?? found.fullName ?? r.crdts ?? "—") : (r.agentCode || r.crdts || "—");
                              })()}
                            </span>
                            {statusBadge((allForDisplay as Array<Record<string,unknown>>).find(x => x.crdts === r.crdts || x.traineeCode === r.agentCode)?.agentStatus as string | null)}
                            <span className="text-xs text-muted-foreground font-mono">{r.crdts}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right font-medium">EGP {net.toLocaleString()}</td>
                        <td className="px-3 py-2 text-right text-xs text-muted-foreground">{amtPaid > 0 ? `EGP ${amtPaid.toLocaleString()}` : "—"}</td>
                        <td className="px-3 py-2 text-center">
                          <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${r.paymentStatus === "paid" ? "bg-green-100 text-green-700" : partial ? "bg-amber-100 text-amber-700" : "bg-gray-100 text-gray-600"}`}>
                            {r.paymentStatus === "paid" ? "paid" : partial ? `partial (${Math.round(amtPaid/net*100)}%)` : "pending"}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">{r.paidBy ?? "—"}</td>
                        <td className="px-3 py-2">
                          {r.paymentStatus !== "paid" && (
                            <div className="flex items-center gap-1">
                              {partial && <Button size="sm" variant="outline" className="h-7 text-xs" disabled={payRemaining.isPending} onClick={() => payRemaining.mutate({ id: r.id, idempotencyKey: idem.keyFor("payRemaining", [r.id]) })}>Pay remaining</Button>}
                              {partialId === r.id ? (
                                <div className="flex items-center gap-1">
                                  <input type="number" placeholder="Amount" value={partialAmt} onChange={e => setPartialAmt(e.target.value)} className="w-24 h-7 border rounded px-2 text-xs bg-background" />
                                  <Button size="sm" className="h-7 text-xs text-white" style={{ background: "oklch(0.55 0.18 145)" }} disabled={partialPay.isPending} onClick={() => { const a = parseFloat(partialAmt); if (!a || a <= 0) return toast.error("Enter a valid amount"); partialPay.mutate({ id: r.id, amountPaid: a, idempotencyKey: idem.keyFor("partialPay", [r.id, a]) }); }}>Pay</Button>
                                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setPartialId(null); setPartialAmt(""); }}>✕</Button>
                                </div>
                              ) : (
                                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setPartialId(r.id)}>Partial pay</Button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {bulkTyped.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">No payroll data for {bulkMonth}</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === "stats" && (
        <div className="space-y-5">
          <div className="flex items-center gap-3">
            <input type="month" value={statsMonth} onChange={e => setStatsMonth(e.target.value)} className="border rounded-md px-3 py-1.5 text-sm bg-background" />
            {prevStatsData && <span className="text-xs text-muted-foreground">vs {prevStatsMonth}</span>}
          </div>
          {statsLoading ? <p className="text-sm text-muted-foreground">Loading…</p> :
          !statsData ? <p className="text-sm text-muted-foreground">No payroll data for this month.</p> : (() => {
            const s = statsData as Record<string, unknown>;
            const p = (prevStatsData ?? {}) as Record<string, unknown>;
            const fmtStat = (v: unknown) => `EGP ${Number(v).toLocaleString("en-EG", { maximumFractionDigits: 0 })}`;
            const diff = (curr: unknown, prev: unknown) => {
              const c = Number(curr ?? 0); const pr = Number(prev ?? 0);
              if (!pr) return null;
              const pct = Math.round(((c - pr) / pr) * 100);
              return { pct, up: pct >= 0 };
            };
            const paidByMap = (s.paidByBreakdown ?? {}) as Record<string, number>;
            const metrics = [
              { label: "Headcount", curr: s.headcount, prev: p.headcount, fmt: (v: unknown) => String(v), sub: `${s.pendingCount} pending` },
              { label: "Total Payroll", curr: s.totalNetPay, prev: p.totalNetPay, fmt: fmtStat },
              { label: "Avg Net Pay", curr: s.avgNetPay, prev: p.avgNetPay, fmt: fmtStat },
              { label: "Total Base Salary", curr: s.totalBaseSalary, prev: p.totalBaseSalary, fmt: fmtStat },
              { label: "Total OT Pay", curr: s.totalOTPay, prev: p.totalOTPay, fmt: fmtStat, sub: `${Number(s.otAgentCount)} agents · ${Number(s.totalOTHours).toFixed(1)}h` },
              { label: "Total Commission", curr: s.totalCommission, prev: p.totalCommission, fmt: fmtStat, sub: `${s.commissionAgentCount} agents` },
              { label: "Total Deductions", curr: s.totalDeductions, prev: p.totalDeductions, fmt: fmtStat },
              { label: "Quality Deductions", curr: s.totalQualityDeductions, prev: p.totalQualityDeductions, fmt: fmtStat },
              { label: "Attendance Deductions", curr: s.totalAttendanceDeductions, prev: p.totalAttendanceDeductions, fmt: fmtStat },
              { label: "Coaching Bonuses", curr: s.totalCoachingBonus, prev: p.totalCoachingBonus, fmt: fmtStat },
              { label: "Highest Pay", curr: s.maxNetPay, prev: p.maxNetPay, fmt: fmtStat },
              { label: "Lowest Pay", curr: s.minNetPay, prev: p.minNetPay, fmt: fmtStat },
            ];
            return (
              <div className="space-y-5">
                {/* Paid progress bar */}
                <div className="rounded-xl border p-4">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-sm font-semibold">Payment Progress</p>
                    <span className="text-xs text-muted-foreground">{Number(s.paidCount)}/{Number(s.headcount)} agents paid</span>
                  </div>
                  <div className="rounded-full h-3 overflow-hidden bg-muted">
                    <div className="h-full rounded-full bg-green-500 transition-all" style={{ width: `${Number(s.headcount) > 0 ? Math.round((Number(s.paidCount)/Number(s.headcount))*100) : 0}%` }} />
                  </div>
                  {Number(s.partiallyPaidCount) > 0 && <p className="text-xs text-amber-600 mt-1">{Number(s.partiallyPaidCount)} partially paid</p>}
                </div>

                {/* Metrics grid with MoM comparison */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {metrics.map(m => {
                    const d = diff(m.curr, m.prev);
                    return (
                      <div key={m.label} className="rounded-xl border p-4">
                        <p className="text-xs text-muted-foreground">{m.label}</p>
                        <p className="text-base font-bold mt-1">{m.fmt(m.curr)}</p>
                        {m.sub && <p className="text-[10px] text-muted-foreground mt-0.5">{m.sub}</p>}
                        {d && (
                          <p className={`text-[10px] font-medium mt-1 ${d.up ? "text-green-600" : "text-red-600"}`}>
                            {d.up ? "▲" : "▼"} {Math.abs(d.pct)}% vs {prevStatsMonth}
                          </p>
                        )}
                        {m.prev !== undefined && Number(m.prev) > 0 && (
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            prev: {m.fmt(m.prev)}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Top / bottom earner */}
                {(s.topEarner as Record<string,unknown>|null) && (
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="rounded-xl border p-4">
                      <p className="text-xs text-muted-foreground mb-1">🏆 Top Earner</p>
                      <p className="text-sm font-semibold">{String((s.topEarner as Record<string,unknown>).alias ?? "").replace(/\s*\(\d+\)$/,"") || String((s.topEarner as Record<string,unknown>).crdts ?? "—")}</p>
                      <p className="text-xs text-muted-foreground">{fmtStat((s.topEarner as Record<string,unknown>).netPay)}</p>
                    </div>
                    <div className="rounded-xl border p-4">
                      <p className="text-xs text-muted-foreground mb-1">📊 Pay Spread</p>
                      <p className="text-sm font-semibold">{fmtStat(s.maxNetPay)} — {fmtStat(s.minNetPay)}</p>
                      <p className="text-xs text-muted-foreground">Avg: {fmtStat(s.avgNetPay)}</p>
                    </div>
                  </div>
                )}

                {/* Who processed */}
                {Object.keys(paidByMap).length > 0 && (
                  <div className="rounded-xl border p-4">
                    <p className="text-xs font-semibold mb-2 text-muted-foreground">👤 Who Processed Payments</p>
                    <div className="space-y-1.5">
                      {Object.entries(paidByMap).sort((a,b) => b[1]-a[1]).map(([name, count]) => (
                        <div key={name} className="flex items-center gap-3">
                          <span className="text-sm flex-1">{name}</span>
                          <div className="flex-1 rounded-full h-1.5 overflow-hidden bg-muted">
                            <div className="h-full rounded-full bg-primary" style={{ width: `${(count / Math.max(...Object.values(paidByMap)))*100}%` }} />
                          </div>
                          <span className="text-xs text-muted-foreground w-16 text-right">{count} payment{count !== 1 ? "s" : ""}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {activeTab === "adjustments" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <label className="text-sm font-medium">Pay Cycle:</label>
              <input
                type="month"
                value={adjMonth}
                onChange={e => setAdjMonth(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
              />
            </div>
            <Button size="sm" className="gap-1.5" onClick={() => { setAdjEditId(null); setAdjForm({ crdts: "", type: "bonus", label: "", amount: "" }); setAdjDialog(true); }}>
              <PlusCircle className="h-3.5 w-3.5" /> Add Adjustment
            </Button>
          </div>

          {adjRows.length === 0 ? (
            <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">No manual adjustments for this pay cycle.</CardContent></Card>
          ) : (
            <Card>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/40">
                        <th className="px-4 py-3 text-left font-semibold text-muted-foreground">CRDTS</th>
                        <th className="px-4 py-3 text-left font-semibold text-muted-foreground">Type</th>
                        <th className="px-4 py-3 text-left font-semibold text-muted-foreground">Label / Reason</th>
                        <th className="px-4 py-3 text-right font-semibold text-muted-foreground">Amount (EGP)</th>
                        <th className="px-4 py-3 text-left font-semibold text-muted-foreground">Added By</th>
                        <th className="px-4 py-3 text-center font-semibold text-muted-foreground">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {adjRows.map((adj, idx) => (
                        <tr key={adj.id} className={`border-b last:border-0 ${idx % 2 === 0 ? "" : "bg-muted/20"}`}>
                          <td className="px-4 py-3 font-mono text-xs">{adj.crdts}</td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${
                              adj.type === "bonus" ? "bg-emerald-100 text-emerald-700" : "bg-red-100 text-red-700"
                            }`}>{adj.type === "bonus" ? "Bonus" : "Deduction"}</span>
                          </td>
                          <td className="px-4 py-3">{adj.label}</td>
                          <td className={`px-4 py-3 text-right font-semibold ${
                            adj.type === "bonus" ? "text-emerald-600" : "text-red-600"
                          }`}>{adj.type === "deduction" ? "-" : "+"}EGP {parseFloat(adj.amount).toLocaleString()}</td>
                          <td className="px-4 py-3 text-xs text-muted-foreground">{adj.createdBy ?? "—"}</td>
                          <td className="px-4 py-3 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <Button variant="ghost" size="sm" className="h-7 text-blue-600 hover:text-blue-700"
                                onClick={() => {
                                  setAdjEditId(adj.id);
                                  setAdjForm({ crdts: adj.crdts, type: adj.type as "bonus" | "deduction", label: adj.label, amount: adj.amount });
                                  setAdjDialog(true);
                                }}>
                                <Pencil className="h-3 w-3" />
                              </Button>
                              <Button variant="ghost" size="sm" className="h-7 text-red-500 hover:text-red-600"
                                onClick={() => { if (confirm("Delete this adjustment?")) deleteAdjMutation.mutate({ id: adj.id }); }}
                                disabled={deleteAdjMutation.isPending}>
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t bg-muted/30 font-semibold">
                        <td colSpan={3} className="px-4 py-3 text-right text-sm text-muted-foreground">{adjRows.length} adjustments</td>
                        <td className="px-4 py-3 text-right text-sm">
                          {(() => {
                            const total = adjRows.reduce((s, a) => s + (a.type === "bonus" ? parseFloat(a.amount) : -parseFloat(a.amount)), 0);
                            return <span className={total >= 0 ? "text-emerald-600" : "text-red-600"}>{total >= 0 ? "+" : ""}EGP {total.toLocaleString()}</span>;
                          })()}
                        </td>
                        <td colSpan={2} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Add/Edit Adjustment Dialog */}
          <Dialog open={adjDialog} onOpenChange={(o) => { if (!o) { setAdjDialog(false); setAdjEditId(null); setAdjForm({ crdts: "", type: "bonus", label: "", amount: "" }); } }}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <PlusCircle className="h-4 w-4" /> {adjEditId ? "Edit Adjustment" : "Add Manual Adjustment"}
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-3 py-2 text-sm">
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-muted-foreground">CRDTS</label>
                  <select
                    value={adjForm.crdts}
                    onChange={e => setAdjForm(f => ({ ...f, crdts: e.target.value }))}
                    className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                    disabled={!!adjEditId}
                  >
                    <option value="">Select agent…</option>
                    {agentOptions.map(o => (
                      <option key={o.crdts} value={o.crdts}>{o.label}</option>
                    ))}
                    {!!adjEditId && adjForm.crdts && !agentOptions.some(o => o.crdts === adjForm.crdts) && (
                      <option value={adjForm.crdts}>{adjForm.crdts}</option>
                    )}
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-muted-foreground">Type</label>
                  <select
                    value={adjForm.type}
                    onChange={e => setAdjForm(f => ({ ...f, type: e.target.value as "bonus" | "deduction" }))}
                    className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                  >
                    <option value="bonus">Bonus</option>
                    <option value="deduction">Deduction</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-muted-foreground">Label / Reason</label>
                  <input
                    type="text"
                    value={adjForm.label}
                    onChange={e => setAdjForm(f => ({ ...f, label: e.target.value }))}
                    placeholder="e.g. Overtime bonus, Equipment deduction"
                    className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-muted-foreground">Amount (EGP)</label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={adjForm.amount}
                    onChange={e => setAdjForm(f => ({ ...f, amount: e.target.value }))}
                    placeholder="0.00"
                    className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                  />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => { setAdjDialog(false); setAdjEditId(null); setAdjForm({ crdts: "", type: "bonus", label: "", amount: "" }); }}>Cancel</Button>
                <Button
                  onClick={() => {
                    const amt = parseFloat(adjForm.amount);
                    if (!adjForm.crdts.trim()) return toast.error("CRDTS is required");
                    if (!adjForm.label.trim()) return toast.error("Label is required");
                    if (isNaN(amt) || amt <= 0) return toast.error("Amount must be a positive number");
                    if (adjEditId) {
                      updateAdjMutation.mutate({ id: adjEditId, type: adjForm.type, label: adjForm.label, amount: amt });
                    } else {
                      addAdjMutation.mutate({ crdts: adjForm.crdts.trim(), month: adjMonth, type: adjForm.type, label: adjForm.label, amount: amt });
                    }
                  }}
                  disabled={addAdjMutation.isPending || updateAdjMutation.isPending}
                >
                  {(addAdjMutation.isPending || updateAdjMutation.isPending) ? "Saving…" : adjEditId ? "Save Changes" : "Add Adjustment"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}

      {/* ── Trainee Salaries Tab ── */}
      {activeTab === "trainers" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <label className="text-sm font-medium">Pay Cycle:</label>
              <input
                type="month"
                value={trainerMonth}
                onChange={e => setTrainerMonth(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
              />
            </div>
            <Button size="sm" className="gap-1.5" onClick={() => { setTrainerEditId(null); setTrainerForm({ crdts: "", trainerName: "", salaryEgp: "", notes: "" }); setTrainerDialog(true); }}>
              <PlusCircle className="h-3.5 w-3.5" /> Add Trainee Salary
            </Button>
          </div>

          {trainerRows.length === 0 ? (
            <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">No trainee salaries for this pay cycle. Click "Add Trainee Salary" to add one.</CardContent></Card>
          ) : (
            <Card>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/40">
                        <th className="px-4 py-3 text-left font-semibold text-muted-foreground">Trainee Name</th>
                        <th className="px-4 py-3 text-right font-semibold text-muted-foreground">Salary (EGP)</th>
                        <th className="px-4 py-3 text-left font-semibold text-muted-foreground">Notes</th>
                        <th className="px-4 py-3 text-left font-semibold text-muted-foreground">Last Updated</th>
                        <th className="px-4 py-3 text-center font-semibold text-muted-foreground">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {trainerRows.map((t, idx) => (
                        <tr key={t.id} className={`border-b last:border-0 ${idx % 2 === 0 ? "" : "bg-muted/20"}`}>
                          <td className="px-4 py-3 font-medium">{t.trainerName}</td>
                          <td className="px-4 py-3 text-right font-semibold text-emerald-600">EGP {parseFloat(t.salaryEgp).toLocaleString()}</td>
                          <td className="px-4 py-3 text-xs text-muted-foreground">{t.notes ?? "—"}</td>
                          <td className="px-4 py-3 text-xs text-muted-foreground">{new Date(t.updatedAt).toLocaleDateString("en-EG")}</td>
                          <td className="px-4 py-3 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <Button variant="ghost" size="sm" className="h-7 text-blue-600 hover:text-blue-700"
                                onClick={() => {
                                  setTrainerEditId(t.id);
                                  setTrainerForm({ crdts: t.crdts ?? "", trainerName: t.trainerName, salaryEgp: t.salaryEgp, notes: t.notes ?? "" });
                                  setTrainerDialog(true);
                                }}>
                                <Pencil className="h-3 w-3" />
                              </Button>
                              <Button variant="ghost" size="sm" className="h-7 text-red-500 hover:text-red-600"
                                onClick={() => { if (confirm(`Delete ${t.trainerName}'s salary record?`)) deleteTrainerMutation.mutate({ id: t.id }); }}
                                disabled={deleteTrainerMutation.isPending}>
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t bg-muted/30 font-semibold">
                        <td className="px-4 py-3 text-sm text-muted-foreground">{trainerRows.length} trainer{trainerRows.length !== 1 ? "s" : ""}</td>
                        <td className="px-4 py-3 text-right text-sm text-emerald-600">
                          EGP {trainerRows.reduce((s, t) => s + parseFloat(t.salaryEgp), 0).toLocaleString()}
                        </td>
                        <td colSpan={3} />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Add/Edit Trainee Salary Dialog */}
          <Dialog open={trainerDialog} onOpenChange={(o) => { if (!o) { setTrainerDialog(false); setTrainerEditId(null); setTrainerForm({ crdts: "", trainerName: "", salaryEgp: "", notes: "" }); } }}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <PlusCircle className="h-4 w-4" /> {trainerEditId ? "Edit Trainee Salary" : "Add Trainee Salary"}
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-3 py-2 text-sm">
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-muted-foreground">Trainee Name</label>
                  <input
                    type="text"
                    value={trainerForm.trainerName}
                    onChange={e => setTrainerForm(f => ({ ...f, trainerName: e.target.value }))}
                    placeholder="e.g. Ahmed Hassan"
                    className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-muted-foreground">Salary (EGP)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={trainerForm.salaryEgp}
                    onChange={e => setTrainerForm(f => ({ ...f, salaryEgp: e.target.value }))}
                    placeholder="0.00"
                    className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-muted-foreground">Notes (optional)</label>
                  <input
                    type="text"
                    value={trainerForm.notes}
                    onChange={e => setTrainerForm(f => ({ ...f, notes: e.target.value }))}
                    placeholder="e.g. Includes transport allowance"
                    className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                  />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => { setTrainerDialog(false); setTrainerEditId(null); setTrainerForm({ crdts: "", trainerName: "", salaryEgp: "", notes: "" }); }}>Cancel</Button>
                <Button
                  onClick={() => {
                    const amt = parseFloat(trainerForm.salaryEgp);
                    if (!trainerForm.trainerName.trim()) return toast.error("Trainee name is required");
                    if (isNaN(amt) || amt < 0) return toast.error("Salary must be a valid number");
                    upsertTrainerMutation.mutate({
                      id: trainerEditId ?? undefined,
                      trainerName: trainerForm.trainerName.trim(),
                      month: trainerMonth,
                      salaryEgp: amt,
                      notes: trainerForm.notes.trim() || undefined,
                    });
                  }}
                  disabled={upsertTrainerMutation.isPending}
                >
                  {upsertTrainerMutation.isPending ? "Saving…" : trainerEditId ? "Save Changes" : "Add Salary"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}

      {/* ── Upload History Tab ── */}
      {activeTab === "upload" && (
        <div className="space-y-4">
          {/* Admin instructions */}
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 flex gap-3">
            <Info className="h-5 w-5 text-blue-500 mt-0.5 flex-shrink-0" />
            <div className="text-sm text-blue-800">
              <p className="font-semibold mb-2">Admin Payroll Guide</p>
              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <p className="font-semibold mb-1 text-blue-700">Monthly Process (25th)</p>
                  <ol className="space-y-1 list-decimal pl-4">
                    <li>Download fresh Adherence, Quality and OT logs from SharePoint</li>
                    <li>Export Vicidial: full cycle range (26th → 25th)</li>
                    <li>Put all files + v10 script in same folder</li>
                    <li>Run <code className="bg-blue-100 px-1 rounded">python tanis_vicidial_processor_v10.py</code></li>
                    <li>Review Flags tab and Error Log</li>
                    <li>Upload Payroll tab here on 26th</li>
                    <li>Agents see Net Pay — commission not yet included</li>
                  </ol>
                </div>
                <div>
                  <p className="font-semibold mb-1 text-blue-700">Commission (after 31st)</p>
                  <ol className="space-y-1 list-decimal pl-4">
                    <li>Export Vicidial: full calendar month (1st → 31st)</li>
                    <li>Run <code className="bg-blue-100 px-1 rounded">python tanis_commission.py</code></li>
                    <li>Fill yellow Commission column for top performers</li>
                    <li>Fill training bonus for ALL agents (same column)</li>
                    <li>Go to <strong>Commission tab</strong> and upload</li>
                    <li>Agents see Final Total = Net Pay + Commission</li>
                  </ol>
                  <p className="font-semibold mt-2 mb-1 text-blue-700">Payment (1st)</p>
                  <ol className="space-y-1 list-decimal pl-4">
                    <li>Check payment preferences in each agent row (expand ↓)</li>
                    <li>Transfer salary to each agent</li>
                    <li>Click "Mark Paid" per agent</li>
                    <li>Agents see ✓ Paid status on their payslip</li>
                  </ol>
                </div>
              </div>
              <div className="mt-3 pt-3 border-t border-blue-200">
                <p className="text-xs font-semibold text-blue-700 mb-1">Key Rules</p>
                <ul className="text-xs space-y-0.5 list-disc pl-4">
                  <li>Commission is based on performance 2 months prior — upload separately in Commission tab</li>
                  <li>Cycle: 26th → 25th | Paid: 1st | Commission period: full calendar month</li>
                  <li>Agents have until 1st to raise concerns about their payslip</li>
                  <li>Use the edit (pencil) button to manually override any record</li>
                  <li>Re-uploading the same file is safe — upsert updates existing records</li>
                </ul>
              </div>
            </div>
          </div>

          {/* Records history for selected month */}
          {records.length > 0 && (
            <Card>
              <CardContent className="p-4">
                <p className="text-sm font-medium mb-3">Upload Details — {formatMonthLabel(statusMonth)}</p>
                <div className="grid grid-cols-3 gap-4 text-xs">
                  <div>
                    <p className="text-muted-foreground">Records</p>
                    <p className="font-semibold text-lg">{records.length} agents</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Uploaded By</p>
                    <p className="font-semibold">{(records[0] as StatusRecord & { uploadedBy?: string | null }).uploadedBy ?? "—"}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Uploaded At</p>
                    <p className="font-semibold">
                      {(records[0] as StatusRecord & { uploadedAt?: number | null }).uploadedAt
                        ? new Date((records[0] as StatusRecord & { uploadedAt?: number | null }).uploadedAt!).toLocaleString("en-EG")
                        : "—"}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={downloadTemplate}>
              <Download className="h-3.5 w-3.5" /> Download Template
            </Button>
            <Button size="sm" className="gap-1.5" onClick={() => setUploadDialog(true)}>
              <Upload className="h-3.5 w-3.5" /> Upload Payroll Sheet
            </Button>
          </div>
        </div>
      )}

      {/* ── Manual Payroll Entry Tab ── */}
      {activeTab === "manual_entry" && canManageManualPayroll && <ManualPayrollEntry />}
      {/* Batch 32: management payroll — HR and the owner only (the server enforces it too). */}
      {activeTab === "manual_entry" && (user?.role === "hr" || user?.role === "owner") && <div className="mt-4"><ManagementPayrollEntry /></div>}

      {/* ── Edit Record Dialog ── */}
      <Dialog open={editingRow !== null} onOpenChange={(o) => { if (!o) { setEditingRow(null); setEditValues({}); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pencil className="h-4 w-4" /> Edit Payroll Record
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2 text-sm">
            <p className="text-xs text-muted-foreground">CRDTS: <strong>{editValues.crdts}</strong> — {editValues.alias}</p>
            <div className="grid grid-cols-2 gap-3">
              {([
                ["baseSalary", "Base Salary (EGP)"],
                ["workingHours", "Working Hours"],
                ["ot1x5Hours", "OT 1.5x Hours"],
                ["ot1x5Pay", "OT 1.5x Pay (EGP)"],
                ["ot2xHours", "OT 2x Hours"],
                ["ot2xPay", "OT 2x Pay (EGP)"],
                ["ot3xHours", "OT 3x Hours"],
                ["ot3xPay", "OT 3x Pay (EGP)"],
                ["coachingBonus", "Coaching Bonus (EGP)"],
                ["commissionEgp", "Commission (EGP)"],
                ["totalDeductions", "Total Deductions (EGP)"],
                ["netPay", "Net Pay (EGP)"],
              ] as [keyof StatusRecord, string][]).map(([field, label]) => {
                // Fields that affect net pay (excluding netPay itself and commissionEgp which is separate)
                const NET_PAY_COMPONENTS: (keyof StatusRecord)[] = ["baseSalary", "ot1x5Pay", "ot2xPay", "ot3xPay", "coachingBonus", "totalDeductions"];
                const isAutoCalcField = NET_PAY_COMPONENTS.includes(field);
                return (
                  <div key={field} className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      {label}
                      {field === "netPay" && <span className="ml-1 text-[10px] text-blue-500">(auto-calculated)</span>}
                    </label>
                    <Input
                      type="number"
                      value={editValues[field] as string ?? ""}
                      readOnly={field === "netPay"}
                      onChange={e => {
                        setEditValues(prev => {
                          const updated = { ...prev, [field]: e.target.value };
                          // Auto-recalculate netPay whenever a salary component changes
                          if (isAutoCalcField) {
                            const nf = (v: unknown) => parseFloat(String(v ?? "0")) || 0;
                            const computed =
                              nf(updated.baseSalary) +
                              nf(updated.ot1x5Pay) +
                              nf(updated.ot2xPay) +
                              nf(updated.ot3xPay) +
                              nf(updated.coachingBonus) -
                              nf(updated.totalDeductions);
                            updated.netPay = String(+computed.toFixed(2));
                          }
                          return updated;
                        });
                      }}
                      className={`h-8 text-sm ${field === "netPay" ? "bg-muted/40 font-semibold text-emerald-700 cursor-not-allowed" : ""}`}
                    />
                  </div>
                );
              })}
            </div>
            {/* Final total preview — SAME formula as the table's Total column (net + commission + adjustments) */}
            {(() => {
              const nf = (v: unknown) => parseFloat(String(v ?? "0")) || 0;
              const netPay = nf(editValues.netPay);
              const commission = nf(editValues.commissionEgp);
              const editRec = editingRow != null ? records.find(r => r.id === editingRow) : undefined;
              const adjustmentsNet = editRec ? sumAdjustments(editRec.adjustments ?? []) : 0;
              const finalTotal = netPay + commission + adjustmentsNet;
              return commission > 0 || adjustmentsNet !== 0 ? (
                <div className="rounded-lg px-4 py-3 flex items-center justify-between bg-blue-50 border border-blue-200">
                  <span className="text-xs font-medium text-muted-foreground">Final Total (net + commission{adjustmentsNet !== 0 ? " + adjustments" : ""})</span>
                  <span className="text-sm font-bold text-blue-700">EGP {finalTotal.toLocaleString("en-EG", { maximumFractionDigits: 2 })}</span>
                </div>
              ) : null;
            })()}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setEditingRow(null); setEditValues({}); }}>Cancel</Button>
            <Button
              onClick={() => {
                if (editingRow === null) return;
                updateRecordMutation.mutate({ id: editingRow, lastKnownPaidAt: editingPaidAt ?? undefined, lastKnownRecordUpdatedAt: editingRecordUpdatedAt ?? null, data: editValues as { baseSalary?: string; workingHours?: string; ot1x5Hours?: string; ot1x5Pay?: string; ot2xHours?: string; ot2xPay?: string; ot3xHours?: string; ot3xPay?: string; coachingBonus?: string; commissionEgp?: string; totalDeductions?: string; netPay?: string; } });
              }}
              disabled={updateRecordMutation.isPending}
            >
              {updateRecordMutation.isPending ? "Saving…" : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Upload Dialog ── */}
      <Dialog open={uploadDialog} onOpenChange={(o) => {
        setUploadDialog(o);
        if (!o) { setParsedRows([]); setParseError(null); setUploadWarnings([]); if (fileInputRef.current) fileInputRef.current.value = ""; }
      }}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Upload className="h-5 w-5" /> Upload Payroll Sheet</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="flex items-center gap-4 flex-wrap">
              <div className="flex flex-col gap-1">
                <label className="text-sm font-medium">Payroll Month</label>
                <input
                  type="month"
                  value={uploadMonth}
                  onChange={e => {
                    setUploadMonth(e.target.value);
                    setUploadCommissionCycle(e.target.value); // auto-sync commission cycle
                  }}
                  className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-sm font-medium">Links to Commission Cycle</label>
                <input
                  type="month"
                  value={uploadCommissionCycle}
                  onChange={e => setUploadCommissionCycle(e.target.value)}
                  className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                />
                <p className="text-[10px] text-muted-foreground">Which commission cycle does this payroll cover?</p>
              </div>
              <div className="flex flex-col gap-1 flex-1">
                <label className="text-sm font-medium">Upload Note (optional)</label>
                <input
                  type="text"
                  value={uploadNote}
                  onChange={e => setUploadNote(e.target.value)}
                  placeholder="e.g. July payroll — OT corrected"
                  className="h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"
                />
              </div>
              <div className="flex flex-col gap-1 flex-1">
                <label className="text-sm font-medium">Excel File (Python v10 output)</label>
                <div className="flex items-center gap-2">
                  <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleFileChange} />
                  <Button variant="outline" size="sm" className="gap-1.5" onClick={() => fileInputRef.current?.click()}>
                    <FileSpreadsheet className="h-3.5 w-3.5" /> Choose File
                  </Button>
                  <span className="text-xs text-muted-foreground">Matched by CRDTS — commission is NOT included here</span>
                </div>
              </div>
            </div>

            {parseError && (
              <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 rounded-md px-3 py-2">
                <AlertTriangle className="h-4 w-4" /><span>{parseError}</span>
              </div>
            )}

            {/* Upload warnings */}
            {uploadWarnings.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm font-medium text-amber-600 bg-amber-50 rounded-md px-3 py-2">
                  <AlertTriangle className="h-4 w-4" />
                  Upload succeeded with {uploadWarnings.length} warning{uploadWarnings.length > 1 ? "s" : ""}:
                </div>
                <ul className="text-xs text-muted-foreground space-y-1 pl-4 max-h-32 overflow-y-auto">
                  {uploadWarnings.map((w, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-amber-500">•</span>
                      <span><strong>{w.alias || w.crdts}</strong>: {w.message}</span>
                    </li>
                  ))}
                </ul>
                <Button size="sm" className="mt-2" onClick={() => { setUploadDialog(false); setUploadWarnings([]); setParsedRows([]); }}>
                  Close
                </Button>
              </div>
            )}

            {parsedRows.length > 0 && uploadWarnings.length === 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-sm text-emerald-600 bg-emerald-50 rounded-md px-3 py-2">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>
                    {parsedRows.length} rows parsed — uploading for <strong>{formatMonthLabel(uploadMonth)}</strong>
                    {uploadCommissionCycle !== uploadMonth && (
                      <span className="ml-1 text-emerald-700"> · linked to commission cycle {uploadCommissionCycle}</span>
                    )}
                    {uploadNote && <span className="ml-1 text-muted-foreground"> · "{uploadNote}"</span>}
                  </span>
                </div>
                <div className="overflow-x-auto max-h-64 border rounded-md">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-muted/80">
                      <tr className="border-b">
                        <th className="text-left px-3 py-2 font-medium">CRDTS</th>
                        <th className="text-left px-3 py-2 font-medium">Alias</th>
                        <th className="text-right px-3 py-2 font-medium">Base</th>
                        <th className="text-right px-3 py-2 font-medium">Hrs</th>
                        <th className="text-right px-3 py-2 font-medium">OT 1.5x h</th>
                        <th className="text-right px-3 py-2 font-medium">OT 2x h</th>
                        <th className="text-right px-3 py-2 font-medium">OT 3x h</th>
                        <th className="text-right px-3 py-2 font-medium">Coaching</th>
                        <th className="text-right px-3 py-2 font-medium">Ded.</th>
                        <th className="text-right px-3 py-2 font-medium text-emerald-600">Net Pay</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {parsedRows.map((r, i) => (
                        <tr key={i} className="hover:bg-muted/20">
                          <td className="px-3 py-1.5 font-mono">{r.crdts}</td>
                          <td className="px-3 py-1.5">{r.alias || "—"}</td>
                          <td className="px-3 py-1.5 text-right">{fmtEGP(r.baseSalary)}</td>
                          <td className="px-3 py-1.5 text-right">{fmt(r.workingHours)}</td>
                          <td className="px-3 py-1.5 text-right">{fmt(r.ot1x5Hours)}</td>
                          <td className="px-3 py-1.5 text-right">{fmt(r.ot2xHours)}</td>
                          <td className="px-3 py-1.5 text-right">{fmt(r.ot3xHours)}</td>
                          <td className="px-3 py-1.5 text-right">{fmtEGP(r.coachingBonus)}</td>
                          <td className="px-3 py-1.5 text-right text-red-500">{fmtEGP(r.totalDeductions)}</td>
                          <td className="px-3 py-1.5 text-right font-semibold text-emerald-600">{fmtEGP(r.netPay)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="outline" onClick={() => { setParsedRows([]); if (fileInputRef.current) fileInputRef.current.value = ""; }}>
                    Clear
                  </Button>
                  <Button
                    onClick={() => uploadMutation.mutate({ month: uploadMonth, columns: parsedColumns, rows: parsedRows as Array<ParsedRow & { baseSalary: number; workingHours: number; totalDeductions: number; netPay: number }> })}
                    disabled={uploadMutation.isPending}
                    className="gap-1.5"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {uploadMutation.isPending ? "Uploading…" : `Upload ${parsedRows.length} Records`}
                  </Button>
                </div>
              </div>
            )}

            {parsedRows.length === 0 && !parseError && uploadWarnings.length === 0 && (
              <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground space-y-1">
                <p>Choose the Python v10 generated payroll file.</p>
                <p className="text-xs">Required: CRDTS column | Commission is NOT included — upload separately in Commission tab</p>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Delete Payroll Section ── */}
      <DeletePayrollSection />
    </div>
  );
}


// ─── Payment Preferences Inline ────────────────────────────────────────────────
function PaymentPreferencesInline({ agentCode }: { agentCode: string | null }) {
  const { data: methods = [] } = trpc.paymentMethods.listAll.useQuery(undefined, {
    enabled: !!agentCode,
  });
  const agentMethods = (methods as Array<{ traineeCode?: string; type: string; walletProvider?: string | null; walletPhone?: string | null; walletName?: string | null; bankName?: string | null; bankAccountOrPhone?: string | null; bankFullName?: string | null; isPreferred: boolean }>)
    .filter(m => m.traineeCode === agentCode);

  return (
    <div>
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Payment Preferences</p>
      {agentMethods.length === 0 ? (
        <p className="text-xs text-muted-foreground/50">No payment method on file</p>
      ) : (
        <div className="space-y-2">
          {agentMethods.map((m, i) => (
            <div key={i} className={`text-xs rounded-md p-2 border ${m.isPreferred ? "border-emerald-300 bg-emerald-50" : "border-muted bg-muted/20"}`}>
              {m.isPreferred && <p className="text-emerald-600 font-medium text-[10px] mb-0.5">✓ Preferred</p>}
              <p className="font-medium capitalize">{m.type === "wallet" ? `${m.walletProvider?.replace("_", " ")} Wallet` : "Bank Transfer"}</p>
              {m.type === "wallet" && <>
                <p className="text-muted-foreground">{m.walletPhone}</p>
                <p className="text-muted-foreground">{m.walletName}</p>
              </>}
              {m.type === "bank" && <>
                <p className="text-muted-foreground">{m.bankName}</p>
                <p className="text-muted-foreground">{m.bankAccountOrPhone}</p>
                <p className="text-muted-foreground">{m.bankFullName}</p>
              </>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Delete Payroll Section ────────────────────────────────────────────────────
function DeletePayrollSection() {
  const [deleteMonth, setDeleteMonth] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const utils = trpc.useUtils();

  const deleteForMonthMutation = trpc.payrollV2.deleteForMonth.useMutation({
    onSuccess: (data) => {
      toast.success(`Deleted ${(data as { deleted: number }).deleted} payroll rows for ${deleteMonth}`);
      setDeleteMonth("");
      setConfirmOpen(false);
      utils.payrollV2.getStatusPage.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 space-y-4">
      <div className="flex items-center gap-2">
        <Trash2 className="w-4 h-4 text-destructive" />
        <h3 className="text-sm font-semibold text-destructive">Delete Payroll Sheet</h3>
      </div>
      <p className="text-xs text-muted-foreground">Delete all payroll records for a specific month. Use this to revert a bad import. This cannot be undone.</p>
      <div className="flex gap-2 max-w-sm">
        <Input type="month" value={deleteMonth} onChange={e => setDeleteMonth(e.target.value)} className="h-8 text-xs" />
        <Button size="sm" variant="destructive" className="h-8 text-xs" onClick={() => { if (!deleteMonth) { toast.error("Select a month"); return; } setConfirmOpen(true); }} disabled={!deleteMonth}>
          Delete Month
        </Button>
      </div>
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Confirm Delete Payroll</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            This will permanently delete all payroll records for <strong>{deleteMonth}</strong>. This cannot be undone.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => deleteForMonthMutation.mutate({ month: deleteMonth })} disabled={deleteForMonthMutation.isPending}>
              {deleteForMonthMutation.isPending ? "Deleting..." : "Yes, Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
