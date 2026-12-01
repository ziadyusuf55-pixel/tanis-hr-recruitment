-- Batch 55 (owner request 1 Dec 2026): a team can be paid by Manual Entry instead of the uploaded payroll file
-- (first used for MEM). One row per team that is switched on.
-- SAFE TO RE-RUN: creates the table only if it is missing. Changes no existing table or row.
CREATE TABLE IF NOT EXISTS `manual_payroll_teams` (
  `teamId` INT NOT NULL PRIMARY KEY,
  `setByName` VARCHAR(255) NULL,
  `setAt` BIGINT NOT NULL
);
