import { useRef } from "react";

/** A random key for one payment action (Batch 6 item 5). */
export function newIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch { /* fall through */ }
  const r = () => Math.random().toString(36).slice(2, 10);
  return `k-${Date.now().toString(36)}-${r()}${r()}`;
}

/**
 * One key per (action, payload) until that action succeeds. Clicking "Pay" again after a timeout
 * or a network error re-sends the SAME key, so the server records the payment at most once.
 * A different amount or selection is a different action and gets a new key.
 */
export function useIdempotencyKeys() {
  const keys = useRef(new Map<string, string>());
  const keyFor = (action: string, payload: unknown) => {
    const k = `${action}:${JSON.stringify(payload)}`;
    let v = keys.current.get(k);
    if (!v) { v = newIdempotencyKey(); keys.current.set(k, v); }
    return v;
  };
  /** Forget a key once the server has confirmed the action (call in onSuccess with the sent key). */
  const settle = (key: string | undefined) => {
    if (!key) return;
    keys.current.forEach((v, k) => { if (v === key) keys.current.delete(k); });
  };
  /**
   * Call in onError. If the SERVER answered (validation error, conflict…), the action is finished one way
   * or the other, so the key is retired. Only a transport failure with no answer (timeout, offline) keeps
   * the key, because the payment may have committed and a retry must be recognised as the same action.
   */
  const settleOnError = (key: string | undefined, err: unknown) => {
    const answered = !!(err as { data?: unknown } | null)?.data;
    if (answered) settle(key);
  };
  return { keyFor, settle, settleOnError };
}
