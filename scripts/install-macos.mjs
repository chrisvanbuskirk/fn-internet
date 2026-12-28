#!/usr/bin/env node
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createConnection } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: {
  'tailscale-origin': { type: 'string' }, 'data-dir': { type: 'string' },
  node: { type: 'string' }, port: { type: 'string', default: '4317' },
  hours: { type: 'string' },
  'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
} });
if (values.help) {
  console.log('node scripts/install-macos.mjs [--tailscale-origin https://host.tailnet.ts.net:8444] [--node /absolute/path/node] [--data-dir PATH] [--port 4317] [--hours 7,12,19] [--dry-run]');
  process.exit(0);
}
if (process.platform !== 'darwin') throw new Error('This installer requires macOS.');
if (process.getuid() === 0) throw new Error('Run this as the account that owns the library, without sudo.');
if (!/^\d+$/.test(values.port) || Number(values.port) < 1 || Number(values.port) > 65535) throw new Error('Port must be between 1 and 65535.');
const hours = (values.hours ?? '7,12,19').split(',').map(value => {
  if (!/^\d{1,2}$/.test(value) || Number(value) > 23) throw new Error('Hours must be comma-separated integers from 0 to 23.');
  return Number(value);
});
if (new Set(hours).size !== hours.length) throw new Error('Refresh hours must not repeat.');
let origin;
if (values['tailscale-origin']) {
  const parsed = new URL(values['tailscale-origin']);
  if (parsed.protocol !== 'https:' || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(parsed.hostname) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('Use an exact HTTPS Tailscale origin without a path.');
  }
  origin = parsed.origin;
}
const node = values.node ?? process.execPath;
if (!isAbsolute(node)) throw new Error('--node must be an absolute executable path.');
accessSync(node, constants.X_OK);
const version = execFileSync(node, ['--version'], { encoding: 'utf8' }).trim();
if (!/^v\d+\./.test(version) || Number(version.slice(1).split('.')[0]) < 24) throw new Error('Node.js 24 or newer is required.');
const web = join(repo, 'dist', 'adapters', 'web.js');
const cli = join(repo, 'dist', 'adapters', 'cli.js');
if (!existsSync(web) || !existsSync(cli)) throw new Error('Run npm run build before installing background jobs.');
const data = resolve(values['data-dir'] ?? process.env.FN_INTERNET_DATA_DIR ?? join(homedir(), 'Library', 'Application Support', 'fn internet'));
const logs = join(homedir(), 'Library', 'Logs', 'fn internet');
const agents = join(homedir(), 'Library', 'LaunchAgents');
const domain = `gui/${process.getuid()}`;
// Jobs installed when the app was called Little Internet have other labels, so installing these would leave those
// running beside them, on the same library. They have to go first, and that's the person's to do.
const former = ['com.little-internet.web', 'com.little-internet.refresh'].filter(label => existsSync(join(agents, `${label}.plist`)));
if (former.length && !values['dry-run']) {
  throw new Error(`Jobs from when this app was called Little Internet are still installed: ${former.join(', ')}. Remove each first with: launchctl bootout ${domain}/LABEL, then delete its file in ${agents}. Then run this again.`);
}
const jobs = [
  { Label: 'com.fn-internet.web', ProgramArguments: [node, web, '--data-dir', data, '--port', values.port, '--automatic-backups', ...(origin ? ['--tailscale-origin', origin] : [])],
    KeepAlive: true, ThrottleInterval: 10, StandardOutPath: join(logs, 'web.log'), StandardErrorPath: join(logs, 'web.error.log') },
  { Label: 'com.fn-internet.refresh', ProgramArguments: [node, cli, '--data-dir', data, 'refresh'],
    // Every hour, because each source has its own schedule, and the job only collects what is due.
    StartCalendarInterval: Array.from({ length: 24 }, (_, Hour) => ({ Hour, Minute: 0 })), StandardOutPath: join(logs, 'refresh.log'), StandardErrorPath: join(logs, 'refresh.error.log') },
].map(job => ({ ...job, WorkingDirectory: repo, RunAtLoad: true, Umask: 0o077, ExitTimeOut: 60 }));

if (values['dry-run']) {
  console.log(JSON.stringify({ domain, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, jobs }, null, 2));
  process.exit(0);
}
const launch = (...args) => spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
const checkedLaunch = (...args) => {
  const result = launch(...args);
  if (result.error || result.status !== 0) throw new Error(`launchctl ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
};
// Wait for this installer-owned label to disappear after a successful bootout.
const waitForUnload = async entry => {
  for (let attempt = 0; ; attempt++) {
    const result = launch('print', `${domain}/${entry.job.Label}`);
    if (!result.error && result.status === 113) return;
    if (result.error || result.status !== 0) throw new Error(`Could not check unloading ${entry.job.Label}: ${result.error?.message ?? result.stderr.trim()}`);
    if (attempt >= 20) throw new Error(`Timed out after five seconds waiting for ${entry.job.Label} to unload.`);
    await delay(250);
  }
};
const unload = async (entry, missingOk = false) => {
  if (missingOk) {
    const result = launch('print', `${domain}/${entry.job.Label}`);
    if (!result.error && result.status === 113) return;
    if (result.error || result.status !== 0) throw new Error(`Could not check ${entry.job.Label} before restoring it: ${result.error?.message ?? result.stderr.trim()}`);
  }
  checkedLaunch('bootout', `${domain}/${entry.job.Label}`);
  await waitForUnload(entry);
};
// bootout can return before launchd has finished unregistering a job. Only retry
// bootstrap's transient I/O error while that just-unloaded service is absent.
const bootstrap = async entry => {
  for (let attempt = 0; ; attempt++) {
    const result = launch('bootstrap', domain, entry.file);
    if (!result.error && result.status === 0) return;
    const absent = entry.loaded && !result.error && result.status === 5 && attempt < 5
      ? launch('print', `${domain}/${entry.job.Label}`) : null;
    if (!absent || absent.error || absent.status !== 113) {
      throw new Error(`launchctl bootstrap failed: ${result.error?.message ?? result.stderr.trim()}`);
    }
    await delay(1000); // At most five one-second waits, then surface the failure.
  }
};
const previous = jobs.map(job => {
  const file = join(agents, `${job.Label}.plist`);
  const contents = existsSync(file) ? readFileSync(file) : null;
  if (contents) {
    const old = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
    if (old.Label !== job.Label || old.ProgramArguments?.[1] !== job.ProgramArguments[1]) throw new Error(`Refusing to replace a job from another checkout: ${file}`);
  }
  const loaded = launch('print', `${domain}/${job.Label}`).status === 0;
  if (loaded && !contents) throw new Error(`An unmanaged job already uses ${job.Label}. Stop it explicitly first.`);
  const xml = execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '-'], { input: JSON.stringify(job) });
  return { job, file, contents, loaded, xml };
});
if (!previous[0].loaded) {
  const occupied = await new Promise((resolvePort, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: Number(values.port) });
    socket.once('connect', () => { socket.destroy(); resolvePort(true); });
    socket.once('error', error => error.code === 'ECONNREFUSED' ? resolvePort(false) : reject(error));
    socket.setTimeout(1500, () => { socket.destroy(); reject(new Error('Could not check the local reader port.')); });
  });
  if (occupied) throw new Error(`Port ${values.port} is occupied. Stop the existing reader explicitly before installing.`);
}
for (const directory of [data, logs, agents]) mkdirSync(directory, { recursive: true, mode: 0o700 });
const backup = join(data, 'launchd-backups', new Date().toISOString().replaceAll(':', '-'));
if (previous.some(entry => entry.contents)) {
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  for (const entry of previous) if (entry.contents) writeFileSync(join(backup, `${entry.job.Label}.plist`), entry.contents, { mode: 0o600 });
}
const modified = [];
try {
  for (const entry of previous) {
    modified.push(entry); // A timeout after bootout still needs rollback restoration.
    if (entry.loaded) await unload(entry);
  }
  // The hours are the library's default now. Asking for them sets it, and otherwise a library that has never chosen
  // takes them. This comes before the new jobs, because each runs when it loads, and has to see them.
  execFileSync(node, [cli, '--data-dir', data, 'schedule', values.hours ? 'set' : 'seed', ...(values.hours ? ['--default'] : []), '--hours', hours.join(',')], { stdio: ['ignore', 'ignore', 'inherit'] });
  for (const entry of previous) {
    const temporary = `${entry.file}.${process.pid}.tmp`;
    writeFileSync(temporary, entry.xml, { mode: 0o600 });
    renameSync(temporary, entry.file);
    checkedLaunch('enable', `${domain}/${entry.job.Label}`);
    await bootstrap(entry);
  }
} catch (error) {
  const rollbackErrors = [];
  for (const entry of modified.reverse()) {
    try {
      await unload(entry, true);
      if (entry.contents) writeFileSync(entry.file, entry.contents, { mode: 0o600 });
      else if (existsSync(entry.file)) unlinkSync(entry.file);
      if (entry.loaded) await bootstrap(entry);
    } catch (restoreError) { rollbackErrors.push(restoreError); }
  }
  if (rollbackErrors.length) throw new AggregateError([error, ...rollbackErrors], 'Installation failed and some previous jobs could not be restored.');
  throw error;
}
console.log(JSON.stringify({ installed: jobs.map(job => job.Label), startup: 'user login', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  refreshHours: hours, refreshAtLogin: true, dataDirectory: data, logs, tailscaleOrigin: origin ?? null }, null, 2));
