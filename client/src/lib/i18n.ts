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
/** True once this browser has an explicit language choice (the switch was used). */
function hasChoice(): boolean {
  try { return localStorage.getItem(KEY) !== null; } catch { return false; }
}
/**
 * Batch 60: office support staff do not read English, so the Hub opens in Arabic for them — unless the person
 * has already picked a language on this device. The switch still works either way.
 */
export function applyDefaultLanguage(role: string | null | undefined) {
  if (role === "office_admin" && !hasChoice() && current !== "ar") {
    current = "ar";
    if (typeof document !== "undefined") document.documentElement.lang = "ar";
    listeners.forEach(fn => fn());
  }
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
  // Batch 65
  "Your login is not linked to an employee record yet, so your personal details cannot be saved here. Ask HR or the owner to link it (Settings → Management).": "حسابك غير مربوط بسجل موظف حتى الآن، لذلك لا يمكن حفظ بياناتك الشخصية هنا. اطلب من الموارد البشرية أو المالك ربط الحساب (الإعدادات ← الإدارة).",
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
  "starting soon — not counted yet": "سيبدأون قريباً — غير محسوبين بعد",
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
  // ── My Profile (Batch 60) ──
  "Keep your personal details up to date.": "حافظ على تحديث بياناتك الشخصية.",
  "Loading…": "جارٍ التحميل…",
  "Your login isn't linked to a profile yet.": "حسابك غير مرتبط بملف موظف حتى الآن.",
  "Ask the owner or HR to link your login to your employee record. Your profile will appear here once that is done.": "اطلب من المالك أو الموارد البشرية ربط حسابك بملفك الوظيفي. سيظهر ملفك هنا بعد ذلك.",
  "Admin Account": "حساب إداري",
  "Name, email, job title and role are managed by HR — contact an owner to change them.": "الاسم والبريد الإلكتروني والمسمى الوظيفي والدور تديرها الموارد البشرية — تواصل مع المالك لتغييرها.",
  "Personal details": "البيانات الشخصية",
  "Phone": "رقم الهاتف", "City": "المدينة", "Date of birth": "تاريخ الميلاد", "Address": "العنوان",
  "Emergency contact": "جهة اتصال للطوارئ", "Name": "الاسم", "Relationship": "صلة القرابة",
  "Saving…": "جارٍ الحفظ…", "Save changes": "حفظ التغييرات", "Profile updated": "تم تحديث الملف",
  "My Payslip": "كشف مرتبي", "Only you can see this here. It is entered by HR.": "أنت فقط من يرى هذا هنا. تُدخله الموارد البشرية.",
  "Payslip month": "شهر كشف المرتب",
  "Your payslip could not be loaded. This is a loading problem, not a missing payslip.": "تعذّر تحميل كشف المرتب. هذه مشكلة في التحميل وليست غياب كشف.",
  "Try again": "حاول مرة أخرى", "No payslips yet.": "لا توجد كشوف مرتبات حتى الآن.", "No payslip for this month.": "لا يوجد كشف مرتب لهذا الشهر.",
  "Base salary": "الراتب الأساسي", "Overtime 1.5×": "إضافي ×1.5", "Overtime 2×": "إضافي ×2", "Overtime 3×": "إضافي ×3",
  "Coaching bonus": "حافز التدريب", "Deductions": "الخصومات", "Deduction": "خصم", "Bonus": "مكافأة",
  "Total": "الإجمالي", "Paid": "تم الدفع", "Part paid": "دُفع جزء", "Not paid yet": "لم يُدفع بعد", "paid so far": "دُفع حتى الآن", "EGP": "ج.م",
  "My Appraisals": "تقييماتي", "Written by your management. Only you, HR and management can see them.": "يكتبها مديروك. لا يراها إلا أنت والموارد البشرية والإدارة.",
  "Your appraisals could not be loaded.": "تعذّر تحميل تقييماتك.", "No appraisals yet.": "لا توجد تقييمات حتى الآن.",
  "From": "من", "Rating": "التقييم", "out of 5": "من 5",
  "My Leave": "إجازاتي", "Cancel": "إلغاء", "+ Request Leave": "+ طلب إجازة",
  "Casual Leave": "إجازة عارضة", "Annual Leave": "إجازة اعتيادية", "days left of": "يوم متبقٍ من",
  "Start Date": "تاريخ البداية", "End Date": "تاريخ النهاية", "Reason (optional)": "السبب (اختياري)", "Reason for leave...": "سبب الإجازة...",
  "day(s)": "يوم", "Submitting…": "جارٍ الإرسال…", "Submit Request": "إرسال الطلب", "Leave request submitted": "تم إرسال طلب الإجازة",
  "Recent requests": "أحدث الطلبات", "No leave requests yet": "لا توجد طلبات إجازة حتى الآن",
  "pending": "قيد المراجعة", "approved": "تمت الموافقة", "rejected": "مرفوض", "cancelled": "ملغى",
  "The end date is before the start date.": "تاريخ النهاية قبل تاريخ البداية.",
  "My History": "سجلّي", "Your history could not be loaded.": "تعذّر تحميل سجلّك.",
  "Everything recorded on your employee record since you joined. Read-only.": "كل ما سُجّل في ملفك الوظيفي منذ انضمامك. للقراءة فقط.",
  "Everything recorded on your employee record since you joined, including your time as an agent. Read-only.": "كل ما سُجّل في ملفك الوظيفي منذ انضمامك، بما في ذلك فترة عملك كموظف تشغيل. للقراءة فقط.",
  "Nothing recorded on your record.": "لا يوجد شيء مسجّل في ملفك.", "Nothing recorded.": "لا يوجد شيء مسجّل.",
  "Coaching session": "جلسة توجيه", "Adherence": "الالتزام", "Quality": "الجودة",
  "Verbal warning": "إنذار شفهي", "Written warning": "إنذار كتابي", "Final warning": "إنذار نهائي", "Investigation": "تحقيق", "Warning": "إنذار",
  "from": "من", "h": "س",
  // roles and positions, as shown on the profile badge
  "Admin (office support)": "إداري (خدمات المكتب)", "Owner": "المالك", "System admin": "مدير النظام", "Manager": "مدير", "Ops Manager": "مدير التشغيل",
  "Team Lead": "قائد فريق", "Finance": "المالية", "Business Dev": "تطوير الأعمال", "IT": "تقنية المعلومات", "Agent": "موظف تشغيل",
  // page frame, for someone who opens only My Profile
  "Menu": "القائمة", "Notifications": "الإشعارات", "Toggle sidebar": "إظهار أو إخفاء القائمة",
};

/**
 * Messages the SERVER sends in English to someone on My Profile. Exact sentences and a few patterns; anything
 * not listed is shown as it came, after a short Arabic lead-in, so nothing is hidden.
 */
const SERVER_AR: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  // Batch 65: saving your own details
  [/^Your login is not linked to an employee record yet/, () => "حسابك غير مربوط بسجل موظف حتى الآن، لذلك لا يوجد مكان لحفظ هذه البيانات. اطلب من الموارد البشرية أو المالك ربط الحساب (الإعدادات ← الإدارة)."],
  [/^Your login is linked to more than one employee record/, () => "حسابك مربوط بأكثر من سجل موظف، لذلك لا يمكن حفظ بياناتك. اطلب من الموارد البشرية تصحيح الربط (الإعدادات ← الإدارة)."],
  [/^That date of birth is not a real date/, () => "تاريخ الميلاد غير صحيح."],
  [/^Your details were not saved/, () => "لم تُحفظ بياناتك — تغيّر سجلك قبل لحظة. حدّث الصفحة وحاول مرة أخرى."],
  [/^Leave requests are capped at 60 days$/, () => "أقصى مدة لطلب الإجازة 60 يوماً."],
  [/^Invalid leave dates$/, () => "تاريخ الإجازة غير صحيح."],
  [/^End date is before start date$/, () => "تاريخ النهاية قبل تاريخ البداية."],
  [/^A pending or approved leave request already covers one of those dates/, () => "يوجد طلب إجازة قيد المراجعة أو موافَق عليه يشمل أحد هذه الأيام."],
  [/^Your login is linked to (\d+) employee records \(([^)]*)\)/, (m) => `حسابك مرتبط بـ ${m[1]} ملفات موظفين (${m[2]})، لذلك لا يمكن تحديد رصيد إجازاتك. اطلب من الموارد البشرية إصلاح الربط ثم أعد الطلب.`],
  [/^Some of your earlier leave was recorded on an older staff balance/, () => "بعض إجازاتك السابقة مسجّلة على رصيد قديم وغير محسوبة في الأرقام أعلاه. اطلب من الموارد البشرية مراجعة رصيدك."],
  [/^Your profile is already submitted\. Please request an update from HR\.$/, () => "تم إرسال ملفك من قبل. اطلب التعديل من الموارد البشرية."],
  [/^Agent not found$/, () => "لم يتم العثور على ملف الموظف."],
];
export function translateServerMessage(lang: Lang, message: string | null | undefined): string {
  const text = String(message ?? "").trim();
  if (lang !== "ar" || !text) return text;
  for (const [pattern, say] of SERVER_AR) { const m = pattern.exec(text); if (m) return say(m); }
  return `تعذّر تنفيذ الطلب: ${text}`;
}

/** Translate one English phrase. Unknown phrases come back unchanged. */
export const translate = (lang: Lang, english: string) => (lang === "ar" ? AR[english] ?? english : english);

export function useLang() {
  const lang = useSyncExternalStore(subscribe, () => current, () => "en" as Lang);
  return {
    lang, setLang, t: (english: string) => translate(lang, english),
    /** Reading direction and date/number locale for a translated page. */
    dir: (lang === "ar" ? "rtl" : "ltr") as "rtl" | "ltr",
    locale: lang === "ar" ? "ar-EG" : "en-US",
    serverText: (message: string | null | undefined) => translateServerMessage(lang, message),
  };
}
