/** Batch 30: commission mismatch alarms only; no DB, matching, or payment mutations. */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { shouldShowCommissionAlarm } from "../shared/commissionAlarm";
import { finalPay } from "../shared/pay";

describe("Batch 30 commission alarm", () => {
  it.each([
    { label: "absent record with positive entered commission", exists: false, reference: 0, entered: 100, alarm: false },
    { label: "absent record with zero entered commission", exists: false, reference: 0, entered: 0, alarm: false },
    { label: "missing existence flag is not evidence of a record", exists: undefined, reference: 0, entered: 100, alarm: false },
    { label: "zero on file with positive entered commission", exists: true, reference: 0, entered: 100, alarm: true },
    { label: "zero on file and zero entered are equal", exists: true, reference: 0, entered: 0, alarm: false },
    { label: "positive on file with zero entered commission", exists: true, reference: 100, entered: 0, alarm: true },
    { label: "equal positive sums", exists: true, reference: 150, entered: 150, alarm: false },
    { label: "different positive sums", exists: true, reference: 150, entered: 75, alarm: true },
    { label: "difference below tolerance", exists: true, reference: 0, entered: 0.0049, alarm: false },
    { label: "difference at tolerance", exists: true, reference: 0, entered: 0.005, alarm: false },
    { label: "difference above tolerance", exists: true, reference: 0, entered: 0.0051, alarm: true },
  ])("$label", ({ exists, reference, entered, alarm }) => {
    expect(shouldShowCommissionAlarm(exists, reference, entered)).toBe(alarm);
  });

  it("does not attach or change commission; totals use entered commission only", () => {
    const rows = [
      Object.freeze({ netPay: "1000", commissionEgp: "100", commissionOnFile: true, commissionOnFileEgp: 0 }),
      Object.freeze({ netPay: "1000", commissionEgp: "0", commissionOnFile: true, commissionOnFileEgp: 200 }),
      Object.freeze({ netPay: "1000", commissionEgp: "75", commissionOnFile: false, commissionOnFileEgp: 0 }),
    ];
    const before = JSON.stringify(rows);
    expect(rows.map(r => shouldShowCommissionAlarm(r.commissionOnFile, r.commissionOnFileEgp, Number(r.commissionEgp))))
      .toEqual([true, true, false]);
    expect(rows.map(r => finalPay(r))).toEqual([1100, 1000, 1075]);
    expect(rows.reduce((sum, r) => sum + finalPay(r), 0)).toBe(3175);
    expect(JSON.stringify(rows)).toBe(before);
  });

  it("wires the pure predicate to the alarm and retains the manual-entry tooltip and entered totals", () => {
    const payroll = fs.readFileSync(new URL("../client/src/pages/Payroll.tsx", import.meta.url), "utf8");
    expect(payroll).toContain("commissionOnFile?: boolean;");
    expect(payroll).toContain("shouldShowCommissionAlarm(r.commissionOnFile, Number(r.commissionOnFileEgp ?? 0), n(r.commissionEgp)) && (");
    expect(payroll).toContain("Nothing is added automatically — type the commission on the row (Edit).");
    expect(payroll).toContain("totalCommission: records.reduce((sum, r) => sum + n(r.commissionEgp), 0)");
    expect(payroll).toContain("const rowTotal = (r: StatusRecord) => finalPay(r, r.adjustments ?? []);");
  });
});
