-- 0030: immutable employee identity on financial and operational history (Batch 6 item 13).
-- Adds a nullable `workforceAgentId` (= workforce_agents.id) + index to each history table.
-- DDL ONLY — no row is changed here. Existing rows are attributed afterwards by the resumable,
-- batched script `scripts/backfill-workforce-ids.mjs` (run --dry-run first; ambiguous rows stay NULL).
-- Guarded and re-runnable.
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payroll_records' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `payroll_records` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payroll_records' AND INDEX_NAME = 'idx_payroll_records_wfid') = 0,
  'CREATE INDEX `idx_payroll_records_wfid` ON `payroll_records` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payroll_adjustments' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `payroll_adjustments` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payroll_adjustments' AND INDEX_NAME = 'idx_payroll_adjustments_wfid') = 0,
  'CREATE INDEX `idx_payroll_adjustments_wfid` ON `payroll_adjustments` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cycle_stats' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `cycle_stats` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cycle_stats' AND INDEX_NAME = 'idx_cycle_stats_wfid') = 0,
  'CREATE INDEX `idx_cycle_stats_wfid` ON `cycle_stats` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cycle_deductions' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `cycle_deductions` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cycle_deductions' AND INDEX_NAME = 'idx_cycle_deductions_wfid') = 0,
  'CREATE INDEX `idx_cycle_deductions_wfid` ON `cycle_deductions` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cycle_ot' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `cycle_ot` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cycle_ot' AND INDEX_NAME = 'idx_cycle_ot_wfid') = 0,
  'CREATE INDEX `idx_cycle_ot_wfid` ON `cycle_ot` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_violations' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `agent_violations` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_violations' AND INDEX_NAME = 'idx_agent_violations_wfid') = 0,
  'CREATE INDEX `idx_agent_violations_wfid` ON `agent_violations` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'quality_log' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `quality_log` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'quality_log' AND INDEX_NAME = 'idx_quality_log_wfid') = 0,
  'CREATE INDEX `idx_quality_log_wfid` ON `quality_log` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'adherence_log' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `adherence_log` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'adherence_log' AND INDEX_NAME = 'idx_adherence_log_wfid') = 0,
  'CREATE INDEX `idx_adherence_log_wfid` ON `adherence_log` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coaching_sessions' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `coaching_sessions` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'coaching_sessions' AND INDEX_NAME = 'idx_coaching_sessions_wfid') = 0,
  'CREATE INDEX `idx_coaching_sessions_wfid` ON `coaching_sessions` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_logouts' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `client_logouts` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_logouts' AND INDEX_NAME = 'idx_client_logouts_wfid') = 0,
  'CREATE INDEX `idx_client_logouts_wfid` ON `client_logouts` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_performance' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `agent_performance` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_performance' AND INDEX_NAME = 'idx_agent_performance_wfid') = 0,
  'CREATE INDEX `idx_agent_performance_wfid` ON `agent_performance` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_quality_flags' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `agent_quality_flags` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_quality_flags' AND INDEX_NAME = 'idx_agent_quality_flags_wfid') = 0,
  'CREATE INDEX `idx_agent_quality_flags_wfid` ON `agent_quality_flags` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_requests' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `leave_requests` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'leave_requests' AND INDEX_NAME = 'idx_leave_requests_wfid') = 0,
  'CREATE INDEX `idx_leave_requests_wfid` ON `leave_requests` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_shifts' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `agent_shifts` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_shifts' AND INDEX_NAME = 'idx_agent_shifts_wfid') = 0,
  'CREATE INDEX `idx_agent_shifts_wfid` ON `agent_shifts` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_aux_logs' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `agent_aux_logs` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_aux_logs' AND INDEX_NAME = 'idx_agent_aux_logs_wfid') = 0,
  'CREATE INDEX `idx_agent_aux_logs_wfid` ON `agent_aux_logs` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_advances' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `agent_advances` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_advances' AND INDEX_NAME = 'idx_agent_advances_wfid') = 0,
  'CREATE INDEX `idx_agent_advances_wfid` ON `agent_advances` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_exceptions' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `attendance_exceptions` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_exceptions' AND INDEX_NAME = 'idx_att_exc_wfid') = 0,
  'CREATE INDEX `idx_att_exc_wfid` ON `attendance_exceptions` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'commissions' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `commissions` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'commissions' AND INDEX_NAME = 'idx_commissions_wfid') = 0,
  'CREATE INDEX `idx_commissions_wfid` ON `commissions` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'commission_leaderboard' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `commission_leaderboard` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'commission_leaderboard' AND INDEX_NAME = 'idx_commission_leaderboard_wfid') = 0,
  'CREATE INDEX `idx_commission_leaderboard_wfid` ON `commission_leaderboard` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trainer_salaries' AND COLUMN_NAME = 'workforceAgentId') = 0,
  'ALTER TABLE `trainer_salaries` ADD COLUMN `workforceAgentId` int NULL', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trainer_salaries' AND INDEX_NAME = 'idx_trainer_salaries_wfid') = 0,
  'CREATE INDEX `idx_trainer_salaries_wfid` ON `trainer_salaries` (`workforceAgentId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
