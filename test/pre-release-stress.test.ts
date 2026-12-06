import { getEventListeners } from 'node:events';
import { describe, expect, it } from 'vitest';
import { any, map, race, retry, scope, timeout } from '../src/index.js';

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('pre-0.1.0 stress & invariant regression suite', () => {
  it('timeout handles a parent abort triggered synchronously by the worker', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled');
    const result = timeout(
      () => {
        controller.abort(reason);
        return Promise.resolve('done');
      },
      1000,
      { signal: controller.signal },
    );
    await expect(result).rejects.toBe(reason);
  });

  it('timeout(worker, 0) rejects immediately without leaking live worker execution', async () => {
    let workerStarted = false;
    await expect(
      timeout(async () => {
        workerStarted = true;
        await delay(30);
        return 'never';
      }, 0),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    await delay(40);
    expect(workerStarted).toBe(false);
  });

  it('timeout() does not start worker when parent signal is already aborted', async () => {
    const ac = new AbortController();
    const cause = new Error('pre-aborted');
    ac.abort(cause);
    let workerStarted = false;
    await expect(
      timeout(
        async () => {
          workerStarted = true;
          return 'never';
        },
        1000,
        { signal: ac.signal },
      ),
    ).rejects.toBe(cause);
    expect(workerStarted).toBe(false);
  });

  it('timeout() settles promptly when parent aborts and worker resolves cleanly', async () => {
    const ac = new AbortController();
    const cause = new Error('parent-abort');
    setTimeout(() => ac.abort(cause), 10);

    const start = Date.now();
    await expect(
      timeout(
        async (signal) => {
          await new Promise<void>((r) =>
            signal.addEventListener('abort', () => r(), { once: true }),
          );
          await delay(10);
          return 'cleaned-up';
        },
        5000,
        { signal: ac.signal },
      ),
    ).rejects.toBe(cause);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('timeout() handles durations > 32-bit signed int without overflowing to 1ms', async () => {
    const val = await timeout(async () => {
      await delay(20);
      return 'ok';
    }, 3_000_000_000);
    expect(val).toBe('ok');
  });

  it('race() does not start workers when parent signal is already aborted', async () => {
    const ac = new AbortController();
    const cause = new Error('pre-aborted');
    ac.abort(cause);
    let started = 0;
    await expect(
      race(
        [
          async () => {
            started++;
            return 1;
          },
          async () => {
            started++;
            return 2;
          },
        ],
        { signal: ac.signal },
      ),
    ).rejects.toBe(cause);
    expect(started).toBe(0);
  });

  it('race() preserves winner when parent aborts AFTER selection during loser teardown', async () => {
    const ac = new AbortController();
    const result = await race(
      [
        async () => {
          await delay(5);
          return 'winner';
        },
        async (signal) => {
          await new Promise<void>((r) =>
            signal.addEventListener('abort', () => r(), { once: true }),
          );
          ac.abort(new Error('late-parent-abort'));
          await delay(20);
          return 'loser';
        },
      ],
      { signal: ac.signal },
    );
    expect(result).toBe('winner');
  });

  it('race() and any() do not leak abort listeners on long-lived parent AbortSignal', async () => {
    const ac = new AbortController();
    for (let i = 0; i < 100; i++) {
      await race([() => i], { signal: ac.signal });
      await any([() => i], { signal: ac.signal });
    }
    expect(getEventListeners(ac.signal, 'abort').length).toBe(0);
  });

  it('scope() preserves undefined child rejections without swallowing or replacing them', async () => {
    let rejected = false;
    let caught: unknown = 'sentinel';
    try {
      await scope(async (s) => {
        s.spawn(() => Promise.reject(undefined));
        await delay(10);
        return 'should-not-resolve';
      });
    } catch (err) {
      rejected = true;
      caught = err;
    }
    expect(rejected).toBe(true);
    expect(caught).toBeUndefined();
  });

  it('map() preserves undefined worker rejections instead of returning sparse arrays', async () => {
    let rejected = false;
    let caught: unknown = 'sentinel';
    try {
      await map(
        [1, 2, 3],
        async (x) => {
          if (x === 2) throw undefined;
          return x * 10;
        },
        { concurrency: 2 },
      );
    } catch (err) {
      rejected = true;
      caught = err;
    }
    expect(rejected).toBe(true);
    expect(caught).toBeUndefined();
  });

  it('map() never invokes mapper after abort when asyncIterator.next() resolves late', async () => {
    let postAbortCalls = 0;
    async function* slowGen() {
      yield 1;
      await delay(30);
      yield 2;
      await delay(30);
      yield 3;
    }
    await expect(
      map(
        slowGen(),
        async (item, _idx, signal) => {
          if (signal.aborted) postAbortCalls++;
          if (item === 1) {
            await delay(5);
            throw new Error('fail-fast');
          }
          return item;
        },
        { concurrency: 2 },
      ),
    ).rejects.toThrow('fail-fast');
    expect(postAbortCalls).toBe(0);
  });

  it('retry() handles delay > 32-bit signed int without immediate overflow', async () => {
    const ac = new AbortController();
    const cause = new Error('stop-sleep');
    setTimeout(() => ac.abort(cause), 25);
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Error('fail');
        },
        { attempts: 2, delay: 3_000_000_000, signal: ac.signal },
      ),
    ).rejects.toBe(cause);
    expect(calls).toBe(1);
  });
});
