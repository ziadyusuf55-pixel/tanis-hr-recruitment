/**
 * Per-request context (Batch 6 item 14): a request ID that follows the request through
 * async code so every audit row can be tied back to the HTTP request that caused it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Request, Response, NextFunction } from "express";

type Ctx = { requestId: string };
const storage = new AsyncLocalStorage<Ctx>();

export function currentRequestId(): string | null {
  return storage.getStore()?.requestId ?? null;
}

/** Run `fn` with a request ID (used by tests and background jobs). */
export function withRequestId<T>(requestId: string, fn: () => T): T {
  return storage.run({ requestId }, fn);
}

/** Express middleware: accept a sane incoming X-Request-Id, else mint one; echo it back. */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction) {
  const incoming = String(req.headers["x-request-id"] ?? "");
  const requestId = /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader("X-Request-Id", requestId);
  storage.run({ requestId }, () => next());
}
