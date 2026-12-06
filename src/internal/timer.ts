// Safe timer helper that avoids 32-bit signed int overflow in setTimeout
// (> 2_147_483_647 ms clamps to 1ms in Node.js, browsers, and workerd).

const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Schedule `callback` after `ms` milliseconds, safely chunking durations that
 * exceed the 32-bit signed integer timer limit. Returns a cancel function.
 */
export function setSafeTimeout(callback: () => void, ms: number): () => void {
  if (ms <= MAX_TIMEOUT_MS) {
    const id = setTimeout(callback, ms);
    return () => clearTimeout(id);
  }

  let cancelled = false;
  let id: ReturnType<typeof setTimeout> | undefined;
  const deadline = Date.now() + ms;

  function arm(): void {
    if (cancelled) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      callback();
      return;
    }
    id = setTimeout(arm, Math.min(remaining, MAX_TIMEOUT_MS));
  }

  arm();
  return () => {
    cancelled = true;
    if (id !== undefined) {
      clearTimeout(id);
    }
  };
}
