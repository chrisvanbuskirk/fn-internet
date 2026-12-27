import type { AgentCliId } from './agent-clis.js';

/**
 * One version of a CLI the app has looked at. `reviewed` is the day it passed the review that makes no model request, and
 * every change it found was decided in a merged PR. `checked` is the day the owner's real-model check passed too, which is
 * what the runtimes' "untested version" warning goes by. See docs/cli-upkeep-plan.html#reviewing.
 */
export interface CliVersionRecord { reviewed: string; checked?: string }

/** Versions below `below` are known not to work with this app. `reason` is a whole sentence saying why. */
export interface CliFloor { below: string; reason: string }

export interface CliVersions { floor: CliFloor | null; versions: Readonly<Record<string, CliVersionRecord>> }

/**
 * What this release of the app knows about each CLI's versions. It changes only in a PR, so nothing at run time, a model
 * included, can mark a version reviewed or move a floor. A floor goes in only when a version is known not to work, in a
 * review PR that says why, so each CLI starts with none. The owner decided this on November 25, 2026.
 */
export const CLI_VERSIONS: Readonly<Record<AgentCliId, CliVersions>> = {
  claude: {
    floor: null,
    versions: {
      // Verified live with scripts/check-real-claude.mjs (session-start isolation, citations, atOnce undo, removal card, abort cleanup).
      '2.1.354': { reviewed: '2026-12-22', checked: '2026-12-22' },
    },
  },
  codex: {
    floor: null,
    versions: {
      // The version the runtime was built and reviewed against, its features and settings checked in the agent plan.
      '0.162.1': { reviewed: '2026-11-02' },
      // Each turns on features the app hadn't reviewed. PR 198 turns all 19 off, and with them off both pass the start check.
      '0.167.1': { reviewed: '2026-11-25' },
      '0.172.0': { reviewed: '2026-11-25' },
      // Reviewed 18 new 0.179.0 flags (12 explicitly off, 6 non-configurable internal/TUI flags reviewed) and verified live with scripts/check-real-codex.mjs.
      '0.179.0': { reviewed: '2026-12-22', checked: '2026-12-22' },
      // Reviewed 0.180.0: incremental_tools_legacy_gcp removed (fatal on -c); statsig_gates and incremental_exec_tools explicitly off.
      '0.180.0': { reviewed: '2026-12-26' },
    },
  },
  grok: { floor: null, versions: {} },
};

const PLAIN = /^(\d{1,6})\.(\d{1,6})\.(\d{1,9})$/;
const LEADING = /^(\d{1,6})\.(\d{1,6})\.(\d{1,9})/;

/** A release number with nothing after it, such as 0.167.2, and not 0.168.0-alpha.1. */
export const isPlainVersion = (value: unknown): value is string => typeof value === 'string' && PLAIN.test(value);

function parts(value: string, pattern: RegExp): [number, number, number] | null {
  const match = pattern.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Orders two release numbers by their first three parts. Null when either has none. */
export function compareVersions(a: string, b: string): number | null {
  const left = parts(a, LEADING);
  const right = parts(b, LEADING);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index]! - right[index]!;
  return 0;
}

export interface CliVersionState { reviewed: boolean; checked: boolean; broken: CliFloor | null }

/** What the app knows about one installed version. A version it can't read is unreviewed, and never below a floor. */
export function cliVersionState(id: AgentCliId, version: string | null | undefined, table: Readonly<Record<AgentCliId, CliVersions>> = CLI_VERSIONS): CliVersionState {
  const known = table[id];
  const record = version ? known?.versions[version] : undefined;
  const floor = known?.floor ?? null;
  const below = floor && version ? compareVersions(version, floor.below) : null;
  return { reviewed: Boolean(record?.reviewed), checked: Boolean(record?.checked), broken: below !== null && below < 0 ? floor : null };
}

/** The one refusal for a version below its floor, which names the version to install. */
export function brokenVersionProblem(name: string, version: string, floor: CliFloor): string {
  return `${name} ${version} doesn't work with this version of fn internet. ${floor.reason} Update ${name} to ${floor.below} or newer, as Settings → Agent shows, then check again.`;
}
