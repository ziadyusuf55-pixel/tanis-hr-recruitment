# Batch 47 — reasons for rejections, client feedback, Appraisals page, Tanis settings, leave carry-over

Base: `main` at `f28e885` ("Batch 46: every team is its own unit, Tanis included"). If `main` is anywhere else,
STOP and report. One migration file is added (`drizzle/0043_batch47.sql`) — do NOT run it; the owner runs the
statement by hand. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 16 files, adds 10:
   - replaced: `server/routers.ts`, `drizzle/schema.ts`, `shared/procedurePages.generated.ts`,
     `client/src/App.tsx`, `client/src/lib/roleTabs.ts`, `client/src/components/DashboardLayout.tsx`,
     `client/src/components/TeamsOverview.tsx`, `client/src/pages/AgentPortal.tsx`,
     `client/src/pages/CandidateDetail.tsx`, `client/src/pages/Candidates.tsx`,
     `client/src/pages/LeaveManagement.tsx`, `client/src/pages/Operations.tsx`, `client/src/pages/Training.tsx`,
     `server/ats.test.ts`, `server/batch32.test.ts`, `server/batch41ClientTeams.test.ts`
   - added: `shared/decisionReasons.ts`, `shared/leaveCarryOver.ts`, `server/defaultTeam.ts`,
     `client/src/components/DecisionReasonSelect.tsx`, `client/src/components/DefaultTeamDialog.tsx`,
     `client/src/pages/Appraisals.tsx`, `client/src/pages/ClientFeedback.tsx`, `drizzle/0043_batch47.sql`,
     `server/batch47.test.ts`, `BATCH47_APPLY.md`
2. Delete `BATCH46_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decisions 25 Nov 2026)
- **Rejecting or blacklisting needs a reason AND notes.** A reason from a fixed list plus written notes, on the
  Candidates list (single and bulk), the candidate page and Training. The server refuses
  `candidates.updateStatus` (rejected / blacklisted) and `candidates.blacklist` without both. The candidate page no
  longer blacklists on one click.
- **Client Feedback** (new page, Operations menu, `/client-feedback`): what the client said about each agent in the
  weekly meeting — one note per agent per week, opens on Quantum. Written by HR, managers, operations managers and
  team leads. Each agent reads their own in the agent portal.
- **Appraisals** (new page, HR menu, `/appraisals`): write an appraisal for anyone in management and see all of them
  in one place, with Release / Take back. HR and managers only.
- **The default team (Tanis) has its own settings** — minimum headcount, team lead, off days — per client. Agents
  hired with no team or moved back from another team receive them; "apply" gives them to everyone already there.
- **Leave carry-over, with HR approval only.** New "Carry-over" tab on Leave: HR sees each person's unused annual
  days and approves a number, never above the unused days or the leave policy's limit. Nothing carries by itself.
  The approved days are added to next year's annual leave (immediately if that year exists, otherwise when its
  balances are set up).

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–46.
- No rejection or blacklist without a reason and notes — enforced on the server, not only in the screens.
- An agent reads client feedback only for themselves, taken from the portal session.
- Leave never carries over without an HR / manager approval; nobody approves their own (except the owner).
- The three new tables may be missing when the code goes live: default-team settings then read as "not set" and
  seeding balances carries nothing — neither may crash.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 46 count **plus 26**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database (the owner runs this by hand — not you)
The single new statement set is `drizzle/0043_batch47.sql`: three `CREATE TABLE IF NOT EXISTS`
(`client_feedback`, `default_team_settings`, `leave_carry_overs`). Nothing else is new.

## Finish
Commit as "Batch 47: decision reasons, client feedback, Appraisals page, Tanis settings, leave carry-over". Push to
branch `batch-47`, never force-push, report the commit SHA and test totals, then merge into `main`.
