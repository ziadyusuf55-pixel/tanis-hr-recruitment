# Batch 72 — CTO review of 15 Dec 2026: employee exports and payroll controls

Base: `main` whose latest commit is "Batch 71: employee file download, plain refusal messages, real-database tests".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 6 files, adds 3:
   - replaced: `server/routers.ts`, `server/db.ts`, `shared/employeeFile.ts`,
     `client/src/components/EmployeeFileDownload.tsx`, `server/batch71.test.ts`, `server/batch44HrPayAccess.test.ts`
   - added: `server/batch72.test.ts`, `server/integration/batch72.int.test.ts`, `BATCH72_APPLY.md`
2. Delete `BATCH71_APPLY.md`.
3. Do not edit the supplied files. NO database change, NO new dependency. The generated maps
   (`shared/procedurePages.generated.ts`, `shared/procedureRoles.generated.ts`) are unchanged and not in this zip.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes
1. **Audit before release (High).** `employeeFile.download` writes its audit row first and returns data only if
   `writeAudit` answered `true`; otherwise INTERNAL_SERVER_ERROR and no payload. The row and the file share a
   `reference`. Wording no longer claims the file was saved — the log records that the data was handed over.
2. **Management bank details (High).** In the export, when a management employee's pay is withheld from the login
   (anyone but HR and the owner), their payment methods are withheld with it, and the notice says so.
3. **Pay accuracy (High).** `workforce.getAgentFullProfile` no longer swallows a failed pay lookup: it returns
   `payIncomplete: true`. The export marks Payroll / Pay adjustments INCOMPLETE on the sheet's first row and on the
   Read me sheet. Every sheet now distinguishes: no records / not included / incomplete / partly left out
   (`sheetStatus`).
4. **Documents (Medium).** Final zip paths are allocated once (`allocateDocumentPaths`); the browser fetches the
   files first and writes the spreadsheet from the result, so a listed path always exists exactly once and a file
   that could not be fetched is listed as NOT in the zip. The warnings are written into the Read me sheet.
5. **Reporting (Medium).** Every employee in the payload carries `workforceAgentId`; the Appraisals sheet maps by it,
   so codes appear without the personal-details part.
6. **Capacity (Medium).** `getAgentFullProfile` takes `withPay` (default true; the export passes whether Pay was
   ticked) — a documents-only export runs no pay query. People are read 5 at a time.
7. **Preferred payment method (partial item from 14 Dec).** `upsertPaymentMethod` and `deletePaymentMethod` end with
   `keepOnePreferredPaymentMethod` (locked rows, one statement), retried on a database deadlock; "make preferred" is
   retried the same way.
8. **Found by the new real-database test — pre-existing since Batch 31.** `getWorkforceAgentByCode` never selected
   `employeeType`, so the profile endpoint's rule "a management employee's pay is for HR and the owner only" did not
   apply on a real database (managers and finance received those payslips on the profile). The field is now selected.
   The unit tests had always passed because the fake returns whole rows.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–71.
- No employee data leaves `employeeFile.download` without a written audit row.
- A management employee's pay AND payment details: HR and the owner only, in the export. (On the profile screen the
  payment-method part is unchanged pending the owner's decision; the payslip part now follows the Batch 31 rule.)
- A failed read is never presented as "no records".
- After any payment-method write a person with methods has exactly one preferred.

## Verify
A. Without a database: `pnpm install && pnpm check && pnpm test && pnpm build`
   - TypeScript 0 errors. Tests: 0 failed; passed = the Batch 71 count **plus 23** (1,809 here); skipped = Batch 71
     count plus 6. Build succeeds. `pnpm gen:procedures` leaves `shared/procedurePages.generated.ts` unchanged.
B. With a throwaway local MySQL 8 and an empty `tanis_it` database (never remote or production):
   `pnpm test:integration:setup && pnpm test:integration`
   - Expected: 91 passed, 3 skipped, 0 failed (8 files: 7 passed, 1 skipped). Run `pnpm test:integration` a second
     time — the simultaneous-save tests must pass both times.

## Finish
Commit as "Batch 72: export audit gate, management pay privacy, incomplete-pay labels, one preferred method".
Push to branch `batch-72`, never force-push, report the commit SHA and the totals of A and B, then merge into `main`.
