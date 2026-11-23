# Batch 38 — payroll tabs, Manual Entry, warnings, IT role and new positions

Base: `main` with Batch 37 applied ("Batch 37: Settings audit fixes — safe login links, promote guards, permission
gaps"), unchanged from the supplied archive. If Batch 37 is not there, STOP and report.

**One database change** (adds values to two lists; drops nothing): `drizzle/0038_it_role_office_admin.sql`.
There is no database access in the cloud session — do NOT try to run it. The owner runs the two statements by hand
in the hosting database panel. Until then everything works except assigning the IT role or the two new positions.

## Apply
1. Unzip over the repo root. Replaces 15 files, adds 4:
   - replaced: `server/routers.ts`, `server/db.ts`, `server/batch29Payroll.ts`, `server/_core/trpc.ts`,
     `drizzle/schema.ts`, `shared/procedurePages.generated.ts`, `client/src/lib/roleTabs.ts`,
     `client/src/pages/Payroll.tsx`, `client/src/pages/Settings.tsx`, `client/src/pages/AgentProfilePage.tsx`,
     `client/src/pages/AgentPortal.tsx`, `client/src/components/ManualPayrollEntry.tsx`,
     `server/batch27ManualPayroll.test.ts`, `server/batch29Payroll.test.ts`, `server/batch31ManagementPay.test.ts`
   - added: `server/manualPayrollEligibility.ts`, `server/batch38PayrollWarningsRoles.test.ts`,
     `drizzle/0038_it_role_office_admin.sql`, `BATCH38_APPLY.md`
2. Delete `BATCH37_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
- **Payroll tabs.** Bulk Pay and Manual Adjustments are removed from the Payroll page. Adjustments already saved
  still count in every total and payslip. Their server calls are left in place.
- **Manual Entry** is for every AGENT who is not paid from the Apello file (client name match), with no campaign
  switch needed; a campaign that was switched on stays enterable. Management is refused there (own form). The
  duplicate check matches the person (owner id) as well as the code. Net is still calculated on the server.
- **Management payroll** accepts anyone whose position is not "agent", including positions added later.
- **Warnings.** `warnings.countFor` (number only) feeds a badge beside the name and the Warnings tab count on the
  agent profile. `warnings.mine` / `warnings.acknowledgeMine` let an agent see and acknowledge their OWN formal
  warnings in the portal (Comments tab); the internal note is not sent.
- **IT role** (`users.role = 'it'`): My Profile and Management AUX only. Assigning a role that has no saved default
  now falls back to the role's built-in pages when the person has no page list.
- **Positions** `it` and `office_admin` ("Admin (office support)", no Hub access — signing in never gives it a role).
  The powerful Hub role is shown as "System admin" everywhere.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–37.
- Nothing about money is applied automatically; no tab or button may add adjustments or pay in bulk again.
- `office_admin` must never receive a Hub role from the sign-in or promote paths.
- The agent warning calls take the agent from the portal session only.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 37 count **plus 21**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 38: payroll tabs, manual entry, warnings, IT role and positions". Push to branch `batch-38`
(not `main`), never force-push, and report the commit SHA and test totals.
