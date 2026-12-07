-- Batch 63: overtime requests = working on a day off (employee asks, team lead decides). New table only; nothing existing changes.
CREATE TABLE IF NOT EXISTS `overtime_requests` (
  `id` int NOT NULL AUTO_INCREMENT,
  `traineeCode` varchar(100) NOT NULL,
  `workforceAgentId` int,
  `workDate` varchar(10) NOT NULL,
  `reason` varchar(500) NOT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'pending',
  `decidedByName` varchar(255),
  `decidedByOpenId` varchar(255),
  `decidedAt` bigint,
  `decisionNote` varchar(500),
  `createdAt` bigint NOT NULL,
  PRIMARY KEY (`id`),
  KEY `overtime_requests_person_day` (`traineeCode`, `workDate`),
  KEY `overtime_requests_status` (`status`)
);
