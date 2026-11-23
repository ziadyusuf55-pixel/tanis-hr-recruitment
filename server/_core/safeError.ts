/**
 * Batch 33 (audit A14) — errors that carry database values must never reach the logs.
 *
 * A failed query is thrown by the ORM as `Failed query: <sql>\nparams: <every bound value>`, and the driver's own
 * message can quote a value too ("Duplicate entry 'name@example.com' …"). Bound values include national IDs, bank
 * details and password hashes. `safeErrorMessage` reduces any database error to its error CODE; other errors keep
 * a short first line. `installSafeConsole` applies the same rule to every console.error / console.warn argument,
 * so background jobs and old call sites are covered without touching each of them.
 */
type Loose = { name?: unknown; message?: unknown; code?: unknown; errno?: unknown; sqlState?: unknown; sql?: unknown; sqlMessage?: unknown; query?: unknown; params?: unknown; cause?: unknown };

const looksLikeDbError = (e: Loose): boolean =>
  e.name === "DrizzleQueryError"
  || (typeof e.message === "string" && /^Failed query:/i.test(e.message))
  || e.sql !== undefined || e.sqlMessage !== undefined || e.sqlState !== undefined
  || (e.query !== undefined && e.params !== undefined);

export function safeErrorMessage(err: unknown): string {
  let db = false;
  let code: string | null = null;
  let errno: number | null = null;
  let first: Loose | null = null;
  let cur: unknown = err;
  for (let depth = 0; depth < 6 && cur && typeof cur === "object"; depth++) {
    const e = cur as Loose;
    first ??= e;
    if (looksLikeDbError(e)) db = true;
    if (code == null && typeof e.code === "string" && /^[A-Z0-9_]{2,64}$/.test(e.code)) code = e.code;
    if (errno == null && typeof e.errno === "number" && Number.isFinite(e.errno)) errno = e.errno;
    cur = e.cause;
  }
  if (db) return `Database error${code ? ` ${code}` : ""}${errno != null ? ` (${errno})` : ""}`;
  if (first && typeof first.message === "string") {
    const line = first.message.split("\n")[0]!.slice(0, 300);
    return /params:/i.test(first.message) ? "Internal error (details withheld)" : line;
  }
  return typeof err === "string" ? err.split("\n")[0]!.slice(0, 300) : "Unknown error";
}

/** A log argument made safe: Errors become "<Name>: <safe message>" (no stack line that repeats the raw message). */
export function safeLogArg(arg: unknown): unknown {
  if (arg instanceof Error || (arg && typeof arg === "object" && looksLikeDbError(arg as Loose))) {
    const name = arg instanceof Error ? arg.name : "Error";
    const where = arg instanceof Error && typeof arg.stack === "string"
      ? arg.stack.split("\n").filter(l => /^\s+at /.test(l)).slice(0, 3).map(l => l.trim()).join(" | ")
      : "";
    return `${name}: ${safeErrorMessage(arg)}${where ? ` [${where}]` : ""}`;
  }
  if (typeof arg === "string" && /Failed query:[\s\S]*params:/i.test(arg)) return "Database error (details withheld)";
  return arg;
}

let installed = false;
/** Idempotent. Called once at server start; tests leave the console alone. */
export function installSafeConsole(target: Pick<Console, "error" | "warn"> = console): void {
  if (installed && target === console) return;
  if (target === console) installed = true;
  for (const level of ["error", "warn"] as const) {
    const original = target[level].bind(target);
    target[level] = ((...args: unknown[]) => original(...args.map(safeLogArg))) as Console["error"];
  }
}
