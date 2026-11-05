-- Batch 21b: trim leading/trailing whitespace from display text fields.
-- Fixes: "Canada appointment setting " → "Canada appointment setting"
-- Compare byte lengths so PAD SPACE collations do not hide trailing spaces.

UPDATE clients SET name = TRIM(name)
WHERE OCTET_LENGTH(name) <> OCTET_LENGTH(TRIM(name));

UPDATE campaigns SET name = TRIM(name)
WHERE OCTET_LENGTH(name) <> OCTET_LENGTH(TRIM(name));

UPDATE workforce_agents SET fullName = TRIM(fullName)
WHERE OCTET_LENGTH(fullName) <> OCTET_LENGTH(TRIM(fullName));

UPDATE workforce_agents SET jobTitle = TRIM(jobTitle)
WHERE jobTitle IS NOT NULL
  AND OCTET_LENGTH(jobTitle) <> OCTET_LENGTH(TRIM(jobTitle));
