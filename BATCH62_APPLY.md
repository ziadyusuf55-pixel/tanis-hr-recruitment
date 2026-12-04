# Batch 62 — "Admin (office support)" login: My Profile only, in Arabic; two access leaks closed

(This is the work first packaged as "Batch 60", which was never applied. Comments in the code and the test file
`server/batch60.test.ts` still say "Batch 60"; that is expected.)

Base: `main` whose latest commit is "Batch 61: restricted portals get the Feedback tab".
If the latest commit on `main` has any other title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 12 files, adds 3:
   - replaced: `drizzle/schema.ts`, `server/routers.ts`, `server/_core/trpc.ts`, `server/_core/modulePermissions.ts`,
     `client/src/lib/roleTabs.ts`, `client/src/lib/i18n.ts`, `client/src/components/DashboardLayout.tsx`,
     `client/src/pages/MyProfile.tsx`, `client/src/pages/Settings.tsx`, `server/batch33Security.test.ts`,
     `server/batch37SettingsFixes.test.ts`, `server/batch38PayrollWarningsRoles.test.ts`
   - added: `drizzle/0047_office_admin_role.sql`, `server/batch60.test.ts`, `BATCH62_APPLY.md`
2. Delete `BATCH61_APPLY.md`.
3. Do not edit the supplied files. Do NOT run the SQL file — the owner runs it by hand in Manus.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decision 3 Dec 2026)
- **New Hub role `office_admin`, shown as "Admin (office support)"**: opens `/my-profile` only (own details,
  appraisals, leave, payslip, history). It is NOT the powerful "System admin" role. Assigned by the owner in
  Settings; signing in never hands it out by itself (unchanged from Batch 38).
- **My Profile in Arabic, right to left**: every label goes through `t(...)`; dates use the Arabic locale; numbers,
  dates and email stay left to right; the server's leave messages are translated (`translateServerMessage`), and an
  unknown one is shown after an Arabic lead-in, never hidden. The Hub opens in Arabic for this role unless the
  person already chose a language on that device. Only this page is translated (plus the menu, from Batch 57).
- **Audit fix 1 — employee search**: `workforce.globalSearch` sits in the page frame, so every signed-in role could
  search all employees (name, alias, CRDTS, status). It now needs a page that lists employees
  (`EMPLOYEE_LIST_PAGES`, same list on client and server); the box is hidden for everyone else.
- **Audit fix 2 — router fallback**: the My Profile calls are now all in `SELF_SERVICE_PROCEDURES`. Before, opening
  My Profile unlocked `hr.listBalances`, `hr.listLeaveRequests` and `hr.getExit` for a My-Profile-only login (the IT
  role was already affected).
- **My Profile fixes**: the emergency-contact boxes appeared twice; typing lost the cursor after each letter (a
  component was defined inside the page); an end date before the start date was shown as "1 day".

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–59.
- `office_admin` never gains a page by default other than `/my-profile`, and never money rights.
- A call that reads only the caller's own data belongs in `SELF_SERVICE_PROCEDURES`.
- Anything in the page frame that reads other people's data needs an entry in `EXPLICIT_PAGES`.
- Text on My Profile goes through `t("English text")` with its Arabic in `AR`.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 61 count **plus 27**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged (it is not in this zip).

## Database (owner runs by hand, before Publish)
One statement: the contents of `drizzle/0047_office_admin_role.sql` (adds one value to the list of roles).

## Finish
Commit as "Batch 62: office support login in Arabic, access fixes". Push to branch `batch-62`, never force-push,
report the commit SHA and test totals, then merge into `main`.
