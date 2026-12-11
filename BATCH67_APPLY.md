# Batch 67 — access audit: buttons a role cannot use are off and say who can; overtime team scope; own payment preference

Base: `main` whose latest commit is "Batch 66: approved lateness is excused, 14-day window".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. It replaces 42 files and adds 6:
   - replaced: `client/src/components/DashboardLayout.tsx`, `client/src/components/DialerCheckPanel.tsx`, `client/src/components/IssueWarningForm.tsx`, `client/src/components/ManagementPayrollEntry.tsx`, `client/src/components/ManualPayrollEntry.tsx`, `client/src/components/OvertimeRequestsPanel.tsx`, `client/src/pages/Academy.tsx`, `client/src/pages/Advances.tsx`, `client/src/pages/AgentProfilePage.tsx`, `client/src/pages/AllDocuments.tsx`, `client/src/pages/Appraisals.tsx`, `client/src/pages/CandidateDetail.tsx`, `client/src/pages/Candidates.tsx`, `client/src/pages/ClientFeedback.tsx`, `client/src/pages/Clients.tsx`, `client/src/pages/CommissionAdmin.tsx`, `client/src/pages/FormerAgents.tsx`, `client/src/pages/LeaveManagement.tsx`, `client/src/pages/ManagementAux.tsx`, `client/src/pages/ManagementProfiles.tsx`, `client/src/pages/MyProfile.tsx`, `client/src/pages/Operations.tsx`, `client/src/pages/PaymentPreferences.tsx`, `client/src/pages/Payroll.tsx`, `client/src/pages/Requests.tsx`, `client/src/pages/TimeTrackingAdmin.tsx`, `client/src/pages/Training.tsx`, `client/src/pages/WarningsAdmin.tsx`, `server/_core/modulePermissions.ts`, `server/_core/trpc.ts`, `server/batch10.test.ts`, `server/batch11-expansion.test.ts`, `server/batch27PayrollUi.test.ts`, `server/batch29WarningsUi.test.ts`, `server/batch32ResignationRace.test.ts`, `server/batch33Security.test.ts`, `server/batch55.test.ts`, `server/batch59.test.ts`, `server/batch6.test.ts`, `server/roleMatrix.test.ts`, `server/routers.ts`, `shared/procedurePages.generated.ts`
   - added: `client/src/components/MyPaymentPreference.tsx`, `client/src/lib/access.ts`,
     `shared/procedureRoles.generated.ts`, `server/accessMatrix.test.ts`, `server/batch67.test.ts`, `BATCH67_APPLY.md`
2. Delete `BATCH66_APPLY.md`.
3. Do not edit the supplied files. There is NO database change in this batch.
4. If TypeScript or a test complains, STOP and report the exact text. In particular do NOT regenerate
   `shared/procedureRoles.generated.ts` to make `server/accessMatrix.test.ts` pass — report the difference.

## What changes (owner report and request, 11 Dec 2026)
- **Who can do what, from the server's own guards.** `server/accessMatrix.test.ts` calls every endpoint as every
  staff role and keeps `shared/procedureRoles.generated.ts` equal to what the guards answer. The screens read it
  through `canDo()` / `whoCan()` (`client/src/lib/access.ts`): about 140 buttons on 28 screens are switched off
  for a role the server would refuse, with a tooltip naming who can.
- **A refusal says who can.** A role refusal now reads "…(10002) — only HR, Manager or the owner can do this. You
  are signed in as Ops Manager." A switched-off page names the page to tick in Settings.
- **Overtime for team leads.** A team lead's team is matched by name without tripping on capitals, extra spaces
  or the alias. An empty list always says why: login not linked, nobody carries the name, how many requests
  belong to other teams or to employees with no team lead.
- **Own payment preference.** Linked staff (not office support) add, edit, prefer and remove their own payment
  method on My Profile (`employees.myPaymentMethods` and three changes, all self-service, all logged with before
  and after). Same store finance reads on Payment Preferences. A second method never becomes preferred silently.
- The exit checklist dialog says who fills it, who settles the salary and who archives.
- **Owner decisions of 11 Dec 2026 (the only permission changes):**
  - `agent.resetPassword`: + Ops Manager, Team Lead.
  - `exit.upsert`, `exit.markSettled`, `exit.archive`: + Ops Manager ("like HR").
  - `workforce.rehire`: + Ops Manager, Team Lead.
  - `scheduleChange.managerApprove` and `separation.approveResignation`: + Team Lead.
  Nothing else was widened or narrowed; deleting a warning stays with the owner / system admin.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–66.
- `shared/procedureRoles.generated.ts` is generated; a guard change regenerates it with
  `UPDATE_ROLE_MAP=1 pnpm vitest run server/accessMatrix.test.ts` and the difference is reviewed, never waved through.
- `canDo` only switches a button off; the server still decides. An unknown role or endpoint is never hidden.
- Where someone is paid never changes without an audit entry.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 66 count **plus 19**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` as supplied.

## Finish
Commit as "Batch 67: access audit, overtime team scope, own payment preference". Push to branch `batch-67`,
never force-push, report the commit SHA and test totals, then merge into `main`.
