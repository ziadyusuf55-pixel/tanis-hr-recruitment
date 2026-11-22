# Batch 32 (v3) — team view in Operations, withdraw resignation, management payroll form

This is the only Batch 32 archive to apply (earlier ones were never applied). It is built on top of Batch 31 v2, so its `server/db.ts` and
`server/routers.ts` already contain every Batch 31 v2 correction. Apply it ONLY on top of Batch 31 v2 as supplied;
if Batch 31 was changed in any other way on `main`, STOP and report, because this archive replaces those two files whole.

Base: `main` at `15ad1e66` ("Batch 31: management pay privacy + payroll guards"). If Batch 31 is not on
`main`, or `main` has other commits after it, STOP and report the SHA; do not merge by hand.
No migration. No production data is changed.

## Apply
1. Unzip this archive over the repo root. It replaces 7 files and adds 4:
   - replaced: `server/db.ts`, `server/routers.ts`, `server/batch29WarningsUi.test.ts`,
     `client/src/pages/Operations.tsx`, `client/src/pages/AgentProfilePage.tsx`,
     `client/src/pages/AgentPortal.tsx`, `client/src/pages/Payroll.tsx`
   - added: `server/resignationWithdrawal.ts`, `server/batch32.test.ts`,
     `client/src/components/ManagementPayrollEntry.tsx`, `MANUS_PROMPT_BATCH32.md`
   (`server/batch29WarningsUi.test.ts` changes three pinned source-text assertions to the new team-filter code.)
2. Delete `MANUS_PROMPT_BATCH31.md`.
3. Do not edit the replaced files. If TypeScript or a test complains, STOP and report the exact text instead of fixing it.

## What changes
1. **Team view (Operations).** Under a campaign-based client, a row of team chips sits above the tabs:
   All · each team with "count/minimum" · No team · Add team. Tapping a team scopes EVERY tab to it — Agents,
   Headcount Forecast, Operation Plan and Break Schedule — using the team's own minimum headcount.
   Server: `campaigns.headcountForecast`, `getOperationPlan` and `getOperationPlanMonth` accept an optional `teamId`.
2. **Withdraw resignation.**
   - Staff (agent profile → menu): "Withdraw resignation" on a scheduled, not-yet-applied resignation, with an
     optional reason. Uses the existing `separation.withdrawResignation`. Afterwards the agent's own resignation
     request says it was withdrawn, and the agent gets a portal notification.
   - Agent (portal → Requests): "Withdraw resignation" on their resignation request. Undecided → withdrawn at once.
     Already approved → a "Withdraw my resignation" request is filed for HR; the agent never cancels a scheduled
     separation alone. New endpoint `requests.withdrawResignation`.
3. **Management payroll form.** Payroll → Manual Entry shows a "Management Payroll" card to HR and the owner only.
   New endpoint `auth.listManagementPayrollStaff` (HR / owner only); saving uses the existing `auth.createManagementPayroll`.

4. **Owner role no longer resets.** `upsertUser` in `server/db.ts` used to write role = admin for the
   `OWNER_OPEN_ID` account on every authenticated request, turning an owner back into an admin. It now sets that
   role only when the account is first created, never on an existing account.

## Owner-approved data fix (the owner is sending this prompt; this is his approval for exactly this)
The owner's Hub login currently is not role `owner`, so the Hub refuses his own owner-only actions.
1. Read-only: list `users` rows with role `owner` or `admin` (openId, email, role, lastSignedIn), and say whether
   `OWNER_OPEN_ID` equals the owner's openId `TDcj4ECuhnaVvAir2Bs5fr` (yes / no).
2. If the row with openId `TDcj4ECuhnaVvAir2Bs5fr` exists and its role is not `owner`:
   `UPDATE users SET role = 'owner' WHERE openId = 'TDcj4ECuhnaVvAir2Bs5fr'` — verify exactly one row changed.
   If that row does not exist, or the owner appears to sign in with a different account, change nothing and report.
3. Change no other user, role or permission. Note: until this batch is PUBLISHED the live site still runs the old
   code, which can flip the role back to admin; say so in the report.

## Rules that must survive (do not "fix" these back)
- All hooks added in `AgentPortal.tsx`, `AgentProfilePage.tsx` and `Operations.tsx` sit next to existing hooks,
  before any early return. Do not move them (React error #310).
- The agent-side withdrawal never deletes or edits `agent_separations`.
- Management payroll stays HR / owner only, in the page and on the server.

## Verify
`pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors.
- Tests: 0 failed. The passed count is the Batch 31 count **plus 13** (the new file has 13 tests); skipped is unchanged.
- Build succeeds.

## Finish
Commit as "Batch 32: team view + withdraw resignation + management payroll form", push to `main` (never
force-push), save a checkpoint and STOP. The owner presses Publish.

## Report back
The commit SHA, the test totals, and the result of the owner-role check and update.
