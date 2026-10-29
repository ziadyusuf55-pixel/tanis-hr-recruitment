/**
 * Batch 18 — client-side safety and reliability regression checks.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (relativePath: string) =>
  fs.readFileSync(path.resolve(__dirname, "..", relativePath), "utf8");

describe("Batch 18 client fixes", () => {
  it("escapes payslip adjustment labels and requires an explicit print action", () => {
    const source = read("client/src/pages/AgentPortal.tsx");
    expect(source).toContain("escHtml(String(a.label))");
    expect(source).toContain("Print / Save PDF");
    expect(source).not.toContain("<script>window.onload=()=>window.print()</script>");
  });

  it("uses EGP formatting in the commission view", () => {
    const source = read("client/src/pages/AgentPortal.tsx");
    expect(source).toMatch(
      /return `EGP \$\{Number\(v\)\.toLocaleString\("en-EG", \{ minimumFractionDigits: 0, maximumFractionDigits: 2 \}\)\}`;/,
    );
  });

  it("surfaces Slack errors through a toast rather than a blocking alert", () => {
    const source = read("client/src/pages/PerformanceDashboard.tsx");
    expect(source).toContain("toast.error(`Slack error: ${e.message}`)");
    expect(source).not.toContain("alert(`Slack error:");
  });

  it("keeps campaign selection as an effect rather than a render-time timeout", () => {
    const source = read("client/src/pages/AgentProfilePage.tsx");
    expect(source).toContain('import { useEffect, useState } from "react";');
    expect(source).toContain("Auto-select the first campaign when switching to a Quantum-style client");
    expect(source).not.toContain("setTimeout(() => setTransferCampaignId");
  });

  it("clears cached runtime user data as part of logout mutation success", () => {
    const source = read("client/src/_core/hooks/useAuth.ts");
    const mutation = source.slice(source.indexOf("const logoutMutation"), source.indexOf("const logout ="));
    expect(mutation).toContain('localStorage.removeItem("manus-runtime-user-info")');
  });

  it("wraps each protected page in its own error boundary", () => {
    const source = read("client/src/App.tsx");
    const protectedRoute = source.slice(source.indexOf("function ProtectedRoute"), source.indexOf("function GoToAgentPortal"));
    expect(protectedRoute).toMatch(/<PageErrorBoundary>\s*<Suspense[\s\S]*?<\/Suspense>\s*<\/PageErrorBoundary>/);
  });
});
