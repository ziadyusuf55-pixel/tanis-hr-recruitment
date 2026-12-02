-- Batch 59: Quantum conduct policy — the violation details of a warning. New table only; nothing existing changes.
CREATE TABLE IF NOT EXISTS `warning_violations` (
  `warningId` int NOT NULL,
  `traineeCode` varchar(100) NOT NULL,
  `violation` varchar(40) NOT NULL,
  `incidentDate` varchar(10) NOT NULL,
  `occurrence` int NOT NULL,
  `suggestedAction` varchar(120),
  `actionTaken` varchar(200) NOT NULL,
  `suggestedKpiPct` int,
  `kpiPct` int NOT NULL DEFAULT 0,
  `createdAt` bigint NOT NULL,
  PRIMARY KEY (`warningId`),
  KEY `warning_violations_person_date` (`traineeCode`, `incidentDate`)
);
