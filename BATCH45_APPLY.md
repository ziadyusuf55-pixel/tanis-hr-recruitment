# Batch 45 — team picked at hiring, appraisals held until released, own history on My Profile

Base: `main` with Batch 44 applied ("Batch 44: HR with and without payroll access"), unchanged. If it is not
there, STOP and report.

**One database change**: `drizzle/0042_appraisal_release.sql` adds one optional column, `appraisals.releasedAt`.
There is no database access in the cloud session — do NOT try to run it. The owner runs it by hand before
publishing. Until then the appraisal lists show an error; everything else works.

## Apply
1. Unzip over the repo root. Replaces 7 files, adds 3:
   - replaced: `server/routers.ts`, `server/_core/modulePermissions.ts`, `drizzle/schema.ts`,
     `shared/procedurePages.generated.ts`, `client/src/pages/Training.tsx`,
     `client/src/pages/ManagementProfiles.tsx`, `client/src/pages/MyProfile.tsx`
   - added: `server/batch45HiringReleaseHistory.test.ts`, `drizzle/0042_appraisal_release.sql`, `BATCH45_APPLY.md`
2. Delete `BATCH44_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decisions 25 Nov 2026)
- **Team at hiring.** The Training page's transfer-to-operations form has a Team picker: Tanis (default) or one of
  the client's teams. Picking a team fills in its team lead and off days (still editable). `workforce.create`
  gives a new agent the team's team lead and off days where the form left them blank.
- **Appraisals are held until released.** A new appraisal is saved held (`releasedAt` null) unless "release
  straight away" is ticked. `appraisals.setReleased` (the owner or the writer) releases it or takes it back; both
  are audited. `appraisals.mine` returns released appraisals only. Appraisals saved before this batch become held.
- **My History.** `employees.myHistory` returns the logged-in person's OWN warnings, coaching sessions, adherence
  and quality entries (matched on the permanent employee id or staff code, never the dialer number; no money
  amounts, no internal notes). Shown as a "My History" card on My Profile. Self-service call.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–44.
- `appraisals.mine` must keep the `isNotNull(appraisals.releasedAt)` condition.
- `employees.myHistory` takes no input and never matches on a dialer number alone.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 44 count **plus 15**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 45: team at hiring, held appraisals, My History". Push to branch `batch-45`, never force-push,
report the commit SHA and test totals, then merge into `main`.
