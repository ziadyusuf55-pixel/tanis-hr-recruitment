-- Batch 47 (owner decisions 25 Nov 2026): three new tables — weekly client feedback per agent (first used for
-- Quantum), settings for the default team, and HR-approved leave carry-over.
-- SAFE TO RE-RUN: creates each table only if it is missing. Changes no existing table or row.
CREATE TABLE IF NOT EXISTS `client_feedback` (
  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `clientId` INT NOT NULL,
  `workforceAgentId` INT NOT NULL,
  `weekOf` VARCHAR(10) NOT NULL,
  `sentiment` ENUM('positive','neutral','needs_improvement') NOT NULL DEFAULT 'neutral',
  `feedback` TEXT NOT NULL,
  `writtenByName` VARCHAR(255) NULL,
  `createdAt` BIGINT NOT NULL,
  `updatedAt` BIGINT NOT NULL,
  UNIQUE KEY `client_feedback_agent_week` (`workforceAgentId`, `weekOf`),
  INDEX `client_feedback_client_week` (`clientId`, `weekOf`)
);

-- The default team ("Tanis") of each client gets its own settings, like HTG and MEM.
CREATE TABLE IF NOT EXISTS `default_team_settings` (
  `clientId` INT NOT NULL PRIMARY KEY,
  `minHeadcount` INT NULL,
  `teamLeader` VARCHAR(255) NULL,
  `offDay1` INT NULL,
  `offDay2` INT NULL,
  `updatedAt` BIGINT NOT NULL,
  `updatedBy` VARCHAR(255) NULL
);

-- Annual leave carried into the next year. Nothing carries until HR approves a number here.
CREATE TABLE IF NOT EXISTS `leave_carry_overs` (
  `id` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `traineeCode` VARCHAR(100) NOT NULL,
  `fromYear` INT NOT NULL,
  `days` INT NOT NULL,
  `unusedAtApproval` INT NOT NULL DEFAULT 0,
  `approvedByName` VARCHAR(255) NULL,
  `approvedByOpenId` VARCHAR(255) NULL,
  `createdAt` BIGINT NOT NULL,
  `updatedAt` BIGINT NOT NULL,
  UNIQUE KEY `uq_leave_carry_over` (`traineeCode`, `fromYear`)
);
