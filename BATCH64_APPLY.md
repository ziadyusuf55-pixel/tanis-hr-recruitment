# Batch 64 — security re-audit of 7 Dec 2026 (S01, S02, S03)

Base: `main` whose latest commit is "Batch 63: re-audit fixes, overtime requests, dialer check".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 3 files, adds 2:
   - replaced: `server/routers.ts`, `server/batch44HrPayAccess.test.ts`, `server/batch63.test.ts`
   - added: `server/batch64.test.ts`, `BATCH64_APPLY.md`
2. Delete `BATCH63_APPLY.md`.
3. Do not edit the supplied files. There is NO database change in this batch.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes
- **S01 (high) `agent.getPayroll`** is a public route, so no staff guard ran before it: an HR or finance login
  cut down to My Profile could read any employee's salary by candidate number. The staff branch now requires a
  money role, access not revoked, payroll not blocked on that login (`isPayBlocked`), and a page that unlocks the
  call; it runs inside the login's pay scope. The agent's own read (and the forced-password rule) is unchanged.
- **S02 (medium) `agent.getPerformance`** was public and only asked "is this a staff role?": office support, IT or
  a cut-down HR could read anyone's performance notes. It is now `agentOrStaffProcedure`: a staff login whose
  pages do not include one that uses the call (the candidate page) is refused; an agent reads their own only.
- **S03 (medium) overtime `cancelMine`** read "pending" and then updated by id, so a cancel racing a team lead's
  approval could overwrite it. It now takes the same row lock as `decide`, and its UPDATE names the owner and
  `status = 'pending'`; no row touched = CONFLICT. `decide` got the same conditional UPDATE.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–63.
- A `publicProcedure` never returns another person's record on the strength of a role alone. The list of public
  routes is pinned in `server/batch64.test.ts`; a new one needs a reason.
- A status change on a request names the status it expects in its UPDATE.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 63 count **plus 23**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged (it is not in this zip).

## Finish
Commit as "Batch 64: security re-audit fixes (payroll and performance reads, overtime cancel)". Push to branch
`batch-64`, never force-push, report the commit SHA and test totals, then merge into `main`.
