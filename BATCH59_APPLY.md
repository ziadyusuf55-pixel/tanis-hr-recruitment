# Batch 59 — Quantum conduct policy, dated warnings, constructive client feedback with insights

Base: `main` whose latest commit is "Batch 58: wide dialogs are wide". If the latest commit on `main` has any other
title, STOP and report.

## Apply
1. Unzip over the repo root. Replaces 10 files, adds 10:
   - replaced: `server/routers.ts`, `drizzle/schema.ts`, `shared/procedurePages.generated.ts`,
     `client/src/pages/WarningsAdmin.tsx`, `client/src/pages/AgentProfilePage.tsx`,
     `client/src/pages/AgentPortal.tsx`, `client/src/pages/ClientFeedback.tsx`, `client/src/pages/Payroll.tsx`,
     `server/batch29WarningsUi.test.ts`, `server/batch48.test.ts`
   - added: `shared/quantumPolicy.ts`, `shared/feedbackFormat.ts`, `shared/feedbackInsights.ts`,
     `client/src/lib/cairoDate.ts`, `client/src/components/IssueWarningForm.tsx`,
     `client/src/components/QuantumPolicyPanel.tsx`, `client/src/components/QuantumKpiMonth.tsx`,
     `drizzle/0046_warning_violations.sql`, `server/batch59.test.ts`, `BATCH59_APPLY.md`
2. Delete `BATCH58_APPLY.md`.
3. Do not edit the supplied files. Do NOT run the SQL file — the owner runs it by hand in Manus.
4. If TypeScript or a test complains, STOP and report the exact text.

## What changes (owner decisions 2 Dec 2026)
- **Warning date**: `warnings.issue` takes `date` (the day it happened; never in the future). Both warning screens
  use one form, `IssueWarningForm`, with a date box.
- **Quantum conduct policy** (`shared/quantumPolicy.ts`): the deduction list and the compensation list as sent to
  the team. Quantum employees only. The count restarts every calendar month. KPI 10,000 = 5,000 conduct (this list)
  + 5,000 work performance; a percentage is of the 5,000. For a Quantum employee the form shows what the lists say
  for this time this month; the person accepts or changes the action and the KPI %. Differences from the list,
  months passing 100%, "termination" steps and silent list entries are returned as warnings and stay on screen.
  Details are stored in the new table `warning_violations` (one row per warning), saved in one transaction with
  the warning. `warnings.kpiMonth` shows each person's conduct KPI for a month as a reminder on the Warnings page
  and on Payroll (hidden there when nobody has a violation).
- **Nothing is applied automatically**: no payroll row, adjustment or employee status is written by any of this.
- **Constructive feedback** (`shared/feedbackFormat.ts`): Overview / Areas of strength / Areas of improvement,
  stored as one note with headings (no database change). Required for Quantum on every save. Three boxes on the
  page (typing by hand), sections in the agent portal, and `clientFeedback.importWeek` loads a whole week from
  Excel, returning each line it could not save with the reason. A date box jumps to any past week.
- **Feedback insights** (`shared/feedbackInsights.ts`, `clientFeedback.insights`): per week tone counts and agents
  with no note; per agent the tone week by week, the trend, and flags — two "needs improvement" in a row, a tone
  that dropped, the same improvement point raised again, no note for two weeks.
- The new screens are in English; they join the page-by-page Arabic pass later (the Batch 57 rule applies from
  that pass on).

## Rules that must survive
- Everything under "Rules that must survive" in Batches 30–58.
- The Quantum lists live in `shared/quantumPolicy.ts` only; the Hub suggests and a person confirms.
- No code path from a warning or violation may write to payroll or change an employee's status.
- Before `warning_violations` exists, ordinary warnings and every warnings list keep working.

## Verify
`pnpm install && pnpm check && pnpm test && pnpm build`
- TypeScript: 0 errors. Tests: 0 failed; passed = the Batch 58 count **plus 47**; skipped unchanged. Build succeeds.
- `pnpm gen:procedures` must leave `shared/procedurePages.generated.ts` unchanged.

## Database (owner runs by hand, before Publish)
One statement, new table only: the contents of `drizzle/0046_warning_violations.sql`.

## Finish
Commit as "Batch 59: Quantum conduct policy, dated warnings, feedback format and insights". Push to branch `batch-59`,
never force-push, report the commit SHA and test totals, then merge into `main`.
