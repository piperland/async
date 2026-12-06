# Changelog

All notable changes to `@piperland/async` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-06

### Added
- Six zero-dependency structured-concurrency primitives: `scope`, `map`, `race`, `any`, `retry`, `timeout`.
- Exported public option types (`ScopeOptions`, `MapOptions`, `RaceOptions`, `AnyOptions`, `RetryOptions`, `TimeoutOptions`) alongside `Scope`.
- Cross-runtime validation across Node.js `>= 20.3`, Bun, Deno, evergreen browsers (Chromium, Firefox, WebKit), and Cloudflare Workers (`workerd`).
- Self-contained JS sourcemaps (`inlineSources: true`) and npm provenance attestation in the release workflow.

### Fixed
- `timeout(worker, 0)` and pre-aborted `timeout()` / `race()` / `map()` no longer start workers or open iterators before rejecting.
- `timeout()` now settles promptly when a parent signal aborts and the worker resolves cleanly during teardown, instead of waiting for the deadline timer.
- `timeout()` and `retry()` now chunk delays exceeding the 32-bit signed integer `setTimeout` ceiling (`2_147_483_647` ms) instead of overflowing to `1` ms.
- `race()` now preserves the selected winner if a parent signal aborts after selection during loser teardown.
- `race()` and `any()` now detach parent `AbortSignal` listeners on settlement, preventing closure leaks on long-lived signals.
- `scope()` and `map()` now track failure presence explicitly so `Promise.reject(undefined)` / `throw undefined` is preserved rather than swallowed or replaced.
- `map()` now re-checks `signal.aborted` after `asyncIterator.next()` resolves so late-yielding async iterators never invoke `mapper` post-abort.

## [0.1.0-beta.1] - 2026-12-05

- Initial public beta prerelease under MIT license.
