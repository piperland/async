import { type Awaitable, createOwned } from './internal/owned.js';
import { composeSignal, requestCancellation } from './internal/signal.js';
import { setSafeTimeout } from './internal/timer.js';
import { assertFiniteNonNegative } from './internal/validate.js';

export interface TimeoutOptions {
  /** External/parent AbortSignal. Parent abort reason wins if it aborts first. */
  signal?: AbortSignal;
}

/** The TimeoutError reason used when the timeout's own timer fires. */
export function createTimeoutError(): DOMException {
  return new DOMException('Timeout exceeded', 'TimeoutError');
}

/**
 * Strong timeout.
 *
 * When the deadline is reached: request worker cancellation, await worker
 * teardown, then reject with a TimeoutError.
 *
 * This does NOT guarantee the returned Promise settles by the wall-clock
 * deadline if the worker ignores cancellation — it guarantees owned teardown.
 * It is NOT a Promise.race wrapper.
 *
 * Error precedence: if the parent signal aborts first, the parent reason wins.
 * If the worker fails first, the worker failure wins.
 */
export function timeout<T>(
  worker: (signal: AbortSignal) => Awaitable<T>,
  milliseconds: number,
  options: TimeoutOptions = {},
): Promise<T> {
  if (typeof worker !== 'function') {
    throw new TypeError('timeout(worker, ms) requires a function worker');
  }
  assertFiniteNonNegative(milliseconds, 'milliseconds');

  const parent = options.signal;
  // Already-aborted parent: reject immediately WITHOUT starting the worker.
  if (parent?.aborted) {
    return Promise.reject(parent.reason);
  }

  // For ms === 0 the deadline is already elapsed: reject immediately WITHOUT
  // starting the worker so no unawaited work can ever leak.
  if (milliseconds === 0) {
    return Promise.reject(createTimeoutError());
  }

  const { controller, signal } = composeSignal(parent);
  // Track the worker promise so teardown is awaited after a timeout or abort.
  // A worker rejection after the signal aborted is a teardown casualty.
  const owned = createOwned(signal, () => {});

  const workerPromise: Promise<T> = (async () => worker(signal))();
  owned.track(workerPromise);

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let cancelTimer: (() => void) | undefined;

    function cleanup(): void {
      if (cancelTimer !== undefined) {
        cancelTimer();
        cancelTimer = undefined;
      }
      signal.removeEventListener('abort', onAbort);
    }

    function finishResolve(value: T): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    }

    function finishReject(error: unknown): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    }

    // If parent aborts while worker is running, clear the deadline timer,
    // await worker teardown, and reject with the authoritative signal reason
    // (even if the worker resolves cleanly on abort).
    function onAbort(): void {
      if (settled) return;
      cleanup();
      const reason = signal.reason;
      void owned.settle().then(() => {
        finishReject(reason);
      });
    }

    signal.addEventListener('abort', onAbort, { once: true });
    // The worker can synchronously abort the parent before the listener exists.
    if (signal.aborted) {
      onAbort();
      return;
    }

    workerPromise.then(
      (value) => {
        // Worker succeeded first (and no abort won) → resolve.
        if (!signal.aborted) {
          finishResolve(value);
        }
      },
      (error) => {
        // Authoritative precedence:
        //   signal aborted (timeout fired or parent aborted) → signal.reason
        //   worker failed first → worker error
        if (signal.aborted) {
          finishReject(signal.reason);
        } else {
          finishReject(error);
        }
      },
    );

    // Own timer for strong-teardown semantics (NOT AbortSignal.timeout).
    cancelTimer = setSafeTimeout(() => {
      cancelTimer = undefined;
      requestCancellation(controller, signal, createTimeoutError());
      // Await owned teardown, THEN reject with the authoritative reason.
      void owned.settle().then(() => {
        finishReject(signal.aborted ? signal.reason : createTimeoutError());
      });
    }, milliseconds);
  });
}
