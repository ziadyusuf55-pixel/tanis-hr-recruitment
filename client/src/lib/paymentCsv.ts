/**
 * Batch 69 (CTO re-audit 14 Dec 2026, finding 01): the Payment Preferences export wrote EVERY person with a method,
 * whatever was on screen — "Not submitted" showed the people with nothing and exported other people's account
 * numbers. The file is now built from exactly the rows on screen, and a list of people with NO method carries no
 * financial columns at all.
 */
export type CsvMethod = { type: "wallet" | "bank"; walletProvider?: string | null; walletPhone?: string | null; walletName?: string | null; bankName?: string | null; bankAccountOrPhone?: string | null; bankFullName?: string | null; isPreferred: boolean; adminComment?: string | null };
export type CsvGroup = { traineeCode: string; agentFullName: string | null; agentAlias: string | null; methods: CsvMethod[] };

const provider = (m: CsvMethod) => m.type === "wallet" ? (m.walletProvider === "vodafone_cash" ? "Vodafone Cash" : m.walletProvider === "orange_cash" ? "Orange Cash" : "Wallet") : (m.bankName ?? "Bank Account");
const account = (m: CsvMethod) => (m.type === "wallet" ? m.walletPhone : m.bankAccountOrPhone) ?? "";
const holder = (m: CsvMethod) => (m.type === "wallet" ? m.walletName : m.bankFullName) ?? "";

/** Rows for the file: a header, then exactly the people and methods that are shown. */
export function paymentCsvRows(shown: CsvGroup[], filter: "all" | "submitted" | "not_submitted" | "preferred_only"): string[][] {
  if (filter === "not_submitted") {
    return [["Trainee Code", "Agent Name", "Alias", "Status"], ...shown.map(g => [g.traineeCode, g.agentFullName ?? "", g.agentAlias ?? "", "No payment method submitted"])];
  }
  const rows: string[][] = [["Trainee Code", "Agent Name", "Alias", "Type", "Provider/Bank", "Account/Phone", "Holder Name", "Preferred", "Admin Note"]];
  for (const g of shown) for (const m of g.methods) rows.push([g.traineeCode, g.agentFullName ?? "", g.agentAlias ?? "", m.type, provider(m), account(m), holder(m), m.isPreferred ? "Yes" : "No", m.adminComment ?? ""]);
  return rows;
}

/** A value starting with = + - @ is read as a formula by Excel; it is written as text. */
const cell = (v: string) => { const t = String(v); return `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
export const toCsv = (rows: string[][]) => rows.map(r => r.map(cell).join(",")).join("\n");

/** How many people and rows the file will hold — shown on the button before it is downloaded. */
export function paymentCsvCount(shown: CsvGroup[], filter: Parameters<typeof paymentCsvRows>[1]) {
  return { people: new Set(shown.filter(g => filter === "not_submitted" || g.methods.length > 0).map(g => g.traineeCode)).size, rows: paymentCsvRows(shown, filter).length - 1 };
}
