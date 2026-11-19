-- Audit 18 Nov 2026 (A01). Commission uploads were saved under the agent's STAFF CODE ("T-123") instead of
-- the dialer number. Move those records back to the agent's dialer number (first number when there are
-- several; a leaver's archived label stays as it is). A record is left alone if the agent already has a
-- record under the dialer number for the same cycle — those are listed by the check in the audit report.
-- Amounts are not changed. Payroll is not touched.
UPDATE commissions c
JOIN workforce_agents w ON w.traineeCode = c.crdts
LEFT JOIN commissions c2
  ON c2.paymentCycle = c.paymentCycle
 AND c2.crdts = TRIM(SUBSTRING_INDEX(w.crdts, ',', 1))
 AND c2.id <> c.id
SET c.crdts = TRIM(SUBSTRING_INDEX(w.crdts, ',', 1))
WHERE w.crdts IS NOT NULL AND TRIM(w.crdts) <> ''
  AND c2.id IS NULL;
