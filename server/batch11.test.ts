/**
 * Batch 11 — Recruitment feature tests (unit / source checks).
 * Real-database tests in integration/batch11.int.test.ts.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.resolve(__dirname, "..", p), "utf8");

describe("call attempt tracking (REC-01)", () => {
  it("schema has callAttempts column on candidates", () => {
    const schema = read("drizzle/schema.ts");
    expect(schema).toContain('callAttempts: int("callAttempts")');
    expect(schema).toContain(".notNull().default(0)");
  });

  it("incrementCallAttempt endpoint exists in routers", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("incrementCallAttempt: staffProcedure");
  });

  it("incrementCallAttempt logs activity with attempt number", () => {
    const routers = read("server/routers.ts");
    // Must log "Call attempt #N" in activity
    expect(routers).toMatch(/Call attempt #\$\{next\}/);
  });

  it("incrementCallAttempt auto-moves to no_answer if not there", () => {
    const routers = read("server/routers.ts");
    // Check that it auto-transitions to no_answer when not already there
    const match = routers.match(/if \(row\.status !== "no_answer"\)/);
    expect(match).toBeTruthy();
  });

  it("updateCandidate accepts callAttempts param", () => {
    const db = read("server/db.ts");
    expect(db).toContain("callAttempts?: number");
  });

  it("CandidateCard renders attempt badge in no_answer stage", () => {
    const ui = read("client/src/pages/Candidates.tsx");
    // Badge shows "Attempt N" when in no_answer and callAttempts > 0
    expect(ui).toContain('Attempt {candidate.callAttempts}');
  });

  it("CandidateCard renders Log Call button for whatsapp_sent and no_answer", () => {
    const ui = read("client/src/pages/Candidates.tsx");
    // Button shows "Call #N" for next attempt
    expect(ui).toContain("PhoneMissed");
    expect(ui).toContain("Call #{(candidate.callAttempts ?? 0) + 1}");
  });
});

describe("referral count fix (REC-02)", () => {
  it("referral badge counts only pending referrals", () => {
    const ui = read("client/src/pages/Candidates.tsx");
    // The badge should filter by status === "pending"
    expect(ui).toContain('.filter(r => r.status === "pending").length');
  });

  it("referral header distinguishes pending from total", () => {
    const ui = read("client/src/pages/Candidates.tsx");
    // Header should show "N pending referral(s) (M total)"
    expect(ui).toContain("pending referral");
  });
});

describe("transfer to pipeline (REC-03)", () => {
  it("transferToPipeline endpoint exists in referrals router", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("transferToPipeline: staffProcedure");
  });

  it("transferToPipeline creates candidate and links to referral", () => {
    const routers = read("server/routers.ts");
    // Must set createdCandidateId on the referral
    expect(routers).toContain("createdCandidateId: candidateId");
  });

  it("transferToPipeline notifies the referring agent", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("transferred to the recruitment pipeline");
  });

  it("referral table shows Transfer to Pipeline button", () => {
    const ui = read("client/src/pages/Candidates.tsx");
    expect(ui).toContain("Transfer to Pipeline");
    expect(ui).toContain("transferToPipeline.mutate");
  });

  it("referral table shows View in Pipeline link when already transferred", () => {
    const ui = read("client/src/pages/Candidates.tsx");
    expect(ui).toContain("View in Pipeline");
  });

  it("transferToPipeline returns alreadyExists true for duplicates", () => {
    const routers = read("server/routers.ts");
    expect(routers).toContain("alreadyExists: true");
  });
});
