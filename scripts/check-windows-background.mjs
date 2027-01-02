#!/usr/bin/env node
// Installs the app on a Windows computer that has none, turns the background server on, and checks that Windows runs it:
// without the app, again after a crash, and not again once it's asked to stop. Then that opening, quitting, and killing the
// app leave it alone, that a new version put in its place brings it back, and that taking the app away takes it too.
// It installs the app and makes a library, so it runs only on GitHub's own computers, and only where neither exists.
// node scripts/check-windows-background.mjs "src-tauri/target/release/bundle/nsis/fn internet_0.4.0_x64-setup.exe"
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const ID = 'com.fninternet.desktop';
const refuse = why => { console.error(why); process.exit(2); };
const installer = process.argv[2] ? resolve(process.argv[2]) : refuse('Say which installer to check.');
if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true') refuse('This installs the app and makes a library, so it runs only on GitHub\'s Windows computers.');
const { APPDATA, LOCALAPPDATA } = process.env;
/** The program, and the library beside it. */
const folder = join(LOCALAPPDATA, 'fn internet');
const files = join(APPDATA, ID);
const logs = join(LOCALAPPDATA, ID);
const program = join(folder, 'fn-internet.exe');
for (const path of [folder, files, logs]) if (existsSync(path)) refuse(`${path} is already there, and this leaves other people's things alone.`);

const fail = message => { throw new Error(message); };
const say = message => console.log(`✓ ${message}`);

/** What the app itself says and does about the service, with no window. */
const service = asked => ask(asked).state;
function ask(asked) {
  const { stdout, status } = spawnSync(program, ['--background-server', asked], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 60_000 });
  const answer = JSON.parse(stdout || '{}');
  if (!answer.ok || status !== 0) fail(`"${asked}" didn't work (${status}): ${stdout}`);
  return answer;
}

const powershell = command => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
function programs() {
  const said = powershell('ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter "Name like \'fn-internet%\'" | Select-Object Name,ProcessId,ParentProcessId,CommandLine)');
  const all = JSON.parse(said || '[]').map(one => ({ pid: one.ProcessId, parent: one.ParentProcessId, server: one.Name === 'fn-internet-server.exe', line: one.CommandLine ?? '' }));
  return {
    // The feed reader is the same program, started by the server.
    servers: all.filter(one => one.server && !all.some(other => other.server && other.pid === one.parent)),
    keepers: all.filter(one => !one.server && one.line.includes('--background-server run')),
    apps: all.filter(one => !one.server && !one.line.includes('--background-server')),
  };
}
const tasks = () => JSON.parse(powershell('ConvertTo-Json -Compress @(Get-ScheduledTask -TaskName "fn internet server*" -ErrorAction SilentlyContinue | ForEach-Object { @{ name = $_.TaskName; state = "$($_.State)"; trigger = $_.Triggers[0].CimClass.CimClassName; who = $_.Triggers[0].UserId; rights = "$($_.Principal.RunLevel)"; limit = $_.Settings.ExecutionTimeLimit } })') || '[]');
const end = (pid, ...more) => spawnSync('taskkill.exe', ['/PID', String(pid), ...more], { encoding: 'utf8' });

async function until(what, seconds, look) {
  const start = Date.now();
  for (;;) {
    const found = await look();
    if (found) return { found, took: Math.round((Date.now() - start) / 100) / 10 };
    if (Date.now() - start > seconds * 1000) fail(`After ${seconds} seconds, still not so: ${what}.`);
    await sleep(200);
  }
}

/** The first line the server says to the app, or null if nobody answers at the door. */
const hello = then => new Promise(done => {
  let door;
  try { door = JSON.parse(readFileSync(join(files, 'server-door.json'), 'utf8')); } catch { done(null); return; }
  const socket = connect(door.port, '127.0.0.1');
  const finish = answer => { clearTimeout(timer); socket.destroy(); done(answer); };
  const timer = setTimeout(finish, 3000, null);
  socket.once('error', () => finish(null));
  socket.write(`${door.ask}\n`);
  let let_in = false;
  createInterface({ input: socket }).on('error', () => {}).on('line', line => {
    if (!let_in) { if (line === door.answer) let_in = true; else finish(null); return; }
    if (then) socket.write(then, () => finish(JSON.parse(line))); else finish(JSON.parse(line));
  });
});
const serves = async () => (await fetch('http://127.0.0.1:4317/api/v1/server').catch(() => null))?.ok === true;
const byItself = async ({ not } = {}) => {
  const { servers: [server, ...more], keepers } = programs();
  return server && !more.length && keepers.length === 1 && server.parent === keepers[0].pid && server.pid !== not && (await hello())?.event === 'hello' && await serves() && server.pid;
};
const nobody = () => { const { servers, keepers } = programs(); return servers.length === 0 && keepers.length === 0; };
const openApp = async () => {
  spawn(program, [], { detached: true, stdio: 'ignore' }).unref();
  return (await until('the app is open', 30, () => programs().apps[0]?.pid)).found;
};
/** Closes the window, which is what quits an app that's set not to stay in the tray. */
const quitApp = async pid => { await until('the app has quit', 30, () => { end(pid); return programs().apps.length === 0; }); };
const install = () => { execFileSync(installer, ['/S'], { stdio: 'inherit', timeout: 120_000 }); if (!existsSync(program)) fail('The installer put nothing there.'); };

let failed = true;
try {
  install();
  if (service('status') !== 'off' || tasks().length) fail('A new copy should have it off.');
  if (service('start') !== 'off' || !nobody()) fail('Something already runs a server here.');
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, 'desktop-settings.json'), JSON.stringify({ refreshEnabled: false, keepRunning: false }));
  say('Off until it\'s turned on');

  if (service('on') !== 'on') fail('Windows didn\'t turn it on.');
  const { found: first, took } = await until('the server runs by itself', 60, byItself);
  if (service('on') !== 'on') fail('Turning it on twice should change nothing.');
  const [task, ...others] = tasks();
  if (others.length || task.trigger !== 'MSFT_TaskLogonTrigger' || !task.who || task.rights !== 'Limited' || task.limit !== 'PT0S') fail(`The task isn't as it should be: ${JSON.stringify([task, ...others])}`);
  const kept = join(process.env.SystemRoot, 'System32', 'Tasks', task.name);
  const registered = statSync(kept).mtimeMs;
  say(`Turned on, Windows starts it and it answers (${took} s)`);

  end(first, '/F');
  const killed = await until('another server started', 40, () => byItself({ not: first }));
  say(`Killed, it comes back (${killed.took} s)`);

  end(programs().keepers[0].pid, '/F');
  await until('the server ended with what started it', 20, nobody);
  if (service('start') !== 'on') fail('Windows didn\'t start it again.');
  await until('it runs again', 40, byItself);
  say('It never outlives what would start it again');

  await hello('{"do":"stop"}\n');
  await until('the server has stopped', 20, nobody);
  await sleep(8_000);
  if (!nobody()) fail('It was asked to stop, and something started it again.');
  if (service('status') !== 'on') fail('Stopping it shouldn\'t turn it off.');
  say('Asked to stop, it stays stopped');

  let app = await openApp();
  const joined = await until('opening the app starts it again', 60, byItself);
  await sleep(4_000);
  if (await byItself() !== joined.found) fail(`The app should use the server Windows runs, and there are: ${JSON.stringify(programs())}`);
  say(`Opening the app starts it, and the app has none of its own (${joined.took} s)`);

  await quitApp(app);
  await sleep(2_000);
  if (await byItself() !== joined.found) fail('Quitting the app should leave the server as it is.');
  say('Quitting the app leaves it running');

  app = await openApp();
  await sleep(5_000);
  if (await byItself() !== joined.found) fail(`The app should have joined the running server, and there are: ${JSON.stringify(programs())}`);
  // As Task Manager does it: with everything the app started.
  end(app, '/T', '/F');
  await until('the app is gone', 10, () => programs().apps.length === 0);
  await sleep(2_000);
  if (await byItself() !== joined.found) fail('Killing the app should leave the server as it is.');
  if (statSync(kept).mtimeMs !== registered) fail('Nothing about the task changed, and it was registered again.');
  say('Killing the app leaves it running');

  if (service('off') !== 'off') fail('Windows didn\'t turn it off.');
  if (!nobody() || await hello() !== null || tasks().length) fail('Turned off, it should have ended, and its task with it.');
  const word = JSON.parse(readFileSync(join(files, 'server-status.json'), 'utf8'));
  if (word.state !== 'stopped') fail(`It should have been asked to finish, and it was: ${word.state}`);
  say('Turned off, it finishes and ends');

  app = await openApp();
  await until('the app runs a server of its own', 60, async () => { const { servers, keepers } = programs(); return servers.length === 1 && !keepers.length && servers[0].parent === app && await serves(); });
  if (service('on') !== 'on') fail('Windows didn\'t turn it on again.');
  // It finds the library in use, says so, and ends. The app is told nothing, because nobody asked it.
  await until('the second server gave up', 40, () => { const last = JSON.parse(readFileSync(join(files, 'server-status.json'), 'utf8')); return last.state === 'failed' && last.error?.code === 'library_in_use' && !programs().keepers.length; });
  await quitApp(app);
  const handed = await until('the background server took over', 60, byItself);
  say(`An app with a server of its own hands over when it quits (${handed.took} s)`);

  install();
  const again = await until('the new version\'s server runs', 60, () => byItself({ not: handed.found }));
  if (service('status') !== 'on') fail('A new version shouldn\'t turn it off.');
  say(`A new version over the last one brings it back (${again.took} s)`);

  // What the installer does when the person lets it take the last version away first.
  execFileSync(join(folder, 'uninstall.exe'), ['/S', `_?=${folder}`], { stdio: 'inherit', timeout: 120_000, windowsVerbatimArguments: true });
  if (existsSync(program) || !nobody()) fail('The last version should be gone.');
  install();
  const replaced = await until('the server runs after that', 60, byItself);
  say(`So does one that takes the last one away first (${replaced.took} s)`);

  execFileSync(join(folder, 'uninstall.exe'), ['/S'], { stdio: 'inherit', timeout: 120_000 });
  await until('the app is gone', 60, () => !existsSync(program));
  await until('its server and its task are gone', 20, () => nobody() && tasks().length === 0);
  if (!existsSync(join(folder, 'fn-internet.sqlite'))) fail('Taking the app away should leave the library.');
  say('Taking the app away takes the server and its task, and leaves the library');
  failed = false;
} finally {
  if (failed) {
    console.error('Programs:', JSON.stringify(programs()), 'Tasks:', JSON.stringify(tasks()));
    for (const path of [join(logs, 'logs', 'server.log'), join(files, 'server-status.json')]) try { console.error(`${path}:\n${readFileSync(path, 'utf8').slice(-4000)}`); } catch { /* It never got that far. */ }
    console.error(powershell('Get-WinEvent -LogName Microsoft-Windows-TaskScheduler/Operational -MaxEvents 60 -ErrorAction SilentlyContinue | Where-Object Message -match "fn internet" | ForEach-Object { "$($_.TimeCreated.ToString("HH:mm:ss")) $($_.Id) $($_.Message -replace "\\s+"," ")" }'));
  }
  // Everything here was made by this script: none of it was there when it started.
  if (existsSync(program)) try { service('off'); } catch (error) { console.error(error.message); }
  const { servers, keepers, apps } = programs();
  for (const { pid } of [...keepers, ...apps, ...servers]) end(pid, '/F');
  await sleep(1_000);
  for (const path of [folder, files, logs]) rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
