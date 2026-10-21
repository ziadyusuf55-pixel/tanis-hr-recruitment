import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Safe copy-to-clipboard with auto-reset feedback.
 * Clears the timeout on unmount to prevent state updates on unmounted components.
 */
export function useCopyFeedback(ms = 2000) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const copy = useCallback(
    (text: string) => {
      navigator.clipboard.writeText(text);
      setCopied(true);
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), ms);
    },
    [ms],
  );

  useEffect(() => () => clearTimeout(timerRef.current), []);

  return { copied, copy } as const;
}
