import type { Awaitable } from './internal/owned.js';
import { composeSignal } from './internal/signal.js';

export interface MapOptions {
  /** Maximum number of concurrently running workers. REQUIRED. */
  concurrency: number;
  /** External/parent AbortSignal. Parent abort stops the map. */
  signal?: AbortSignal;
}

/**
 * Bounded concurrent map.
 *
 * - `concurrency` is required: a positive integer >= 1. `Infinity` means
 *   explicitly unbounded concurrency.
 * - Preserves input order in results (completion order may differ).
 * - Lazy input pulling over Iterable or AsyncIterable.
 * - Fail-fast: the first worker failure is authoritative. On failure or
 *   cancellation, stops pulling, requests cancellation of started workers,
 *   awaits their teardown, then settles with the authoritative result.
 * - For AsyncIterable, `iterator.return()` is invoked on early stop so
 *   generators are not left open.
 */
export function map<T, R>(
  iterable: Iterable<T> | AsyncIterable<T>,
  mapper: (item: T, index: number, signal: AbortSignal) => Awaitable<R>,
  options: MapOptions,
): Promise<R[]> {
  if (iterable == null) {
    throw new TypeError('map(iterable, mapper) requires an iterable');
  }
  const hasAsyncIter =
    typeof (iterable as AsyncIterable<T>)[Symbol.asyncIterator] === 'function';
  const hasSyncIter =
    typeof (iterable as Iterable<T>)[Symbol.iterator] === 'function';
  if (!hasAsyncIter && !hasSyncIter) {
    throw new TypeError('map(iterable, mapper) requires an iterable');
  }
  if (typeof mapper !== 'function') {
    throw new TypeError('map(iterable, mapper) requires a mapper function');
  }
  if (options == null || typeof options !== 'object') {
    throw new TypeError(
      'map(iterable, mapper, options) requires an options object with concurrency',
    );
  }
  const { concurrency } = options;
  if (
    concurrency !== Infinity &&
    (!Number.isInteger(concurrency) || concurrency < 1)
  ) {
    throw new RangeError(
      `map concurrency must be a positive integer (>= 1) or Infinity, got ${String(concurrency)}`,
    );
  }

  // Already-aborted parent: reject immediately without opening the iterator.
  if (options.signal?.aborted) {
    return Promise.reject(options.signal.reason);
  }

  const { controller, signal } = composeSignal(options.signal);
  // Whether the signal was aborted by OUR internal fail-fast (not a parent
  // abort). We distinguish so the authoritative result is the worker failure,
  // not the internal abort reason.
  let internalAbort = false;

  const results: R[] = [];
  let index = 0;

  // Normalize to an async iterator (sync iterables are wrapped).
  const asyncIterator = hasAsyncIter
    ? (iterable as AsyncIterable<T>)[Symbol.asyncIterator]()
    : (iterable as Iterable<T>)[Symbol.iterator]();

  // Track whether we must call iterator.return() on early stop.
  let iteratorClosed = false;
  async function closeIterator(): Promise<void> {
    if (iteratorClosed) return;
    iteratorClosed = true;
    const ret = (asyncIterator as AsyncIterator<T>).return;
    if (typeof ret === 'function') {
      try {
        await ret.call(asyncIterator);
      } catch {
        // closing the iterator is best-effort
      }
    }
  }

  return (async () => {
    let hasPullError = false;
    let pullError: unknown;
    let finished = false;

    // A worker runner: pulls ONE item, awaits its mapper job, then pulls the
    // next. Exactly `concurrency` runners => at most `concurrency` concurrent
    // jobs. This is what bounds concurrency.
    async function runner(): Promise<void> {
      while (!finished) {
        if (signal.aborted) {
          await closeIterator();
          finished = true;
          return;
        }
        let next: IteratorResult<T>;
        try {
          next = await asyncIterator.next();
        } catch (error) {
          await closeIterator();
          finished = true;
          if (!hasPullError) {
            hasPullError = true;
            pullError = error;
          }
          return;
        }
        if (next.done) {
          finished = true;
          return;
        }
        // Re-check abort AFTER awaiting next() so a late-resolving async
        // iterator never launches a new mapper invocation post-abort.
        if (signal.aborted || finished) {
          await closeIterator();
          finished = true;
          return;
        }
        const i = index++;
        const item = next.value;
        try {
          const value = await mapper(item, i, signal);
          results[i] = value;
        } catch (error) {
          // First authoritative worker failure (fail-fast): cancel siblings.
          if (!hasPullError && !signal.aborted) {
            hasPullError = true;
            pullError = error;
            internalAbort = true;
            finished = true;
            controller.abort(error);
            await closeIterator();
          }
          return;
        }
      }
    }

    // For Infinity concurrency, each item gets its own job in flight. Use a
    // single runner that dispatches without awaiting (unbounded).
    const runners: Promise<void>[] = [];
    if (concurrency === Infinity) {
      const inflight = new Set<Promise<void>>();
      async function unboundedRunner(): Promise<void> {
        while (!finished) {
          if (signal.aborted) {
            await closeIterator();
            finished = true;
            break;
          }
          let next: IteratorResult<T>;
          try {
            next = await asyncIterator.next();
          } catch (error) {
            await closeIterator();
            finished = true;
            if (!hasPullError) {
              hasPullError = true;
              pullError = error;
            }
            break;
          }
          if (next.done) {
            finished = true;
            break;
          }
          if (signal.aborted || finished) {
            await closeIterator();
            finished = true;
            break;
          }
          const i = index++;
          const item = next.value;
          const job = (async () => {
            try {
              results[i] = await mapper(item, i, signal);
            } catch (error) {
              if (!hasPullError && !signal.aborted) {
                hasPullError = true;
                pullError = error;
                internalAbort = true;
                finished = true;
                controller.abort(error);
              }
            }
          })();
          inflight.add(job);
          void job.finally(() => inflight.delete(job)).catch(() => {});
        }
        while (inflight.size > 0) {
          await Promise.allSettled([...inflight]);
        }
        if (signal.aborted) {
          await closeIterator();
        }
      }
      runners.push(unboundedRunner());
    } else {
      for (let r = 0; r < concurrency; r++) {
        runners.push(runner());
      }
    }

    await Promise.allSettled(runners);
    await new Promise<void>((resolve) => {
      // Give any in-flight unbounded jobs a tick to finish their cleanup.
      queueMicrotask(() => resolve());
    });

    // Determine the authoritative result.
    if (hasPullError) {
      throw pullError;
    }
    if (signal.aborted && !internalAbort) {
      // A parent abort (not our internal fail-fast) is authoritative.
      throw signal.reason;
    }
    // Ensure no holes (map always fills results in order by construction).
    return results;
  })();
}
