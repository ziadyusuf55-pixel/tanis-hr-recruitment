/**
 * Payroll import contract (Batch 6 item 6) — shared by the browser parser and the server.
 * Required columns, header matching, and duplicate-row detection live in ONE place.
 */

/** Required columns, each with the header spellings accepted (compared after normHeader). */
export const PAYROLL_REQUIRED_COLUMNS: ReadonlyArray<{ field: string; label: string; headers: string[] }> = [
  { field: "crdts", label: "CRDTS", headers: ["CRDTS"] },
  { field: "baseSalary", label: "Base Salary (EGP)", headers: ["Base Salary (EGP)", "Base Salary"] },
  { field: "workingHours", label: "Working Hours", headers: ["Working Hours"] },
  { field: "totalDeductions", label: "Total Deductions (EGP)", headers: ["Total Deductions (EGP)", "Total Deductions"] },
  { field: "netPay", label: "NET PAY (EGP)", headers: ["NET PAY (EGP)", "Net Pay (EGP)", "NET PAY", "Net Pay"] },
];

export const normHeader = (k: string) => String(k).toLowerCase().replace(/[\s()%_-]/g, "");

/** Required columns missing from a sheet's header row (labels, in contract order). */
export function missingPayrollColumns(headers: string[]): string[] {
  const have = new Set(headers.map(normHeader));
  return PAYROLL_REQUIRED_COLUMNS.filter(c => !c.headers.some(h => have.has(normHeader(h)))).map(c => c.label);
}

/** Every dialer id a CRDTS cell names ("114063, 114070" → both). */
export function crdtsIds(crdts: string): string[] {
  return String(crdts ?? "").split(",").map(x => x.trim()).filter(Boolean);
}

/**
 * Duplicate employees in one upload. Two rows are the same employee when they share a dialer id
 * (even inside a comma list) or the same agent code. "Last row wins" is NOT allowed — every
 * duplicate is reported so the sheet can be fixed.
 * One exception: a dialer id handed over mid-cycle legitimately appears twice — once for the leaver,
 * once for the new holder — and is allowed when BOTH rows carry different real agent codes.
 */
export function findDuplicatePayrollRows(rows: Array<{ crdts: string; agentCode?: string | null }>): string[] {
  const problems: string[] = [];
  const realCode = (r: { crdts: string; agentCode?: string | null }) => {
    const c = String(r.agentCode ?? "").trim();
    return c && !crdtsIds(r.crdts).includes(c) ? c : "";
  };
  const byId = new Map<string, number[]>();
  const byCode = new Map<string, number>();
  rows.forEach((r, i) => {
    for (const id of crdtsIds(r.crdts)) {
      const seen = byId.get(id) ?? [];
      for (const prev of seen) {
        const a = realCode(rows[prev]!), b = realCode(r);
        if (!(a && b && a !== b)) problems.push(`Rows ${prev + 1} and ${i + 1} are the same employee (CRDTS ${id})`);
      }
      seen.push(i);
      byId.set(id, seen);
    }
    const code = realCode(r);
    if (code) {
      const prev = byCode.get(code);
      if (prev !== undefined && prev !== i) problems.push(`Rows ${prev + 1} and ${i + 1} have the same agent code ${code}`);
      else byCode.set(code, i);
    }
  });
  return Array.from(new Set(problems));
}
