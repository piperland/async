// Piper Async — release guard (tiny, testable).
//
// Pure version/tag/repo logic + an optional live-registry existence check.
// Used by .github/workflows/publish.yml (release guards step) and by the
// `pnpm release:check` prep script. It NEVER publishes anything.
//
// Pure functions are imported directly by test/release-guard.test.ts (hermetic,
// no network). The registry existence check only runs when explicitly enabled.

import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function npmInvocation() {
  if (process.platform === 'win32') {
    const npmCli = join(
      dirname(process.execPath),
      'node_modules',
      'npm',
      'bin',
      'npm-cli.js',
    );
    return { bin: process.execPath, args: [npmCli] };
  }
  return { bin: 'npm', args: [] };
}

/** Does `version` carry a valid semver prerelease component (e.g. 0.1.0-beta.1)? */
export function isPrereleaseVersion(version) {
  if (typeof version !== 'string') return false;
  const match = SEMVER_RE.exec(version);
  return Boolean(match?.[4]);
}

/** Validate strict semver (stable `x.y.z` or prerelease `x.y.z-tag`). */
export function assertValidSemver(version) {
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    throw new Error(`refusing version '${version}': not a valid semver string`);
  }
  return version;
}

/**
 * Derive npm dist-tag from semver:
 * - stable (`0.1.0`) -> `latest`
 * - prerelease (`0.1.0-beta.1`) -> `beta` (never `latest`)
 */
export function deriveDistTag(version) {
  assertValidSemver(version);
  return isPrereleaseVersion(version) ? 'beta' : 'latest';
}

/** Versions on npm are immutable — never republish. */
export function assertVersionNotPublished(version, exists) {
  if (exists) {
    throw new Error(
      `refusing to publish '${version}': already exists on npm (versions are immutable)`,
    );
  }
  return version;
}

/** The release workflow only runs for the piperland/async source repository. */
export function assertRepositoryUrl(repository) {
  const expected = 'piperland/async';
  if (repository !== expected) {
    throw new Error(
      `refusing release from '${repository}' (expected ${expected})`,
    );
  }
  return repository;
}

/** Query the live npm registry for `@piperland/async@version`. */
export async function versionExistsOnRegistry(version) {
    const { bin, args } = npmInvocation();
    const { stdout } = await run(bin, [
      ...args,
      'view',
      '@piperland/async',
      'versions',
      '--json',
    ]);
    const parsed = JSON.parse(stdout);
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
      throw new Error('unexpected npm registry versions response');
    }
    return parsed.includes(version);
}

export async function main(argv) {
  const noRegistry = argv.includes('--no-registry');
  const printTag = argv.includes('--print-tag');
  const positionals = argv.filter(
    (a) => a !== '--no-registry' && a !== '--print-tag',
  );
  const [maybeVersion, repository] = positionals;
  let version = maybeVersion;
  if (!version) {
    const { readFileSync } = await import('node:fs');
    version = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ).version;
  }
  assertValidSemver(version);
  if (repository) assertRepositoryUrl(repository);
  const tag = deriveDistTag(version);
  if (!noRegistry && (await versionExistsOnRegistry(version))) {
    assertVersionNotPublished(version, true);
  }
  if (printTag) {
    console.log(tag);
  } else {
    const where = repository ? ` repo=${repository}` : '';
    console.log(`release guard OK: version=${version} tag=${tag}${where}`);
  }
  return { version, tag };
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`release guard FAILED: ${e.message}`);
    process.exit(1);
  });
}
