-- Batch 21a: back-fill autoClosedAt for known forgotten-clock-out shifts and auto-closed AUX.
-- Fix 1d: Mark the 10 shifts that were closed ~24h later (at next clock-in, not at scheduled end).
-- These have durationMs > 11*60*60*1000 (11 hours) and were NOT already marked auto-closed.
-- We set autoClosedAt = clockOut (the system closed them at that time).
UPDATE agent_shifts
SET autoClosedAt = clockOut
WHERE autoClosedAt IS NULL
  AND clockOut IS NOT NULL
  AND durationMs > 39600000;

-- Fix 2c: Mark AUX entries that have "[auto-closed]" in note but no autoClosedAt set.
UPDATE agent_aux_logs
SET autoClosedAt = endTime
WHERE autoClosedAt IS NULL
  AND endTime IS NOT NULL
  AND note LIKE '%[auto-closed]%';
