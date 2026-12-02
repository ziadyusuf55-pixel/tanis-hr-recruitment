/** Batch 58 — a dialog that asks to be wide is wide on a computer (it used to stay at the narrow default). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { twMerge } from "tailwind-merge";

// The rule is read from the component file and run here, so the test follows the real code without loading React.
const source = readFileSync(new URL("../client/src/components/ui/dialog.tsx", import.meta.url), "utf8");
const pattern = /className\?\.replace\((\/.+\/g), "(.+?)"\)/.exec(source)!;
const dialogWidthClasses = (c: string | undefined) => c?.replace(new RegExp(pattern[1]!.slice(1, -2), "g"), pattern[2]!);
const BASE = "w-full max-w-[calc(100%-2rem)] sm:max-w-lg";

describe("dialog width", () => {
  it("the old behaviour was the bug: a plain max-w never replaced the sm: default", () => {
    expect(twMerge(BASE, "max-w-3xl")).toContain("sm:max-w-lg");
  });

  it.each(["max-w-3xl", "max-w-4xl max-h-[90vh] overflow-y-auto", "p-0 max-w-2xl"])("%s now wins from the sm size up, and the phone margin stays", (asked) => {
    const merged = twMerge(BASE, dialogWidthClasses(asked));
    const size = /max-w-(\S+)/.exec(asked)![1];
    expect(merged).toContain(`sm:max-w-${size}`);
    expect(merged).not.toContain("sm:max-w-lg");
    expect(merged).toContain("max-w-[calc(100%-2rem)]");
  });

  it("leaves everything else alone", () => {
    expect(dialogWidthClasses(undefined)).toBeUndefined();
    expect(dialogWidthClasses("sm:max-w-md gap-2")).toBe("sm:max-w-md gap-2");
    expect(dialogWidthClasses("max-h-[80vh] overflow-y-auto")).toBe("max-h-[80vh] overflow-y-auto");
    expect(twMerge(BASE, dialogWidthClasses("max-w-sm"))).toContain("sm:max-w-sm");
  });

  it("the component uses the rule, and the two upload dialogs ask for a wide size", () => {
    expect(source).toContain("dialogWidthClasses(className)");
    expect(readFileSync(new URL("../client/src/pages/CommissionAdmin.tsx", import.meta.url), "utf8")).toContain('<DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">');
    expect(readFileSync(new URL("../client/src/pages/Payroll.tsx", import.meta.url), "utf8")).toContain('<DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">');
  });
});
