# Batch 48 — exit reasons for working agents, and the agent-profile audit fixes

Base: `main` at `2037c5d` ("Batch 47: decision reasons, client feedback, Appraisals page, Tanis settings, leave
carry-over"). If `main` is anywhere else, STOP and report. No migration. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 5 files, adds 2:
   - replaced: `server/routers.ts`, `shared/decisionReasons.ts`, `client/src/pages/AgentProfilePage.tsx`,
     `client/src/pages/AgentProfileHR.tsx`, `client/src/pages/Operations.tsx`
   - added: `server/batch48.test.ts`, `BATCH48_APPLY.md`
2. Delete `BATCH47_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
**Owner decision 27 Nov 2026 — exits need a reason AND notes.** Terminating someone, marking them resigned on the
spot, or scheduling a resignation now needs a reason from a fixed list plus written notes, on the agent profile and
in Operations. `separation.terminate`, `separation.resignOnSpot` and `separation.scheduleResignation` refuse without
both. Saved as "<Reason> — <notes>". (A resignation the agent requested themselves is unchanged.)

**Agent-profile audit, 27 Nov 2026 (report: project doc `claude/agent-profile-audit-2026-11-27.md`).**
- AP-01 Payment methods: every staff add / edit / delete / set-preferred is logged with the previous values. The
  delete guard that compared the wrong column is removed. "Set preferred" only works on that person's own method.
- AP-02 Deleted comments and deleted warnings keep their full text in the audit log; adding a comment is logged.
- AP-03 The profile's Actions menu offers only what the login can do (Promote: owner / system admin; Transfer: HR).
- AP-04 Promotion: refused for someone who has left or does not exist; logged.
- AP-05 Nobody terminates or resigns their own record.
- AP-06 A warning is for a real employee and never for yourself.
- AP-07 Transfer: refused for a leaver; written to the assignment history.
- AP-08 A leaver is treated as a leaver (no employment actions, no password reset); Blacklisted and Frozen badges.
- AP-09 Profile lookup no longer treats `%` as a wildcard.
- AP-10 A failed load says so instead of "Agent not found".
- AP-11 Address and emergency contact are shown on both profile pages.
- AP-12 "No TL assigned" and an emptied shift box really clear the value.
- AP-13 The Warnings tab no longer crashes on "investigation" / "deduction" warnings.
- Also: confirmations before reset password, delete payment method, delete comment, cancel scheduled separation;
  the dead "Upload Document" link now opens the Documents page; document status and proper names are shown; the tab
  row scrolls on a phone; the false "candidate blacklisted" wording on resignation is gone.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–47.
- No termination and no HR-recorded resignation without a reason and notes — enforced on the server.
- Every staff change to where someone is paid is in the audit log with the previous values.
- Nobody ends their own employment, or warns themselves, through the Hub.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 47 count **plus 24**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database
Nothing to run.

## Finish
Commit as "Batch 48: exit reasons for working agents, agent-profile audit fixes". Push to branch `batch-48`, never
force-push, report the commit SHA and test totals, then merge into `main`.
