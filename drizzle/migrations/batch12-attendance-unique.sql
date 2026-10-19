-- Batch 12: Add unique index to prevent duplicate attendance exceptions (TOCTOU fix)
-- De-duplicate any existing rows first (keep the row with the lowest id)
DELETE ae1 FROM attendance_exceptions ae1
INNER JOIN attendance_exceptions ae2
WHERE ae1.id > ae2.id
  AND ae1.traineeCode = ae2.traineeCode
  AND ae1.date = ae2.date
  AND ae1.exceptionType = ae2.exceptionType;

ALTER TABLE attendance_exceptions
ADD UNIQUE INDEX uq_att_exception (traineeCode, date, exceptionType);
