/**
 * Batch 53 — owner report of 29 Nov 2026: saving the Edit Payroll Record box failed on every hand-entered row with
 * "expected string, received null" (data.workingHours). Such a row has no working hours or overtime; the screen
 * sent the row's nulls straight back and the server accepted text only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("editing a payroll row that has empty fields", () => {
  it("the screen sends only the editable fields, as text — an empty one as an empty box, never null", () => {
    const page = read("../client/src/pages/Payroll.tsx");
    expect(page).toContain('const PAYROLL_EDIT_FIELDS = ["baseSalary", "workingHours", "ot1x5Hours", "ot1x5Pay", "ot2xHours", "ot2xPay", "ot3xHours", "ot3xPay", "coachingBonus", "commissionEgp", "totalDeductions", "netPay"] as const;');
    expect(page).toContain('[k] == null ? "" : String(');
    expect(page).not.toContain("data: editValues as {");
  });

  it("the server accepts null for any of them and treats it as 'not sent'", () => {
    const src = read("./routers.ts");
    expect(src).toContain("const payrollEditText = z.string().nullish().transform(v => v ?? undefined);");
    const input = src.slice(src.indexOf('  updateRecord: roleProcedure("finance", "hr", "manager")'), src.indexOf(".mutation(", src.indexOf('  updateRecord: roleProcedure("finance", "hr", "manager")')));
    expect(input.match(/: payrollEditText,/g)).toHaveLength(12);
    expect(input).not.toContain("z.string().optional()");
    // The same rule, exercised: null and absent both become "not sent"; text passes through; a number is refused.
    const field = z.string().nullish().transform(v => v ?? undefined);
    expect(field.parse(null)).toBeUndefined();
    expect(field.parse(undefined)).toBeUndefined();
    expect(field.parse("7500.00")).toBe("7500.00");
    expect(field.parse("")).toBe("");
    expect(() => field.parse(7500)).toThrow();
  });

  it("amounts are still checked: plain, non-negative numbers only", () => {
    const src = read("./routers.ts");
    expect(src).toContain("if (num === null) throw new TRPCError({ code: \"BAD_REQUEST\", message: `${k} must be a plain number");
    expect(src).toContain("if (num < 0) throw new TRPCError({ code: \"BAD_REQUEST\", message: `${k} cannot be negative` });");
  });
});
