const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

interface Semver {
  numbers: [number, number, number];
  prerelease: string[];
}

function parse(version: string): Semver | undefined {
  const found = SEMVER.exec(version.trim());
  if (!found) return undefined;
  return { numbers: [Number(found[1]), Number(found[2]), Number(found[3])], prerelease: found[4] ? found[4].split(".") : [] };
}

/** Whether `candidate` is newer than `held` by semantic-version precedence: the three numbers, then a prerelease before
 * its release, then the prerelease's identifiers one by one (numbers as numbers, below words; a shorter list below the
 * longer it starts). Build metadata is ignored. False where either is not a version, so a caller offers nothing it is
 * unsure of.
 *
 * This only decides whether to offer Update to; the daemon is the authority, re-judging the version with its own
 * semver reading and refusing one that is not newer as `daemon_update_not_newer`. A difference between the two readings
 * is therefore harmless, and this one rejects nothing the daemon accepts: it is as strict as semver and reads the
 * same grammar (numbers, a prerelease, build metadata), so at worst the button is offered for a version the daemon then
 * refuses. */
export function isNewerByPrecedence(candidate: string, held: string): boolean {
  const newer = parse(candidate);
  const old = parse(held);
  if (!newer || !old) return false;
  for (let at = 0; at < 3; at++) {
    if (newer.numbers[at] !== old.numbers[at]) return newer.numbers[at] > old.numbers[at];
  }
  if (newer.prerelease.length === 0 || old.prerelease.length === 0) return newer.prerelease.length === 0 && old.prerelease.length > 0;
  const count = Math.min(newer.prerelease.length, old.prerelease.length);
  for (let at = 0; at < count; at++) {
    const [a, b] = [newer.prerelease[at], old.prerelease[at]];
    if (a === b) continue;
    const [aNumber, bNumber] = [/^\d+$/.test(a), /^\d+$/.test(b)];
    if (aNumber && bNumber) return Number(a) > Number(b);
    if (aNumber !== bNumber) return bNumber;
    return a > b;
  }
  return newer.prerelease.length > old.prerelease.length;
}
