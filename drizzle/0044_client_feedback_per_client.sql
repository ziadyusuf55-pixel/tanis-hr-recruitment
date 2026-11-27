-- Batch 49 (audit N04, 27 Nov 2026): client feedback is one note per agent per week PER CLIENT, so an agent who moves
-- client mid-week keeps the old client's note. Replaces the unique key; changes no rows.
-- SAFE TO RE-RUN: each step is guarded.
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_feedback' AND INDEX_NAME = 'client_feedback_agent_week_client') = 0,
  'ALTER TABLE `client_feedback` ADD UNIQUE KEY `client_feedback_agent_week_client` (`workforceAgentId`, `weekOf`, `clientId`)', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
SET @q = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'client_feedback' AND INDEX_NAME = 'client_feedback_agent_week') > 0,
  'ALTER TABLE `client_feedback` DROP INDEX `client_feedback_agent_week`', 'SELECT 1');
PREPARE s FROM @q;
EXECUTE s;
DEALLOCATE PREPARE s;
