-- 0029: schedule_overrides — one-week off-day overrides from approved swaps (Batch 6 item 12).
-- Swaps no longer overwrite workforce_agents.offDay1/offDay2. Legacy approved swaps keep working through
-- the existing revert job (it now only touches rows that stored original off days).
-- New table only; guarded; re-runnable.
CREATE TABLE IF NOT EXISTS `schedule_overrides` (
  `id` int NOT NULL AUTO_INCREMENT,
  `traineeCode` varchar(100) NOT NULL,
  `weekOf` varchar(10) NOT NULL,
  `offDay1` int DEFAULT NULL,
  `offDay2` int DEFAULT NULL,
  `sourceRequestId` int DEFAULT NULL,
  `createdBy` varchar(255) DEFAULT NULL,
  `createdAt` bigint NOT NULL,
  `cancelledAt` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sched_override_agent_week` (`traineeCode`, `weekOf`),
  KEY `idx_sched_override_week` (`weekOf`)
);
