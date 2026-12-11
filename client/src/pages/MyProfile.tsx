import { useAuth } from "@/_core/hooks/useAuth";
import { useState, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { finalPay, num, type PayParts } from "@shared/pay";
import { UserCircle, Save } from "lucide-react";
import { useLang } from "@/lib/i18n";
import { MyPaymentPreference } from "@/components/MyPaymentPreference";
import { EMPLOYEE_TYPE_LABELS, ROLE_LABELS } from "@/lib/roleTabs";

const BRAND = "#FF6A13";

/**
 * My Profile — self-service. A logged-in employee (manager, TL, HR…) edits
 * their own personal details. They can't touch salary, status or role.
 * Their login is linked to their employee record via openId.
 *
 * Batch 60 (owner decision 3 Dec 2026): the whole page is available in Arabic, right to left — it is the only
 * page office support staff open, and they do not read English. Every label goes through `t(...)`.
 */
export default function MyProfile() {
  const utils = trpc.useUtils();
  const { t, dir, lang, serverText } = useLang();
  const { data: me, isLoading } = trpc.employees.myProfile.useQuery();
  const officeOnly = useAuth().user?.role === "office_admin";

  const [f, setF] = useState({
    phone: "", address: "", emergencyContactName: "", emergencyContactPhone: "",
    emergencyContactRelation: "", dateOfBirth: "", city: "",
  });

  useEffect(() => {
    if (!me) return;
    const m = me as unknown as Record<string, string | null>;
    setF({
      phone: m.phone ?? "", address: m.address ?? "",
      emergencyContactName: m.emergencyContactName ?? "",
      emergencyContactPhone: m.emergencyContactPhone ?? "",
      emergencyContactRelation: m.emergencyContactRelation ?? "",
      dateOfBirth: m.dateOfBirth ?? "", city: m.city ?? "",
    });
  }, [me]);

  const save = trpc.employees.updateMyProfile.useMutation({
    onSuccess: () => { utils.employees.myProfile.invalidate(); toast.success(t("Profile updated")); },
    // A save that fails stays on screen until it is closed (owner rule: anything unusual is a visible warning).
    onError: (e) => toast.error(serverText(e.message), { duration: Infinity, closeButton: true }),
  });

  if (isLoading) return <p dir={dir} className="p-6 text-sm text-muted-foreground">{t("Loading…")}</p>;

  if (!me) {
    return (
      <div dir={dir} lang={lang} className="p-6 max-w-lg">
        <Card><CardContent className="p-6 text-center space-y-2">
          <UserCircle className="w-9 h-9 mx-auto text-muted-foreground/50" />
          <p className="text-sm font-medium">{t("Your login isn't linked to a profile yet.")}</p>
          <p className="text-xs text-muted-foreground">
            {t("Ask the owner or HR to link your login to your employee record. Your profile will appear here once that is done.")}
          </p>
        </CardContent></Card>
      </div>
    );
  }

  const m = me as unknown as Record<string, string | null>;
  const isAdminSource = (me as unknown as Record<string, unknown>)._source === "admin";
  // Normalise fields for both workforce and admin sources
  const displayName = m.fullName || m.name || m.alias || "—";
  const displayEmail = m.email || "—";
  const rawRole = m.role || m.employeeType || m.jobTitle || "—";
  const displayRole = t(EMPLOYEE_TYPE_LABELS[rawRole] ?? ROLE_LABELS[rawRole] ?? rawRole);
  // Called as a plain function, not used as a component: a component defined inside this one is a NEW component
  // on every render, so each keystroke rebuilt the box and the cursor left it.
  const F = ({ label, k, type = "text" }: { label: string; k: keyof typeof f; type?: string }) => (
    <div key={k}>
      <p className="text-xs text-muted-foreground mb-1">{label}</p>
      <Input type={type} aria-label={label} dir={k === "phone" || k === "emergencyContactPhone" || type === "date" ? "ltr" : undefined} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </div>
  );

  return (
    <div dir={dir} lang={lang} className="p-4 sm:p-6 space-y-4 max-w-3xl" data-testid="my-profile">
      <div>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <UserCircle className="w-5 h-5" style={{ color: BRAND }} /> {t("My Profile")}
        </h1>
        <p className="text-xs text-muted-foreground">{t("Keep your personal details up to date.")}</p>
      </div>

      {/* Read-only identity */}
      <Card><CardContent className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="h-11 w-11 rounded-full flex items-center justify-center text-white font-bold" style={{ background: BRAND }}>
            {displayName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="font-semibold">{displayName}</p>
            <p className="text-xs text-muted-foreground" dir="ltr">{displayEmail}</p>
          </div>
          <div className="ms-auto flex gap-1.5">
            <Badge variant="outline">{displayRole}</Badge>
            {isAdminSource && <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">{t("Admin Account")}</Badge>}
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground mt-3">
          {t("Name, email, job title and role are managed by HR — contact an owner to change them.")}
        </p>
      </CardContent></Card>

      {/* Batch 65: a login with no employee record has nowhere to save — say so instead of offering boxes that do nothing */}
      {isAdminSource && (
        <p role="alert" data-testid="profile-not-linked" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {t("Your login is not linked to an employee record yet, so your personal details cannot be saved here. Ask HR or the owner to link it (Settings → Management).")}
        </p>
      )}

      {/* Editable */}
      {!isAdminSource && <Card><CardContent className="p-4 space-y-3">
        <p className="text-sm font-semibold">{t("Personal details")}</p>
        <div className="grid sm:grid-cols-2 gap-3">
          {F({ label: t("Phone"), k: "phone" })}
          {F({ label: t("City"), k: "city" })}
          {F({ label: t("Date of birth"), k: "dateOfBirth", type: "date" })}
          <div className="sm:col-span-2">
            <p className="text-xs text-muted-foreground mb-1">{t("Address")}</p>
            <Input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
          </div>
        </div>

        {/* Batch 60: the three emergency-contact boxes used to appear twice on this page (once above, once here). */}
        <p className="text-sm font-semibold pt-2">{t("Emergency contact")}</p>
        <div className="grid sm:grid-cols-3 gap-3">
          {F({ label: t("Name"), k: "emergencyContactName" })}
          {F({ label: t("Phone"), k: "emergencyContactPhone" })}
          {F({ label: t("Relationship"), k: "emergencyContactRelation" })}
        </div>

        <Button onClick={() => save.mutate(f)} disabled={save.isPending} style={{ background: BRAND }} className="text-white">
          <Save className="w-3.5 h-3.5 me-1.5" />
          {save.isPending ? t("Saving…") : t("Save changes")}
        </Button>
      </CardContent></Card>}

      {/* Batch 67 (owner request 11 Dec 2026): management set their own payment preference */}
      {!officeOnly && !isAdminSource && <MyPaymentPreference />}

      {/* Batch 63 (owner decision 7 Dec 2026): office support staff see their details and their appraisals only —
          no payslip, leave or history boxes. Everyone else keeps the whole page. */}
      {/* My payslip — the employee's own payroll row, read-only */}
      {!officeOnly && <MyPayslipSection />}

      {/* Appraisals written about me (Batch 43) */}
      <MyAppraisalsSection />

      {/* Leave requests section */}
      {!officeOnly && <MyLeaveSection />}

      {/* My own history: warnings, coaching, adherence, quality (Batch 45) */}
      {!officeOnly && <MyHistorySection />}
    </div>
  );
}

function MyPayslipSection() {
  const { t, locale } = useLang();
  const monthsQuery = trpc.payrollV2.getMyStaffMonths.useQuery();
  const { data: months = [], isLoading: loadingMonths } = monthsQuery;
  const [picked, setPicked] = useState<string | null>(null);
  const month = picked ?? (months as string[])[0] ?? null;
  const recordQuery = trpc.payrollV2.getMyStaffRecord.useQuery(
    { month: month ?? "" },
    { enabled: !!month },
  );
  const { data: record, isLoading: loadingRecord } = recordQuery;
  // Batch 37 (R19): "could not load" is shown as that, with a retry — never as "No payslips yet".
  const failed = monthsQuery.isError || recordQuery.isError;
  const retry = () => { if (monthsQuery.isError) void monthsQuery.refetch(); if (recordQuery.isError) void recordQuery.refetch(); };
  type Adj = { id?: number; type: string; label: string | null; amount: string | number | null };
  const r = record as (Record<string, string | number | null> & { adjustments?: Adj[] }) | null | undefined;
  const egp = (v: unknown) => `${t("EGP")} ${num(v).toLocaleString("en-EG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  const monthLabel = (m: string) => {
    const [y, mo] = m.split("-");
    return new Date(parseInt(y), parseInt(mo) - 1).toLocaleString(locale, { month: "long", year: "numeric" });
  };
  const adjustments = r?.adjustments ?? [];
  const total = r ? finalPay(r as PayParts, adjustments) : 0;
  const paid = r ? num(r.amountPaid) : 0;
  const status = t(r?.paymentStatus === "paid" ? "Paid" : paid > 0 ? "Part paid" : "Not paid yet");
  const line = (label: string, value: unknown, sign: "" | "+" | "-" = "") =>
    num(value) === 0 ? null : (
      <div className="flex items-center justify-between text-sm py-1.5 border-b last:border-b-0">
        <span className="text-muted-foreground">{label}</span>
        <span dir="ltr" className={sign === "-" ? "text-red-600" : ""}>{sign === "-" ? "− " : sign === "+" ? "+ " : ""}{egp(value)}</span>
      </div>
    );
  return (
    <Card><CardContent className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">{t("My Payslip")}</p>
          <p className="text-xs text-muted-foreground">{t("Only you can see this here. It is entered by HR.")}</p>
        </div>
        {(months as string[]).length > 0 && (
          <select aria-label={t("Payslip month")} className="text-xs border rounded-md px-2 py-1 bg-background" value={month ?? ""} onChange={(e) => setPicked(e.target.value)}>
            {(months as string[]).map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
        )}
      </div>
      {(loadingMonths || (!!month && loadingRecord)) && <p className="text-xs text-muted-foreground text-center py-2">{t("Loading…")}</p>}
      {failed && (
        <div role="alert" className="text-xs text-center py-2 space-y-2">
          <p className="text-red-600">{t("Your payslip could not be loaded. This is a loading problem, not a missing payslip.")}</p>
          <Button size="sm" variant="outline" onClick={retry}>{t("Try again")}</Button>
        </div>
      )}
      {!failed && !loadingMonths && (months as string[]).length === 0 && <p className="text-xs text-muted-foreground text-center py-2">{t("No payslips yet.")}</p>}
      {!failed && !loadingRecord && month && !r && (months as string[]).length > 0 && <p className="text-xs text-muted-foreground text-center py-2">{t("No payslip for this month.")}</p>}
      {!failed && r && (
        <div>
          {line(t("Base salary"), r.baseSalary)}
          {line(t("Overtime 1.5×"), r.ot1x5Pay, "+")}
          {line(t("Overtime 2×"), r.ot2xPay, "+")}
          {line(t("Overtime 3×"), r.ot3xPay, "+")}
          {line(t("Coaching bonus"), r.coachingBonus, "+")}
          {line(t("Deductions"), r.totalDeductions, "-")}
          {line(t("Commission"), r.commissionEgp, "+")}
          {adjustments.map((a, i) => (
            <div key={a.id ?? i} className="flex items-center justify-between text-sm py-1.5 border-b">
              <span className="text-muted-foreground">{a.label || t(a.type === "deduction" ? "Deduction" : "Bonus")}</span>
              <span dir="ltr" className={a.type === "deduction" ? "text-red-600" : ""}>{a.type === "deduction" ? "− " : "+ "}{egp(a.amount)}</span>
            </div>
          ))}
          <div className="flex items-center justify-between pt-3">
            <span className="text-sm font-semibold">{t("Total")}</span>
            <span dir="ltr" className="text-base font-semibold" style={{ color: BRAND }}>{egp(total)}</span>
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground pt-1">
            <span>{status}</span>
            {paid > 0 && r.paymentStatus !== "paid" && <span>{egp(paid)} {t("paid so far")}</span>}
          </div>
        </div>
      )}
    </CardContent></Card>
  );
}

function MyHistorySection() {
  const { t, locale } = useLang();
  const { data, isLoading, isError, refetch } = trpc.employees.myHistory.useQuery();
  const [tab, setTab] = useState<"warnings" | "coaching" | "adherence" | "quality">("warnings");
  const day = (v: number | string | null | undefined) => {
    if (v == null || v === "") return "—";
    const d = typeof v === "number" ? new Date(v) : new Date(String(v).length <= 10 ? `${v}T00:00:00` : String(v));
    return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
  };
  const WARNING_TITLE: Record<string, string> = { verbal: "Verbal warning", written: "Written warning", final: "Final warning", investigation: "Investigation", deduction: "Deduction" };
  if (isLoading) return null;
  if (isError) {
    return (
      <Card><CardContent className="p-4 text-center space-y-2">
        <p role="alert" className="text-xs text-red-600">{t("Your history could not be loaded.")}</p>
        <Button size="sm" variant="outline" onClick={() => refetch()}>{t("Try again")}</Button>
      </CardContent></Card>
    );
  }
  if (!data) return null; // no employee record linked to this login
  const tabs = [
    { id: "warnings" as const, label: t("Warnings"), rows: data.warnings.length },
    { id: "coaching" as const, label: t("Coaching"), rows: data.coaching.length },
    { id: "adherence" as const, label: t("Adherence"), rows: data.adherence.length },
    { id: "quality" as const, label: t("Quality"), rows: data.quality.length },
  ];
  const total = tabs.reduce((n, t) => n + t.rows, 0);
  const empty = <p className="text-xs text-muted-foreground text-center py-3">{t("Nothing recorded.")}</p>;
  return (
    <Card><CardContent className="p-4 space-y-3">
      <div>
        <p className="text-sm font-semibold">{t("My History")}</p>
        <p className="text-xs text-muted-foreground">{t(data.employee.promotedAt ? "Everything recorded on your employee record since you joined, including your time as an agent. Read-only." : "Everything recorded on your employee record since you joined. Read-only.")}</p>
      </div>
      {total === 0 ? <p className="text-xs text-muted-foreground text-center py-2">{t("Nothing recorded on your record.")}</p> : (
        <>
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {tabs.map(t => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                className={`text-xs px-2.5 py-1 rounded-full border ${tab === t.id ? "text-white border-transparent" : "hover:bg-muted"}`} style={tab === t.id ? { background: BRAND } : undefined}>
                {t.label} · {t.rows}
              </button>
            ))}
          </div>
          <div className="max-h-80 overflow-y-auto space-y-2">
            {tab === "warnings" && (data.warnings.length === 0 ? empty : data.warnings.map(w => (
              <div key={w.id} className="rounded-lg border p-2.5">
                <p className="text-xs font-semibold">{t(WARNING_TITLE[w.warningType] ?? "Warning")} <span className="font-normal text-muted-foreground">· {day(Number(w.issuedAt))}{w.issuedBy ? ` · ${t("from")} ${w.issuedBy}` : ""}</span></p>
                <p className="text-sm mt-0.5 whitespace-pre-wrap">{w.reason}</p>
              </div>
            )))}
            {tab === "coaching" && (data.coaching.length === 0 ? empty : data.coaching.map(c => (
              <div key={c.id} className="rounded-lg border p-2.5">
                <p className="text-xs font-semibold">{c.sessionType || t("Coaching session")} <span className="font-normal text-muted-foreground">· {day(c.sessionDate)} · {Number(c.coachingHours ?? 0)}{t("h")} · {c.status}</span></p>
                {c.notes && <p className="text-sm mt-0.5 whitespace-pre-wrap">{c.notes}</p>}
              </div>
            )))}
            {(tab === "adherence" || tab === "quality") && ((tab === "adherence" ? data.adherence : data.quality).length === 0 ? empty : (tab === "adherence" ? data.adherence : data.quality).map(v => (
              <div key={v.id} className="rounded-lg border p-2.5">
                <p className="text-xs font-semibold">{String(v.type).replace(/_/g, " ")} <span className="font-normal text-muted-foreground">· {day(v.date)}{v.hours != null && Number(v.hours) > 0 ? ` · ${Number(v.hours)}${t("h")}` : ""} · {v.status}</span></p>
                {v.description && <p className="text-sm mt-0.5 whitespace-pre-wrap">{v.description}</p>}
              </div>
            )))}
          </div>
        </>
      )}
    </CardContent></Card>
  );
}

function MyAppraisalsSection() {
  const { t, locale } = useLang();
  const { data: rows = [], isLoading, isError, refetch } = trpc.appraisals.mine.useQuery();
  const day = (ms: number) => new Date(Number(ms)).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
  return (
    <Card><CardContent className="p-4 space-y-3">
      <div>
        <p className="text-sm font-semibold">{t("My Appraisals")}</p>
        <p className="text-xs text-muted-foreground">{t("Written by your management. Only you, HR and management can see them.")}</p>
      </div>
      {isLoading && <p className="text-xs text-muted-foreground text-center py-2">{t("Loading…")}</p>}
      {isError && (
        <div role="alert" className="text-xs text-center py-2 space-y-2">
          <p className="text-red-600">{t("Your appraisals could not be loaded.")}</p>
          <Button size="sm" variant="outline" onClick={() => refetch()}>{t("Try again")}</Button>
        </div>
      )}
      {!isLoading && !isError && rows.length === 0 && <p className="text-xs text-muted-foreground text-center py-2">{t("No appraisals yet.")}</p>}
      {!isError && rows.map((a) => (
        <div key={a.id} className="rounded-lg border p-3">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-medium">{a.title}{a.period ? <span className="text-muted-foreground font-normal"> · {a.period}</span> : null}</p>
            {a.rating != null && <span className="text-xs font-semibold whitespace-nowrap" style={{ color: BRAND }} dir="ltr" aria-label={`${t("Rating")} ${a.rating} ${t("out of 5")}`}>{a.rating} / 5</span>}
          </div>
          <p className="text-sm mt-1 whitespace-pre-wrap">{a.body}</p>
          <p className="text-[11px] text-muted-foreground mt-2">{a.writtenByName ? `${t("From")} ${a.writtenByName} · ` : ""}{day(a.createdAt)}</p>
        </div>
      ))}
    </CardContent></Card>
  );
}

function MyLeaveSection() {
  const utils = trpc.useUtils();
  const { t, serverText } = useLang();
  const { data: leaveData } = trpc.hr.getMyLeaves.useQuery();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ startDate: "", endDate: "", reason: "" });

  const submitMutation = trpc.hr.requestMyLeave.useMutation({
    onSuccess: () => { utils.hr.getMyLeaves.invalidate(); setShowForm(false); setForm({ startDate: "", endDate: "", reason: "" }); toast.success(t("Leave request submitted")); },
    onError: (e: unknown) => toast.error(serverText((e as { message?: string }).message ?? "Error"), { duration: 10000 }),
  });

  const days = form.startDate && form.endDate
    ? Math.max(1, Math.round((new Date(form.endDate).getTime() - new Date(form.startDate).getTime()) / 86400000) + 1)
    : 0;

  // An end date before the start used to be counted as "1 day" on the screen and then refused by the server.
  const datesBackwards = !!form.startDate && !!form.endDate && form.endDate < form.startDate;
  const bal = leaveData?.balance;
  const reqs = leaveData?.requests ?? [];

  return (
    <Card><CardContent className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">{t("My Leave")}</p>
        <Button size="sm" variant="outline" onClick={() => setShowForm(!showForm)}>
          {showForm ? t("Cancel") : t("+ Request Leave")}
        </Button>
      </div>

      {(leaveData?.warnings ?? []).map((w, i) => (
        <p key={i} role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">{serverText(w)}</p>
      ))}

      {/* Balance */}
      {bal && (
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg bg-muted/40 p-3 text-center">
            <p className="text-xs text-muted-foreground">{t("Casual Leave")}</p>
            <p className="text-xl font-bold mt-0.5" dir="ltr">{bal.casualTotal - bal.casualUsed} <span className="text-xs font-normal text-muted-foreground">/ {bal.casualTotal}</span></p>
          </div>
          <div className="rounded-lg bg-muted/40 p-3 text-center">
            <p className="text-xs text-muted-foreground">{t("Annual Leave")}</p>
            <p className="text-xl font-bold mt-0.5" dir="ltr">{bal.annualTotal - bal.annualUsed} <span className="text-xs font-normal text-muted-foreground">/ {bal.annualTotal}</span></p>
          </div>
        </div>
      )}

      {/* Request form */}
      {showForm && (
        <div className="rounded-xl border p-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-muted-foreground block mb-1">{t("Start Date")}</label>
              <Input type="date" dir="ltr" aria-label={t("Start Date")} value={form.startDate} onChange={e => setForm(f => ({ ...f, startDate: e.target.value }))} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground block mb-1">{t("End Date")}</label>
              <Input type="date" dir="ltr" aria-label={t("End Date")} min={form.startDate || undefined} value={form.endDate} onChange={e => setForm(f => ({ ...f, endDate: e.target.value }))} />
            </div>
          </div>
          <div>
            <label className="text-xs text-muted-foreground block mb-1">{t("Reason (optional)")}</label>
            <Input aria-label={t("Reason (optional)")} value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} placeholder={t("Reason for leave...")} />
          </div>
          {datesBackwards && <p role="alert" className="text-xs text-red-600">{t("The end date is before the start date.")}</p>}
          {days > 0 && !datesBackwards && <p className="text-xs text-muted-foreground">{days} {t("day(s)")}</p>}
          <Button size="sm" disabled={!form.startDate || !form.endDate || datesBackwards || submitMutation.isPending}
            onClick={() => submitMutation.mutate({ startDate: form.startDate, endDate: form.endDate, days, reason: form.reason || undefined })}>
            {submitMutation.isPending ? t("Submitting…") : t("Submit Request")}
          </Button>
        </div>
      )}

      {/* Request history */}
      {reqs.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{t("Recent requests")}</p>
          {(reqs as Array<Record<string,unknown>>).slice(0, 5).map((r, i) => (
            <div key={i} className="flex items-center justify-between gap-2 text-sm rounded-lg border px-3 py-2">
              <div className="min-w-0">
                <p className="font-medium whitespace-nowrap text-[13px] sm:text-sm text-start" dir="ltr">{String(r.startDate ?? "")} → {String(r.endDate ?? "")}</p>
                <p className="text-xs text-muted-foreground">{String(r.days ?? 1)} {t("day(s)")}{r.reason ? ` · ${String(r.reason)}` : ""}</p>
              </div>
              <span className={`text-xs font-semibold px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap ${r.status === "approved" ? "bg-emerald-100 text-emerald-700" : r.status === "rejected" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>
                {t(String(r.status ?? "pending"))}
              </span>
            </div>
          ))}
        </div>
      )}
      {reqs.length === 0 && !showForm && <p className="text-xs text-muted-foreground text-center py-2">{t("No leave requests yet")}</p>}
    </CardContent></Card>
  );
}
