/**
 * Batch 57 — Company headcount: how many employees the company has today, split by kind, client and team,
 * and the month-by-month growth. Shown on the Dashboard to HR, management, finance and the owner.
 */
import { trpc } from "@/lib/trpc";
import { useLang } from "@/lib/i18n";
import { AlertTriangle, TrendingUp, Users } from "lucide-react";

export function monthLabel(month: string, lang: "en" | "ar"): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
}

export function HeadcountCard() {
  const { t, lang } = useLang();
  const { data, isLoading, isError } = trpc.dashboard.headcount.useQuery({ months: 12 }, { retry: false, staleTime: 60000 });
  if (isError) return null; // a role that may not see it simply has no card
  if (isLoading || !data) return <section className="h-40 rounded-xl border border-border bg-card animate-pulse" aria-busy="true" />;
  const peak = Math.max(1, ...data.months.map(m => m.end));
  return (
    <section className="space-y-3" data-testid="headcount-card">
      <h2 className="text-sm font-semibold text-foreground flex items-center gap-2"><Users className="h-4 w-4" /> {t("Company headcount")}</h2>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-card border border-border rounded-xl p-5">
          <p className="text-xs font-medium text-muted-foreground">{t("Working now")}</p>
          <p className="text-3xl font-bold mt-1 tabular-nums">{data.working}</p>
          {data.onHold > 0 && <p className="text-xs text-amber-700 mt-1">+ {data.onHold} {t("On hold")} — {t("frozen or inactive — not counted as working")}</p>}
          {data.plannedStarters.length > 0 && (
            <p className="text-xs text-blue-700 mt-1" title={data.plannedStarters.map(p => `${p.name ?? p.code} — ${p.startKey}`).join("\n")}>
              + {data.plannedStarters.length} {t("starting soon — not counted yet")}
            </p>
          )}
        </div>
        {([["Operations agents", data.byType.agents], ["Team leads", data.byType.teamLeads], ["Management", data.byType.management]] as const).map(([label, n]) => (
          <div key={label} className="bg-card border border-border rounded-xl p-5">
            <p className="text-xs font-medium text-muted-foreground">{t(label)}</p>
            <p className="text-3xl font-bold mt-1 tabular-nums">{n}</p>
          </div>
        ))}
      </div>

      {data.warnings.length > 0 && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-900 space-y-1.5">
          <p className="font-semibold flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> {t("Check these records")}</p>
          {data.warnings.map((w, i) => <p key={i}>{w}</p>)}
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        <div className="bg-card border border-border rounded-xl p-4 overflow-x-auto">
          <p className="text-xs font-semibold mb-2 flex items-center gap-1.5"><TrendingUp className="h-3.5 w-3.5" /> {t("Growth by month")}</p>
          <table className="w-full text-xs tabular-nums">
            <thead><tr className="text-muted-foreground border-b">
              <th className="text-left py-1.5 font-medium">{t("Month")}</th><th className="text-right font-medium">{t("Start")}</th><th className="text-right font-medium">{t("Joined")}</th>
              <th className="text-right font-medium">{t("Left")}</th><th className="text-right font-medium">{t("End")}</th><th className="text-right font-medium">{t("Change")}</th><th className="w-24" />
            </tr></thead>
            <tbody>
              {data.months.map(m => (
                <tr key={m.month} className="border-b last:border-0">
                  <td className="py-1.5">{monthLabel(m.month, lang)}</td>
                  <td className="text-right">{m.start}</td>
                  <td className="text-right text-emerald-700">{m.joined ? `+${m.joined}` : "0"}</td>
                  <td className="text-right text-red-700">{m.left ? `−${m.left}` : "0"}</td>
                  <td className="text-right font-semibold">{m.end}</td>
                  <td className={`text-right ${m.net > 0 ? "text-emerald-700" : m.net < 0 ? "text-red-700" : "text-muted-foreground"}`}>{m.net > 0 ? `+${m.net}` : m.net < 0 ? `−${Math.abs(m.net)}` : "0"}</td>
                  <td className="pl-2"><div className="h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full bg-foreground/60" style={{ width: `${Math.round((m.end / peak) * 100)}%` }} /></div></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[11px] text-muted-foreground mt-2">{t("Counts everyone on the books: agents, team leads and management. Demo accounts are never counted.")}</p>
        </div>
        <div className="bg-card border border-border rounded-xl p-4 overflow-x-auto">
          <p className="text-xs font-semibold mb-2">{t("By client and team")}</p>
          <table className="w-full text-xs tabular-nums">
            <thead><tr className="text-muted-foreground border-b"><th className="text-left py-1.5 font-medium">{t("Client")}</th><th className="text-left font-medium">{t("Team")}</th><th className="text-right font-medium">{t("Employees")}</th></tr></thead>
            <tbody>
              {data.groups.map(g => (
                <tr key={`${g.client}|${g.team}`} className="border-b last:border-0"><td className="py-1.5">{g.client === "Management" ? t("Management") : g.client}</td><td>{g.team}</td><td className="text-right font-semibold">{g.count}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="text-[11px] text-muted-foreground mt-2">{t("The split by client and team uses where each person is today.")}</p>
        </div>
      </div>
    </section>
  );
}
