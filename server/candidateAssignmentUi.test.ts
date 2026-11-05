import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CandidateAssignmentBadge } from "../client/src/components/CandidateAssignmentBadge";

const source = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");

describe("Candidate pipeline assignment UI", () => {
  const pipeline = source("client/src/pages/Candidates.tsx");
  const detail = source("client/src/pages/CandidateDetail.tsx");
  const fields = source("client/src/components/CandidateAssignmentFields.tsx");
  const badge = source("client/src/components/CandidateAssignmentBadge.tsx");

  it("renders Quantum and its selected position instead of only the QNT abbreviation", () => {
    const html = renderToStaticMarkup(React.createElement(CandidateAssignmentBadge, {
      candidate: { clientName: "Quantum", clientShortCode: "QNT", targetPositionName: "Scheduler" },
    }));
    expect(html).toContain("Quantum");
    expect(html).toContain("Scheduler");
    expect(html).not.toContain(">QNT<");
  });
  it("does not render a badge for an untagged candidate", () => {
    expect(renderToStaticMarkup(React.createElement(CandidateAssignmentBadge, { candidate: {} }))).toBe("");
  });
  it("escapes client names and uses a safe fallback for invalid colors", () => {
    const html = renderToStaticMarkup(React.createElement(CandidateAssignmentBadge, {
      candidate: { clientName: "<script>alert(1)</script>", clientColor: "invalid" },
    }));
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("#6366f1");
  });
  it("offers bulk assignment of the exact selected candidate IDs", () => {
    expect(pipeline).toContain("openClientAssignment(Array.from(selected))");
    expect(pipeline).toContain("trpc.candidates.bulkAssignClient.useMutation");
    expect(pipeline).toContain("ids: assignmentIds");
  });
  it("offers a single-card client assignment shortcut and reuses badges on list and board", () => {
    expect(pipeline).toContain("onAssignClient={canAssignClient ? id => openClientAssignment([id]) : undefined}");
    expect(pipeline).toContain("<CandidateAssignmentBadge candidate={candidate} />");
    expect(pipeline).toContain("<CandidateAssignmentBadge candidate={c} />");
  });
  it("shows the full client name, with short code only as a fallback", () => {
    expect(badge).toContain("candidate.clientName || candidate.clientShortCode");
    expect(badge).toContain("candidate.targetPositionName || candidate.targetCampaignName");
    expect(badge).not.toContain("dangerouslySetInnerHTML");
  });
  it("keeps both subordinate target fields optional and clears them when changing clients", () => {
    expect(fields).toContain('targetCampaignId: "", targetPositionId: ""');
    expect(fields).toContain("Client only — not specified");
    expect(fields).toContain("String(c.clientId) === value.targetClientId");
    expect(fields).toContain('positionMode ? "Role / position" : "Campaign"');
  });
  it("uses the same picker in add and edit forms and persists the optional targets", () => {
    expect(pipeline).toContain("<CandidateAssignmentFields value={form}");
    expect(detail).toContain("<CandidateAssignmentFields value={editForm}");
    expect(detail).toContain("targetCampaignId: editForm.targetCampaignId");
    expect(detail).toContain("targetPositionId: editForm.targetPositionId");
  });
  it("only clears selection after a successful assignment and refreshes both candidate caches", () => {
    expect(pipeline).toContain("utils.candidates.list.invalidate(), utils.candidates.get.invalidate()");
    expect(pipeline).toContain("onError: e => toast.error(getErrorMessage(e))");
    expect(pipeline).toContain('setClientFilter(v); clearSelection();');
  });
});
