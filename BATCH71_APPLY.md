# Batch 71 — employee file download, plain refusal messages, real-database tests brought up to date

Base: `main` whose latest commit is "Batch 70: overtime by Requests access + audit fixes (leave/overtime warning, import, export, dates)".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 9 files, adds 7:
   - replaced: `server/routers.ts`, `server/_core/trpc.ts`, `shared/procedurePages.generated.ts`,
     `client/src/lib/errorMessage.ts`, `client/src/pages/AgentProfilePage.tsx`, `client/src/pages/Operations.tsx`,
     `server/integration/audit-2026-11-18.int.test.ts`, `server/integration/batch10.int.test.ts`,
     `server/integration/batch6.int.test.ts`
   - added: `shared/employeeFile.ts`, `shared/zipStore.ts`, `shared/inputProblem.ts`,
     `client/src/components/EmployeeFileDownload.tsx`, `server/batch71.test.ts`,
     `server/integration/batch71.int.test.ts`, `BATCH71_APPLY.md`
2. Delete `BATCH70_APPLY.md`.
3. Do not edit the supplied files. There is NO database change and NO new dependency in this batch.
4. If TypeScript or a test complains, STOP and report the exact text. Do NOT regenerate
   `shared/procedureRoles.generated.ts` (unchanged, not in this zip).

## What changes
### Employee file download (owner decisions 15 Dec 2026)
- New endpoint `employeeFile.download` (a mutation; audited as `employee_file_download` / `employee_file_download_all`).
  One employee (`traineeCode`) or everyone on the caller's Agents list; the caller ticks which parts.
- Who: any staff login that may open the Agents tab (`/operations`) or HR's Agent Profiles (`/agent-profiles`).
- What is inside: the endpoint builds the file ONLY by calling the Hub's existing endpoints as the caller
  (`workforce.getAgentFullProfile`, `workforce.list`, `leave.listRequests`, `leave.listBalances`, `warnings.listAll`,
  `appraisals.listAll`, `overtimeRequests.list`, `timeTracking.allExceptions`, `separation.getByAgent`). So the file
  never holds more than that login already sees: national ID, documents, pay and bank details follow the existing
  rules. A part the login may not see is left out and named in `leftOut`, on screen and on the file's first sheet.
- Screen: "Download employee file" on the employee's profile (zip = spreadsheet + the document files fetched by the
  browser; a file that cannot be fetched is named in a sticky warning and stays listed with its link) and
  "Download all employee data" on the Agents list (one spreadsheet; document files are not included, only listed).
- Those inner calls are written `inner["router"]["procedure"](…)` ON PURPOSE. The page-map generator reads dotted
  chains in `server/routers.ts` too; dotted calls would move nine endpoints into SHARED_PROCEDURES and drop their
  page rules. A test pins this.

### Plain refusal messages (seen on the live site)
- A refused input (a date that does not exist, a range over 366 days) reached the screen as raw technical text.
  `shared/inputProblem.ts` turns it into the written sentences; used by the tRPC `errorFormatter` (every screen) and
  by `getErrorMessage`.

### Real-database tests
- The ten integration tests that had gone stale since Batches 47–67 are updated to the current rules (reason +
  notes for rejections and exits, team-lead edit limits, team leads approving swaps, versioned agent sessions,
  `keptManagement`). No application rule was changed to make them pass.
- New `server/integration/batch71.int.test.ts`: five simultaneous overtime approvals → one; cancel versus approve →
  one winner; own request refused; leave/overtime warning both ways; one preferred payment method under
  simultaneous changes; candidate import client rule; time export; employee file.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–70.
- An employee file never contains anything the downloading login cannot already see in the Hub, and never another
  employee's rows in a one-employee file. Every download is audited. A download writes to no other table.
- The nine endpoints listed above keep their page bindings (none of them appears in SHARED_PROCEDURES).

## Verify
A. Without a database: `pnpm install && pnpm check && pnpm test && pnpm build`
   - TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 70 count **plus 36** (1,786 here); skipped = Batch 70
     count plus 8 (the new integration file skips without a database). Build succeeds.
   - `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.
B. With a throwaway local MySQL 8 (never a remote or production database): create an empty database `tanis_it`,
   set `TEST_DATABASE_URL` to it, then `pnpm test:integration:setup && pnpm test:integration`.
   - Expected: 85 passed, 3 skipped, 0 failed (7 files: 6 passed, 1 skipped).
   - If MySQL cannot be installed or started in the session, report that and continue — step A decides the merge.

## Finish
Commit as "Batch 71: employee file download, plain refusal messages, real-database tests". Push to branch
`batch-71`, never force-push, report the commit SHA and the totals of A and B, then merge into `main`.
