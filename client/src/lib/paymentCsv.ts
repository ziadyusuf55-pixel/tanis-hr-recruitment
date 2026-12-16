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

/**
 * One CSV cell. A value that starts with = + - @ (or a tab / line break) is run as a formula by Excel, so names,
 * aliases and notes are written as text. A plain number — including a negative amount — stays a number.
 * Batch 74 (engineering audit S7): every CSV the Hub writes goes through this one function.
 */
export const csvCell = (v: unknown): string => {
  const t = v === null || v === undefined ? "" : String(v);
  const plainNumber = /^-?\d+(\.\d+)?$/.test(t);
  return `"${(!plainNumber && /^[=+\-@\t\r\n]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
};
export const toCsv = (rows: unknown[][]) => rows.map(r => r.map(csvCell).join(",")).join("\n");

export type DocGroup = { traineeCode: string; fullName: string; alias: string | null; docs: Array<{ docType: string; fileName?: string | null; status: string; uploadedAt?: number | Date | string | null; adminComment?: string | null }> };
/**
 * Batch 74 (engineering audit S6): the Documents export wrote EVERY document whatever was on screen — filtering to
 * "Not submitted" and exporting produced the people who HAD submitted, with file names and admin notes. The file is
 * now exactly the people on screen. People with no documents get a roster with no document columns; "Pending" keeps
 * only the pending documents.
 */
export function documentCsvRows(shown: DocGroup[], filter: string, typeLabel: (docType: string) => string): string[][] {
  if (filter === "not_submitted") return [["Agent Code", "Full Name", "Alias", "Status"], ...shown.filter(g => g.docs.length === 0).map(g => [g.traineeCode, g.fullName, g.alias ?? "", "No documents submitted"])];
  const rows: string[][] = [["Agent Code", "Full Name", "Alias", "Document Type", "File Name", "Status", "Upload Date", "Admin Note"]];
  for (const g of shown) {
    if (g.docs.length === 0 && filter === "all") { rows.push([g.traineeCode, g.fullName, g.alias ?? "", "", "", "No documents submitted", "", ""]); continue; }
    for (const d of g.docs) {
      if (filter === "pending" && d.status !== "pending") continue;
      rows.push([g.traineeCode, g.fullName, g.alias ?? "", typeLabel(d.docType), d.fileName ?? "", d.status, d.uploadedAt ? new Date(d.uploadedAt as number).toISOString().slice(0, 10) : "", d.adminComment ?? ""]);
    }
  }
  return rows;
}

/** How many people and rows the file will hold — shown on the button before it is downloaded. */
export function paymentCsvCount(shown: CsvGroup[], filter: Parameters<typeof paymentCsvRows>[1]) {
  return { people: new Set(shown.filter(g => filter === "not_submitted" || g.methods.length > 0).map(g => g.traineeCode)).size, rows: paymentCsvRows(shown, filter).length - 1 };
}
