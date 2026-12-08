import { realpathSync } from 'node:fs';
import { fetchNpmPackage, type NpmPackage, type NpmPackageFetcher, type NpmRelease } from '../connectors/npm-registry.js';
import { CLI_VERSIONS, cliVersionState, compareVersions, isPlainVersion, type CliFloor, type CliVersions } from './agent-cli-versions.js';
import type { AgentCliId, AgentCliReport, AgentCliStatus } from './agent-clis.js';

/**
 * The agent's CLIs aren't held back by the owner's npm rule, `min-release-age=14`, which applies to every other package: the
 * owner decided on November 25, 2026 that Claude Code, Codex, and Grok Build should be offered as soon as they're released.
 * So Connections offers the newest, and an npm command gets past the rule for that one install.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
/** Check again asks npm at most this often for one package. Codex's document is about 20 MB. */
const RECHECK_MS = 10 * 60 * 1000;
const FIRST_CHECK_MS = 60 * 1000;

export const CLI_PACKAGES: Readonly<Record<AgentCliId, NpmPackage>> = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex', grok: '@xai-official/grok' };

export type InstalledBy = 'npm' | 'native' | 'homebrew';

/** How a CLI was installed, from where its program really is. Anything the app doesn't recognize is null, and gets no command. */
export function installedBy(id: AgentCliId, path: string | null | undefined): { by: InstalledBy; cask?: string } | null {
  if (!path) return null;
  let real = path;
  try { real = realpathSync(path); } catch { /* A path that's gone is read as written. */ }
  const where = real.replace(/\\/g, '/');
  const cask = /\/Caskroom\/([a-z0-9][a-z0-9@._+-]{0,63})\//i.exec(where)?.[1];
  if (cask) return { by: 'homebrew', cask };
  if (where.includes(`/node_modules/${CLI_PACKAGES[id]}/`)) return { by: 'npm' };
  const native = id === 'claude' ? /\/claude\/versions\/[^/]+$/.test(where)
    : id === 'codex' ? where.includes('/packages/standalone/')
      : /\/downloads\/grok-[^/]+$/.test(where);
  return native ? { by: 'native' } : null;
}

/**
 * The command a person runs to install `version`, or null when the app can't name one. Homebrew installs its own newest,
 * whatever version is asked for, so its command names none, and `pinned` says so.
 */
export function updateCommand(id: AgentCliId, install: { by: InstalledBy; cask?: string } | null, version: string): { command: string; pinned: boolean } | null {
  if (!install || !isPlainVersion(version)) return null;
  if (install.by === 'npm') return { command: `npm install -g --min-release-age=0 ${CLI_PACKAGES[id]}@${version}`, pinned: true };
  if (install.by === 'homebrew') return install.cask ? { command: `brew upgrade --cask ${install.cask}`, pinned: false } : null;
  if (id === 'claude') return { command: `claude install ${version}`, pinned: true };
  if (id === 'grok') return { command: `grok update --version ${version}`, pinned: true };
  return null;
}

export interface CliRelease { version: string; publishedAt: string; reviewed: boolean }
export interface CliReleases {
  checkedAt: string | null;
  /** Why the last check didn't work, in the app's words. Releases from an earlier check are still shown. */
  problem: string | null;
  /** The newest release. Kept for clients made when releases waited 14 days, and now the same as `newest`. */
  allowed: CliRelease | null;
  /** The newest release. `allowedFrom` is always null, since nothing waits. */
  newest: (CliRelease & { allowedFrom: string | null }) | null;
  /** What to install, when a release is newer than the installed one. */
  update: { version: string; reviewed: boolean; command: string | null; pinned: boolean } | null;
}

export interface AgentCliUpkeep extends AgentCliStatus {
  installedBy: InstalledBy | null;
  reviewed: boolean;
  checked: boolean;
  broken: CliFloor | null;
  releases: CliReleases | null;
}
export interface AgentCliUpkeepReport extends Omit<AgentCliReport, 'items'> { items: AgentCliUpkeep[] }

interface Entry { etag: string | null; releases: NpmRelease[]; checkedAt: number | null; problem: string | null }

/** The newest of these by release number, then by date. */
function newestOf(releases: readonly NpmRelease[]): NpmRelease | null {
  let best: NpmRelease | null = null;
  for (const release of releases) {
    const order = best ? compareVersions(release.version, best.version) : 1;
    if (order !== null && (order > 0 || (order === 0 && best && release.publishedAt > best.publishedAt))) best = release;
  }
  return best;
}

/**
 * Which releases of each installed CLI exist, from npm's public registry, and what Connections offers from them. It reads
 * only, keeps what it learns in memory, and never installs anything: the person runs the command it shows, as the owner
 * decided on November 25, 2026. It asks once a day where the app's schedule runs, and when a person clicks Check again.
 */
export class AgentCliReleases {
  private readonly fetchPackage: NpmPackageFetcher;
  private readonly now: () => number;
  private readonly recheckMs: number;
  private readonly table: Readonly<Record<AgentCliId, CliVersions>>;
  private readonly entries = new Map<AgentCliId, Entry>();
  private queue: Promise<void> = Promise.resolve();

  constructor(options: { fetchPackage?: NpmPackageFetcher; now?: () => number; recheckMs?: number; table?: Readonly<Record<AgentCliId, CliVersions>> } = {}) {
    this.fetchPackage = options.fetchPackage ?? fetchNpmPackage;
    this.now = options.now ?? Date.now;
    this.recheckMs = options.recheckMs ?? RECHECK_MS;
    this.table = options.table ?? CLI_VERSIONS;
  }

  /**
   * Asks npm about each of these CLIs that wasn't asked about lately. Checks run one after another, so a second click waits
   * for the first and then finds nothing left to ask. Never throws: a failure is kept as that CLI's problem.
   */
  check(ids: readonly AgentCliId[], signal: AbortSignal = new AbortController().signal): Promise<void> {
    this.queue = this.queue.then(() => this.run(ids, signal));
    return this.queue;
  }

  private async run(ids: readonly AgentCliId[], signal: AbortSignal): Promise<void> {
    for (const id of new Set(ids)) {
      if (signal.aborted) return;
      const entry = this.entries.get(id) ?? { etag: null, releases: [], checkedAt: null, problem: null };
      if (entry.checkedAt !== null && this.now() - entry.checkedAt < this.recheckMs) continue;
      try {
        const answer = await this.fetchPackage(CLI_PACKAGES[id], entry.releases.length ? entry.etag : null, signal);
        this.entries.set(id, answer.unchanged ? { ...entry, checkedAt: this.now(), problem: null } : { etag: answer.etag, releases: answer.releases, checkedAt: this.now(), problem: null });
      } catch {
        this.entries.set(id, { ...entry, checkedAt: this.now(), problem: "Couldn't read npm's list of releases just now." });
      }
    }
  }

  /** What Connections shows about one CLI's releases, or null before its first check. */
  describe(item: Pick<AgentCliStatus, 'id' | 'installed' | 'version' | 'path'>): CliReleases | null {
    const entry = this.entries.get(item.id);
    if (!item.installed || !entry || entry.checkedAt === null) return null;
    const known = this.table[item.id]?.versions ?? {};
    const reviewed = (version: string) => Boolean(known[version]?.reviewed);
    const newest = newestOf(entry.releases);
    const installed = item.version ?? null;
    const newer = (version: string) => installed !== null && (compareVersions(version, installed) ?? 0) > 0;
    // The newest release that has been reviewed, and only failing that the newest of all.
    const target = newestOf(entry.releases.filter(release => reviewed(release.version) && newer(release.version))) ?? (newest && newer(newest.version) ? newest : null);
    const command = target ? updateCommand(item.id, installedBy(item.id, item.path), target.version) : null;
    return {
      checkedAt: new Date(entry.checkedAt).toISOString(),
      problem: entry.problem,
      allowed: newest ? { ...newest, reviewed: reviewed(newest.version) } : null,
      newest: newest ? { ...newest, reviewed: reviewed(newest.version), allowedFrom: null } : null,
      update: target ? { version: target.version, reviewed: reviewed(target.version), command: command?.command ?? null, pinned: command?.pinned ?? false } : null,
    };
  }

  /** Checks a minute after the server starts and then once a day. Only a server that runs the app's schedule starts this. */
  startDaily(installed: () => Promise<readonly AgentCliId[]>): () => void {
    const controller = new AbortController();
    let timer: NodeJS.Timeout;
    const tick = (delay: number) => {
      timer = setTimeout(() => {
        void installed().then(ids => this.check(ids, controller.signal), () => undefined).finally(() => { if (!controller.signal.aborted) tick(DAY_MS); });
      }, delay);
      timer.unref();
    };
    tick(FIRST_CHECK_MS);
    return () => { controller.abort(); clearTimeout(timer); };
  }
}

/** The CLIs a report found installed, which are the only ones whose releases are read. */
export const installedClis = (report: AgentCliReport): AgentCliId[] => report.items.filter(item => item.installed).map(item => item.id);

/** A detection report with what the app knows about each installed version, its install method, and its releases. */
export function withUpkeep(report: AgentCliReport, releases?: Pick<AgentCliReleases, 'describe'>, table: Readonly<Record<AgentCliId, CliVersions>> = CLI_VERSIONS): AgentCliUpkeepReport {
  return {
    ...report,
    items: report.items.map(item => {
      const state = cliVersionState(item.id, item.version, table);
      return { ...item, installedBy: item.installed ? installedBy(item.id, item.path)?.by ?? null : null, ...state, releases: releases?.describe(item) ?? null };
    }),
  };
}
