/**
 * Batch 57 — Arabic for the admin Hub, step 1: a language switch, the menu, and the screens added in this batch.
 * Text is looked up by its English wording: `t("Sign out")`. Anything not translated yet stays in English, so a
 * page can be translated a piece at a time without breaking. The page direction stays left-to-right until whole
 * pages are translated (a half-translated page mirrored right-to-left is harder to read, not easier).
 */
import { useSyncExternalStore } from "react";

export type Lang = "en" | "ar";
const KEY = "tanis-hub-lang";
const listeners = new Set<() => void>();
function stored(): Lang {
  try { return localStorage.getItem(KEY) === "ar" ? "ar" : "en"; } catch { return "en"; }
}
let current: Lang = typeof window === "undefined" ? "en" : stored();
export function setLang(lang: Lang) {
  current = lang;
  try { localStorage.setItem(KEY, lang); } catch { /* private window: the choice lasts for this visit */ }
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  listeners.forEach(fn => fn());
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export const AR: Record<string, string> = {
  // menu
  "Dashboard": "الرئيسية", "Training": "التدريب", "Operations": "التشغيل", "Agents": "الموظفون",
  "Adherence Log": "سجل الالتزام", "Quality Log": "سجل الجودة", "Coaching": "التوجيه", "Client Logouts": "خروج العملاء",
  "Client Feedback": "ملاحظات العميل", "Former Agents": "موظفون سابقون", "Overtime": "الوقت الإضافي", "HR": "الموارد البشرية",
  "Recruitment": "التوظيف", "Agent Profiles": "ملفات الموظفين", "Management Profiles": "ملفات الإدارة", "Appraisals": "التقييمات",
  "Leave Management": "إدارة الإجازات", "Warnings": "الإنذارات", "Salary": "الرواتب", "Audit": "سجل المراجعة",
  "Commission": "العمولات", "Payment Preferences": "طرق الدفع", "Documents": "المستندات", "Contracts": "العقود",
  "Tanis Academy": "أكاديمية تانيس", "Salary Advances": "السلف", "Clients": "العملاء", "Time Tracking": "تتبع الوقت",
  "Management AUX": "استراحات الإدارة", "Business Development": "تطوير الأعمال", "Cycle Tracker": "متابعة الدورة",
  "Performance Reports": "تقارير الأداء", "Requests": "الطلبات", "My Profile": "ملفي", "Settings": "الإعدادات",
  "Sign out": "تسجيل الخروج", "العربية": "العربية", "English": "English",
  // headcount
  "Company headcount": "عدد موظفي الشركة", "Working now": "يعملون الآن", "On hold": "موقوفون مؤقتاً",
  "Operations agents": "موظفو التشغيل", "Team leads": "قادة الفرق", "Management": "الإدارة",
  "By client and team": "حسب العميل والفريق", "Client": "العميل", "Team": "الفريق", "Employees": "الموظفون",
  "Growth by month": "النمو شهرياً", "Month": "الشهر", "Start": "أول الشهر", "Joined": "انضم", "Left": "غادر", "End": "آخر الشهر", "Change": "التغيّر",
  "Check these records": "راجع هذه السجلات",
  "frozen or inactive — not counted as working": "مجمّد أو غير نشط — لا يُحسب ضمن العاملين",
  "Counts everyone on the books: agents, team leads and management. Demo accounts are never counted.": "يشمل كل المسجلين: موظفو التشغيل وقادة الفرق والإدارة. الحسابات التجريبية لا تُحسب.",
  "The split by client and team uses where each person is today.": "التقسيم حسب العميل والفريق يعتمد على مكان كل موظف اليوم.",
  // old staff leave balances
  "Old staff balances": "أرصدة الإدارة القديمة",
  "Leave that staff took before their requests were moved onto their employee record. Check each line, then move the used days across.": "إجازات أخذها موظفو الإدارة قبل نقل طلباتهم إلى ملف الموظف. راجع كل سطر ثم انقل الأيام المستخدمة.",
  "Nothing to move.": "لا يوجد ما يُنقل.", "Move to employee record": "انقل إلى ملف الموظف",
  "Casual used": "عارضة مستخدمة", "Annual used": "اعتيادية مستخدمة", "Old balance": "الرصيد القديم", "Employee record": "ملف الموظف",
  "requests filed under the old code": "طلبات مسجلة على الكود القديم",
  "No employee record is linked to this login — nothing to move it to.": "لا يوجد ملف موظف مرتبط بهذا الحساب — لا يمكن النقل.",
  "This login is linked to more than one employee record. Fix the link first.": "هذا الحساب مرتبط بأكثر من ملف موظف. أصلح الربط أولاً.",
  "The employee has no balance for this year yet. Seed it first on the Balances tab.": "لا يوجد رصيد للموظف لهذه السنة. أنشئه أولاً من تبويب الأرصدة.",
};

/** Translate one English phrase. Unknown phrases come back unchanged. */
export const translate = (lang: Lang, english: string) => (lang === "ar" ? AR[english] ?? english : english);

export function useLang() {
  const lang = useSyncExternalStore(subscribe, () => current, () => "en" as Lang);
  return { lang, setLang, t: (english: string) => translate(lang, english) };
}
