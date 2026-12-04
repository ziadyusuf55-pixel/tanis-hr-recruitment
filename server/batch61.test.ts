/**
 * Batch 61 (owner report 4 Dec 2026) — Quantum's portal is "restricted" (Profile, Payroll, Requests). The Feedback
 * tab was not in that short list, so the weekly client feedback and the employee's own warnings — both built for
 * Quantum agents — were invisible to them. Confirmed on production: Quantum = restricted, and an agent with a
 * saved note saw nothing.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const portal = readFileSync(new URL("../client/src/pages/AgentPortal.tsx", import.meta.url), "utf8");
const between = (a: string, b: string) => portal.slice(portal.indexOf(a), portal.indexOf(b, portal.indexOf(a)));

describe("a restricted portal still shows what is addressed to the employee", () => {
  const primary = between("const primaryNavItems", "// Secondary nav");
  const secondary = between("const secondaryNavItems", "const navItems = ");

  it("the Feedback tab is in the restricted tab list", () => {
    expect(primary).toContain('...(isRestricted ? [{ id: "comments" as Tab, label: "Feedback"');
    // and a full portal still has it exactly once, in the second group
    expect(secondary).toContain('{ id: "comments", label: "Feedback"');
    expect(secondary).toContain("isRestricted ? [] : [");
  });

  it("the restricted list is otherwise unchanged: no Performance, Commission, Alerts, Documents or AUX", () => {
    for (const id of ["performance", "commission"]) expect(primary).toContain(`...(positionBased || isRestricted ? [] : [{ id: "${id}" as Tab`);
    for (const id of ["notifications", "documents"]) expect(primary).toContain(`...(isRestricted ? [] : [{ id: "${id}" as Tab`);
    expect(primary).toContain("...(!isRestricted && auxAccess?.allowed ?");
  });

  it("on that tab: client feedback and warnings, not the staff comments list", () => {
    expect(portal).toContain('{activeTab === "comments" && <AgentCommentsTab theme={theme} restricted={isRestricted} />}');
    const tab = between("function AgentCommentsTab", "\n}\n");
    expect(tab).toContain("<MyClientFeedbackCard theme={theme} showEmpty={restricted} />");
    expect(tab).toContain("<MyWarningsCard theme={theme} />");
    expect(tab).toContain("{!restricted && <AgentCommentsList theme={theme} />}");
  });

  it("with nothing written yet, the restricted tab says so instead of being blank", () => {
    const card = between("function MyClientFeedbackCard", "function AgentCommentsTab");
    expect(card).toContain("if (!showEmpty) return null;");
    expect(card).toContain("No client feedback has been written for you yet.");
  });

  it("the server never depended on the portal mode for these: the agent's own feedback and warnings", () => {
    const routers = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
    const mine = routers.slice(routers.indexOf("/** The agent reads their OWN client feedback in the portal."), routers.indexOf("/** The agent reads their OWN client feedback in the portal.") + 900);
    expect(mine).toContain("mine: agentProcedure");
    expect(mine).not.toContain("portalMode");
  });
});
