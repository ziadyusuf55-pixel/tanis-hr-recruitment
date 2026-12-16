# Batch 74 — fixes for the engineering audit of 16 Dec 2026 (reused numbers, commission, repair, management bank details, exports)

Base: `main` whose latest commit is "Batch 73: reused dialer numbers carry nothing; staff codes are never reused".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 14 files, adds 3:
   - replaced: `server/crdtsOwnership.ts`, `server/routers.ts`, `server/db.ts`,
     `client/src/components/ReusedNumbersCheck.tsx`, `client/src/components/EmployeeFileDownload.tsx`,
     `client/src/lib/paymentCsv.ts`, `client/src/pages/AgentProfilePage.tsx`, `client/src/pages/AllDocuments.tsx`,
     `client/src/pages/Operations.tsx`, `client/src/pages/PerformanceReports.tsx`, `server/batch69.test.ts`,
     `server/batch72.test.ts`, `server/batch73.test.ts`, `server/integration/batch73.int.test.ts`
   - added: `server/batch74.test.ts`, `server/integration/batch74.int.test.ts`, `BATCH74_APPLY.md`
2. Delete `BATCH73_APPLY.md`.
3. Do not edit the supplied files. NO database change, NO new dependency, no change to the two generated maps
   (`pnpm gen:procedures` must leave them unchanged).
4. If TypeScript or a test complains, STOP and report the exact text.

## What the audit found, and what changes
- **S1 — ownership was ordered by hiring date.** A long-serving employee given a number a newer colleague had held
  became the "first" holder, and the colleague's records were filed as theirs. `tenuresOf` now orders by when each
  person's time under the number ENDED (the present holder last). The day a number is given is recorded (a bare-number
  "number given" row on the hand-over list — no schema change) and used when the person was already employed.
  One overlapping holder owns a record; two → nobody (`N (0)`, flagged); a gap → nobody; the hand-over day itself,
  when both were there, → nobody.
- **S2 — a commission for a period two people share was stored under the present holder's number and shown in their
  portal.** Such a row (and one for a period nobody held the number, or with no usable date on a reused number) is now
  NOT saved; the upload says so per row. A row that would overwrite a commission already on file for a different
  person is not saved either (`owner_conflict`). The portal's commission list drops any row tied to another person.
- **S3 — the repair was not strict or atomic, and applied a fresh calculation instead of what was reviewed.**
  `refileNumber` reads everything first; any failed read makes the number FAILED (never "clean") and nothing is
  written; the plan for one number is applied in one transaction; only rows that actually changed are counted.
  `independenceFix` takes `reviewed: [{ number, version }]`, re-checks each version, skips a number that changed or
  failed, and writes the audit entry per number. The screen sends exactly what it showed.
- **S4 — management bank and wallet details were still on the profile and the payment lists for managers and
  finance.** The existing rule (HR and owner only) now applies to `workforce.getAgentFullProfile`,
  `paymentMethods.listAll` / `listGrouped`, and `adminUpsert` / `adminDelete` / `adminSetPreferred` / `addComment`.
- **S6 — the Documents CSV ignored the filter.** It is built from the filtered list (`documentCsvRows`); "Not
  submitted" exports a roster with no document columns. The button shows people and rows.
- **S7 — CSV formulas.** One serializer (`csvCell` / `toCsv`) for every staff CSV: text starting `= + - @`, tab or
  line break is written as text; a plain number (including a negative amount) stays a number.
- **S8 (part) — raw database error text in the commission upload** is replaced by a reference; the text goes to the
  server log.
- **S10 — dates.** 30 February is not a day; an undated record on a reused number is nobody's; stored end-of-holding
  stamps use midday UTC (the old 21:59:59Z fell on the next day in Cairo summer time).
- **P1 — repeated roster scans.** `loadSnapshot` reads roster / separations / hand-overs / salary rows once per check.
- **M1 — two ownership rules.** `resolveWorkforceAgentIdForWrite` uses `ownerForPeriod`; pay adjustments pass their month.
- **M2 — the profile showed an incomplete payroll lookup as "No payroll records yet".** It now shows a red notice
  with "Try again", and a plain line when pay is withheld for a management employee.
- **P3 — employee-file zip.** At most 80 document files / 250 MB per zip; the rest are listed with their links; the
  download can be stopped.
- Payment-method save and delete now do the write and the "exactly one preferred" check in ONE transaction.

Deliberately NOT changed (owner decisions / platform): S5 (reset passwords shown to staff — owner decision 14 Dec),
S9 (32-character session secret — the platform's secret is shorter; enforcing it would stop production), and the
before/after values in the payment audit log (required by Batch 48's tests; the owner's call).

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–73.
- Ownership is decided by who held the number on the record's date — never by hiring order, never "whoever holds it now".
- A figure that cannot be given to exactly one person is not saved under anyone and is said on screen.
- The repair never applies anything that was not shown; a number it cannot fully read is skipped whole.
- No raw database error text reaches a screen.

## Verify
A. Without a database: `pnpm install && pnpm check && pnpm test && pnpm build`
   - TypeScript 0 errors. Tests: 0 failed; passed = the Batch 73 count **plus 23** (1,851 here); skipped = Batch 73
     count plus 9 (117 here). Build succeeds. `pnpm gen:procedures` leaves the generated maps unchanged.
B. With a throwaway local MySQL 8 and an empty `tanis_it` database (never remote or production):
   `pnpm test:integration:setup && pnpm test:integration`, then `pnpm test:integration` a second time.
   - Expected both times: 114 passed, 3 skipped, 0 failed (10 files: 9 passed, 1 skipped). One test renames a table
     inside `tanis_it` and renames it back; its "cannot read" lines on stderr are expected.

## Finish
Commit as "Batch 74: ownership by who held the number when; reviewed all-or-nothing repair; management bank details; safe exports".
Push to branch `batch-74`, never force-push, report the commit SHA and the totals of A and B, then merge into `main`.
