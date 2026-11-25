# Batch 44 — HR with and without payroll access

Base: `main` at `b8587bf` ("Batch 43: Management Profiles and appraisals"). If `main` is anywhere else, STOP and
report. No migration. No production data is changed by the code.

## Apply
1. Unzip over the repo root. Replaces 5 files, adds 3:
   - replaced: `server/routers.ts`, `server/db.ts`, `server/_core/trpc.ts`,
     `shared/procedurePages.generated.ts`, `client/src/pages/ManagementProfiles.tsx`
   - added: `server/_core/payScope.ts`, `server/batch44HrPayAccess.test.ts`, `BATCH44_APPLY.md`
2. Delete `BATCH43_APPLY.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decision 25 Nov 2026)
- **Pay-blocked logins.** A login with its own page list that holds NONE of the four payroll pages (`/payroll`,
  `/commission`, `/payment-preferences`, `/advances`) sees no pay anywhere, whatever its role:
  every call in the `payrollV2`, `commission`, `adjustments`, `advances` and `paymentMethods` groups is refused
  (except reading its own payslip); management pay checks answer "no"; the agent-profile and former-agent bundles
  return no payroll, adjustments, bank details, commission or revenue figures. The owner and full-access logins
  are never pay-blocked. A login holding at least one payroll page is unchanged.
- **Identity details are separate from pay.** `canSeeMoney(role)` stays role-only because it also guards national
  ID, address and emergency contacts, which an HR login without payroll still needs. The new `canSeePay(role)` is
  used for pay. The block is per request (`AsyncLocalStorage`), set in every staff middleware.
- **The switch.** `auth.listHrPayAccess` / `auth.setHrPayAccess`: the owner, or an HR login that HAS payroll access,
  gives or removes the four payroll pages for ANOTHER HR login. Not for oneself, not for other roles. Audited.
  It is shown as an "HR payroll access" card on Management Profiles.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–43.
- Do not put the pay block back inside `canSeeMoney` — that would hide personal details from HR.
- An HR login without payroll access must not be able to give payroll access to anyone.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 43 count **plus 17**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 44: HR with and without payroll access". Push to branch `batch-44`, never force-push, report the
commit SHA and test totals, then merge into `main`.
