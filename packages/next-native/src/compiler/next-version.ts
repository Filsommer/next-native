// The Next versions this next-native supports: the current minor and the one before.
// The only place that says so: init / link / check / create's advice, build's stop, dev's and doctor's warnings read it,
// and cli/test/next-version.test.ts checks package.json's peerDependency, the docs' numbers and the code's markers
// against it. Moving the window (a new minor's track): edit the two constants, delete the oldest minor's code
// (`git grep NEXT-16.4-ONLY`), run that test.

/** The oldest supported release (16.4.5: earlier ones have security advisories, GHSA-mfr8-8qww-v76h and six more). */
export const NEXT_MIN = '16.4.5';
/** The newest release verified of each supported minor, oldest minor first. */
export const NEXT_VERIFIED = ['16.4.6', '16.5.0'];

const numbers = (v: string) => v.split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
const newest = NEXT_VERIFIED[NEXT_VERIFIED.length - 1];
const [major, minor] = numbers(newest);

/** package.json's peerDependency: `>=16.4.5 <16.6`. */
export const NEXT_RANGE = `>=${NEXT_MIN} <${major}.${minor + 1}`;
/** What to install: patches of the newest supported minor, not the next minor (`^` would install it). */
export const NEXT_INSTALL = `~${newest}`;
/**
 * For Next's codemod, `upgrade 16.5`: it installs the highest release `npm view next@<this>` lists, so 16.5's newest patch
 * and never 16.6 (`latest` one day is). Not NEXT_INSTALL: zsh expands an unquoted `~16.5.0`.
 */
export const NEXT_NEWEST_MINOR = `${major}.${minor}`;
/** "16.4 and 16.5" */
export const NEXT_MINORS = NEXT_VERIFIED.map((v) => numbers(v).slice(0, 2).join('.')).join(' and ');

/**
 * Where a Next version lies, as npm reads NEXT_RANGE: a prerelease is never inside (16.5.1-canary.3 is cut from the next
 * minor's branch; 16.6.0-canary.1 is above, 16.4.0-canary.12 below).
 */
export function nextSupport(version: string): 'ok' | 'below' | 'above' | 'prerelease' {
  const v = numbers(version), min = numbers(NEXT_MIN);
  const i = min.findIndex((n, k) => (v[k] ?? 0) !== n);
  if (i >= 0 && (v[i] ?? 0) < min[i]) return 'below';
  if (v[0] > major || (v[0] === major && (v[1] ?? 0) > minor)) return 'above';
  return version.split('+')[0].includes('-') ? 'prerelease' : 'ok';
}

/** "16.5" of "16.5.2" (and of "16.6.0-canary.1"); null when it names no major and minor. */
export function nextMinor(version: string): string | null {
  const m = /^(\d+)\.(\d+)(?:[.\-+]|$)/.exec(version.trim());
  return m ? `${+m[1]}.${+m[2]}` : null;
}

/**
 * The Next releases a binary built now reads (a release bundle's embedded manifest, `nextSupported`): the supported minors
 * (patches inside them are fine) and, when its own deployment is outside them (`--allow-unsupported-next`), that one too:
 * its minor, or the exact version of a prerelease (a canary is cut from the next minor's branch, so only that build).
 */
export function binaryNext(own: string | null): string[] {
  const minors = NEXT_VERIFIED.map((v) => nextMinor(v)!);
  if (!own || readsNext(minors, own)) return minors;
  return [...minors, own.includes('-') ? own : nextMinor(own) ?? own];
}

/**
 * Whether a binary that reads `supported` (its embedded manifest's `nextSupported`) adopts a deployment built with Next
 * `version` (the twins: Swift `NNRuntime.readsNext`, Kotlin `NNABI.readsNext`). Not known on either side (a binary or a
 * deployment from before this check, a deployment whose Next did not resolve): yes. A prerelease only when listed
 * exactly; a release when its minor is listed.
 */
export function readsNext(supported: readonly string[] | null | undefined, version: string | null | undefined): boolean {
  if (!supported || !version) return true;
  if (supported.includes(version)) return true;
  if (version.split('+')[0].includes('-')) return false;
  const minor = nextMinor(version);
  return minor === null || supported.includes(minor);
}

/** "16.4 and 16.5", "16.4, 16.5 and 16.6.0-canary.1" */
export const nextList = (supported: readonly string[]) =>
  supported.length > 1 ? `${supported.slice(0, -1).join(', ')} and ${supported[supported.length - 1]}` : supported.join('');
