-- Audit 18 Nov 2026 (A04). Payroll rows entered by hand for agents with no dialer number (manual payroll)
-- were saved without their owner id. Stamp the owner from the staff code so adjustments and payments
-- follow the person. Touches only rows that have NO owner and NO CRDTS; amounts and status are unchanged.
UPDATE payroll_records p
JOIN workforce_agents w ON w.traineeCode = p.agentCode
SET p.workforceAgentId = w.id
WHERE p.workforceAgentId IS NULL
  AND (p.crdts IS NULL OR TRIM(p.crdts) = '');
