-- Batch 23: portal mode + manual payroll flag.
-- portalMode: "full" (all tabs) or "restricted" (Requests + Payroll only, e.g. Quantum).
ALTER TABLE clients ADD COLUMN portalMode VARCHAR(20) NOT NULL DEFAULT 'full';

-- manualPayroll: when true, payroll for agents in this campaign is entered manually.
ALTER TABLE campaigns ADD COLUMN manualPayroll BOOLEAN NOT NULL DEFAULT false;
