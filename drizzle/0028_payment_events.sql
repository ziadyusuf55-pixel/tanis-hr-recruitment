-- 0028: payment_events — IMMUTABLE ledger of payroll payment actions with an idempotency key (Batch 6 item 5).
-- The unique (idempotencyKey, payrollRecordId) key is what stops a retried request recording a payment twice.
-- New table only; guarded; re-runnable. Existing amountPaid values are not changed or backfilled.
CREATE TABLE IF NOT EXISTS `payment_events` (
  `id` int NOT NULL AUTO_INCREMENT,
  `payrollRecordId` int NOT NULL,
  `workforceAgentId` int DEFAULT NULL,
  `crdts` varchar(500) DEFAULT NULL,
  `month` varchar(7) DEFAULT NULL,
  `eventType` enum('partial','bulk_partial','mark_paid','bulk_mark_paid','pay_remaining','unmark_paid') NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `totalPaidAfter` decimal(12,2) NOT NULL,
  `owedAtEvent` decimal(12,2) DEFAULT NULL,
  `idempotencyKey` varchar(100) NOT NULL,
  `actorOpenId` varchar(64) DEFAULT NULL,
  `actorName` varchar(255) DEFAULT NULL,
  `requestId` varchar(64) DEFAULT NULL,
  `createdAt` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payment_event_key_record` (`idempotencyKey`, `payrollRecordId`),
  KEY `idx_payment_event_record` (`payrollRecordId`, `createdAt`),
  KEY `idx_payment_event_agent` (`workforceAgentId`)
);
