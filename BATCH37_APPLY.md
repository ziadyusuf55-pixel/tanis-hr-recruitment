# Batch 37 — Settings / roles audit fixes and the two remaining permission gaps

Base: `main` at `c92a8f9` ("Batch 36: My Payslip on My Profile"). If `main` is anywhere else, STOP and report.
No migration. No production data is changed by the code.

## Apply
1. Unzip over the repo root. Replaces 10 files, adds 3:
   - replaced: `server/routers.ts`, `server/db.ts`, `server/batch29Payroll.ts`, `server/_core/modulePermissions.ts`,
     `server/batch26.test.ts`, `server/batch33Security.test.ts`, `shared/procedurePages.generated.ts`,
     `client/src/pages/Settings.tsx`, `client/src/pages/MyProfile.tsx`, `client/src/lib/roleTabs.ts`
   - added: `server/rolePages.ts`, `server/batch37SettingsFixes.test.ts`, `BATCH37_APPLY.md`
2. Delete `MANUS_PROMPT_BATCH36.md`.
3. Do not edit the supplied files. If TypeScript or a test complains, STOP and report the exact text.

## What changes
- **Linking a login to an employee (S01).** `employees.linkLogin` is now HR / owner / system admin only, runs in one
  transaction on locked rows, and refuses: an owner login (unless an owner does it), a login already linked to another
  employee, and an employee who already has a login. New `employees.unlinkLogin`. Both are audited. The Settings
  card asks for confirmation with both names and emails, shows who is linked, hides logins already in use and has
  an Unlink button.
- **Promote paths (S02).** `promoteAgentToHub` checks the typed email BEFORE changing anything and refuses the
  owner's login or a login that belongs to another employee. `applyPendingHubPromotion` (runs at sign-in) never
  re-roles or links the owner and never attaches a second employee to a login.
- **Page rule (verification A02 / S08).** `documents.setPortalLock` needs the Settings page; `payrollV2.paymentHistory`
  needs Payroll or Agent Profiles; the own-payslip calls no longer widen the payroll group's fallback.
- **Role defaults reach existing people (S04).** `auth.updateRoleDefault` takes `applyToExisting`: pages newly ticked
  for a role are added to, and pages unticked are removed from, everyone who holds the role and has their own page
  list. Personal extras stay; full-access people are untouched; nobody's list is emptied. Ticked by default in the UI.
- **One way to remove access (S07).** Remove clears role and page list; the separate Lock Out button is gone.
- **Labels and layout (S03, S10).** The `admin` role is shown as "System admin"; the role-defaults card is no longer
  nested in another card's header; "paths" → "pages".
- **Staff leave lock (A18).** A `STAFF-<login>` leave request locks that login's `users` row.
- **Payslip errors (R19).** The My Payslip card shows "could not be loaded" with Try again; the staff payslip calls
  pass `{ strict: true }` so a database failure is not returned as "no payslip". Agent-portal calls are unchanged.

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–36.
- Never set a role on, or link, an owner login from the promote / pending-promotion paths.
- One login ↔ one employee record.
- A mutation must never be page-exempt because the page frame imports it.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 36 count **plus 28**; skipped unchanged. Build succeeds.

## Finish
Commit as "Batch 37: Settings audit fixes — safe login links, promote guards, permission gaps". Push to a branch
named `batch-37` (not `main`), never force-push, and report the commit SHA and test totals.
