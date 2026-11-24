-- Batch 43 (owner decision 24 Nov 2026): appraisals of management staff.
-- SAFE TO RE-RUN: creates the table only if it is missing. Changes no existing table or row.
CREATE TABLE IF NOT EXISTS `appraisals` (
  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `workforceAgentId` INT NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `period` VARCHAR(60) NULL,
  `rating` INT NULL,
  `body` TEXT NOT NULL,
  `writtenByOpenId` VARCHAR(255) NOT NULL,
  `writtenByName` VARCHAR(255) NULL,
  `createdAt` BIGINT NOT NULL,
  INDEX `appraisals_workforceAgentId_idx` (`workforceAgentId`)
);
