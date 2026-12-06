// PIPER ASYNC — release guard tests (hermetic; no network).
// Exercises the pure version/tag/repo logic used by the release workflow.

import { describe, expect, it } from 'vitest';
import {
  assertRepositoryUrl,
  assertValidSemver,
  assertVersionNotPublished,
  deriveDistTag,
  isPrereleaseVersion,
} from '../scripts/release-guard.mjs';

describe('isPrereleaseVersion', () => {
  it('accepts prereleases', () => {
    expect(isPrereleaseVersion('0.1.0-beta.1')).toBe(true);
    expect(isPrereleaseVersion('0.1.0-beta.0')).toBe(true);
    expect(isPrereleaseVersion('0.1.0-rc.1')).toBe(true);
  });

  it('rejects stable and malformed versions', () => {
    expect(isPrereleaseVersion('0.1.0')).toBe(false);
    expect(isPrereleaseVersion('abc')).toBe(false);
    expect(isPrereleaseVersion('1.2')).toBe(false);
    expect(isPrereleaseVersion('1.2.3')).toBe(false);
    expect(isPrereleaseVersion('')).toBe(false);
    expect(isPrereleaseVersion(null)).toBe(false);
    expect(isPrereleaseVersion(undefined)).toBe(false);
  });
});

describe('assertValidSemver', () => {
  it('accepts stable and prerelease semver', () => {
    expect(assertValidSemver('0.1.0')).toBe('0.1.0');
    expect(assertValidSemver('0.1.0-beta.1')).toBe('0.1.0-beta.1');
    expect(assertValidSemver('1.2.3')).toBe('1.2.3');
  });

  it('rejects malformed versions', () => {
    expect(() => assertValidSemver('nope')).toThrow(/not a valid semver/);
    expect(() => assertValidSemver('0.1')).toThrow(/not a valid semver/);
    expect(() => assertValidSemver('0.1.0-')).toThrow(/not a valid semver/);
    expect(() => assertValidSemver('v0.1.0')).toThrow(/not a valid semver/);
  });
});

describe('deriveDistTag', () => {
  it('maps prereleases to beta and stable versions to latest', () => {
    expect(deriveDistTag('0.1.0-beta.1')).toBe('beta');
    expect(deriveDistTag('0.1.0-rc.1')).toBe('beta');
    expect(deriveDistTag('0.1.0')).toBe('latest');
    expect(deriveDistTag('1.0.0')).toBe('latest');
  });

  it('refuses to derive a tag for malformed versions', () => {
    expect(() => deriveDistTag('bad')).toThrow();
  });
});

describe('assertVersionNotPublished (existing-version guard)', () => {
  it('accepts a version not on npm', () => {
    expect(assertVersionNotPublished('0.1.0', false)).toBe('0.1.0');
  });

  it('rejects an already-published version (npm versions are immutable)', () => {
    expect(() => assertVersionNotPublished('0.1.0-beta.1', true)).toThrow(
      /already exists on npm/,
    );
  });
});

describe('assertRepositoryUrl (source check)', () => {
  it('accepts the piperland/async repository', () => {
    expect(assertRepositoryUrl('piperland/async')).toBe('piperland/async');
  });

  it('rejects any other repository', () => {
    expect(() => assertRepositoryUrl('someone/else')).toThrow(
      /refusing release/,
    );
    expect(() => assertRepositoryUrl('')).toThrow(/refusing release/);
  });
});
