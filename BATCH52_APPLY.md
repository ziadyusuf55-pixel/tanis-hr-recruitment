# Batch 52 — Payroll names the right person, CRDTS is for Apello only, warnings, Manual Entry lists everyone

Base: `main` at `219ca21` ("Batch 51: Payroll page tells the teams apart"). If `main` is anywhere else, STOP and
report. No migration. No database statement. No production data is changed.

## Apply
1. Unzip over the repo root. Replaces 8 files, adds 3:
   - replaced: `server/routers.ts`, `server/db.ts`, `shared/procedurePages.generated.ts`,
     `client/src/pages/Payroll.tsx`, `client/src/pages/Operations.tsx`, `client/src/pages/AgentProfilePage.tsx`,
     `client/src/components/ManualPayrollEntry.tsx`, `server/batch27ManualPayroll.test.ts`
   - added: `server/crdtsRules.ts`, `server/batch52.test.ts`, `BATCH52_APPLY.md`
2. Delete `BATCH51_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner reports and decisions, 28 Nov 2026)
- **Wrong alias on the Payroll page.** For a row with no CRDTS the page looked the person up by "CRDTS equals
  CRDTS", and empty matched the first person in the roster who also had none — so several people showed someone
  else's alias and a "Terminated" badge. The alias, number and status shown now come from the row's owner
  (`ownerAlias`, `ownerCrdts` from `getPayrollStatusPage`). Display only: no amount was ever affected.
- **A reused CRDTS no longer mixes two people.** A row saved under a number its owner no longer holds is shown under
  its owner with a "Saved under old CRDTS …" label, and no longer pulls the new holder's commission alarm.
- **Only Apello agents hold a CRDTS** (`server/crdtsRules.ts`). Giving one to an agent of another client is refused;
  moving an agent to another client (edit or transfer) releases their number; a number still held by someone
  employed is refused, naming them; a number with earlier records under it produces a warning. A campaign with no
  client is never used to refuse or remove a number. Hand-entered payroll rows of non-Apello agents carry no CRDTS.
- **Warnings are shown.** The edit and transfer endpoints return `warnings`, shown as sticky notices; the Payroll
  page has a "Check before paying" box for rows that match nobody or carry an old number.
- **Manual Entry lists everyone** for the month (`auth.manualPayrollMonth`): waiting / entered / all, with an
  "Enter pay" button — the people not yet entered were invisible before.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–51.
- A payroll row is shown under its OWNER; nothing on the Payroll page is looked up by an empty CRDTS.
- A CRDTS is never refused or removed on a guess (unknown client = not checked).
- No pay figure, payment or upload rule changes in this batch.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 51 count **plus 11**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database
Nothing to run.

## Finish
Commit as "Batch 52: payroll rows shown under their owner, CRDTS for Apello only, warnings, Manual Entry overview".
Push to branch `batch-52`, never force-push, report the commit SHA and test totals, then merge into `main`.
