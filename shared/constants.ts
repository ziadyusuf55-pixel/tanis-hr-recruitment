/** Business constants — extracted from magic numbers scattered across the codebase */
export const BUSINESS = {
  /** Max shift duration for AUX attribution (overnight shifts) */
  MAX_SHIFT_HOURS: 20,
  MAX_SHIFT_MS: 20 * 3600000,

  /** Agent login: max failed attempts before lockout */
  AGENT_MAX_LOGIN_ATTEMPTS: 5,

  /** Admin login: max failed attempts before lockout */
  ADMIN_MAX_LOGIN_ATTEMPTS: 5,

  /** Commission comparison tolerance in EGP — should be 0 after toSubunit migration */
  COMMISSION_EPSILON_EGP: 0.005,

  /** Max commission rows per upload */
  MAX_COMMISSION_UPLOAD_ROWS: 2000,

  /** Max coaching sessions per upload */
  MAX_COACHING_UPLOAD_ROWS: 500,

  /** Max recruitment contacts per batch */
  MAX_CONTACTS_BATCH: 500,

  /** Max calendar events per batch */
  MAX_EVENTS_BATCH: 200,

  /** Max trainee codes per assignment batch */
  MAX_TRAINEE_CODES_BATCH: 1000,

  /** bcrypt hash rounds */
  BCRYPT_ROUNDS: 10,

  /** Max note/comment length */
  NOTE_MAX_LENGTH: 2000,

  /** Global rate limit: requests per minute per IP */
  GLOBAL_RATE_LIMIT_PER_MIN: 300,

  /** Auth rate limit: attempts per minute per IP */
  AUTH_RATE_LIMIT_PER_MIN: 10,
} as const;
