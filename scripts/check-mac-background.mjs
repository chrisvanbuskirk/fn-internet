#!/usr/bin/env node
// Turns the background server on in a real copy of the app, on a Mac that has none, and checks that macOS runs it: without
// the app, again after a crash, and not again once it's asked to stop. Then it opens the app, which has to join that server,
// and quits it, which has to leave the server running.
// It puts the app in /Applications and makes a library, so it runs only on GitHub's own Macs, and only where neither exists.
// node scripts/check-mac-background.mjs "src-tauri/target/release/bundle/macos/fn internet.app"
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const NAME = 'fn internet';
const ID = 'com.fninternet.desktop';
const SERVICE = `gui/${process.getuid?.()}/${ID}.server`;
const installed = `/Applications/${NAME}.app`;
const support = join(homedir(), 'Library', 'Application Support');
const files = join(support, ID);
const library = join(support, NAME);
const log = join(homedir(), 'Library', 'Logs', ID, 'server.log');
const program = part => join(installed, 'Contents', 'MacOS', part);

const refuse = why => { console.error(why); process.exit(2); };
const built = process.argv[2] ? resolve(process.argv[2]) : refuse('Say which built app to check.');
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') refuse('This installs the app and makes a library, so it runs only on GitHub\'s Macs.');
for (const path of [installed, files, library]) if (existsSync(path)) refuse(`${path} is already there, and this leaves other people's things alone.`);

const fail = message => { throw new Error(message); };
const say = message => console.log(`✓ ${message}`);
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

/** What the app itself says and does about the service, with no window. */
const service = asked => ask(asked).state;
function ask(asked) {
  const { stdout } = spawnSync(program('fn-internet'), ['--background-server', asked], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 30_000 });
  const answer = JSON.parse(stdout || '{}');
  if (!answer.ok) fail(`"${asked}" didn't work: ${stdout}`);
  return answer;
}

/** macOS's own log of the last few minutes. */
const macSaid = about => (spawnSync('/usr/bin/log', ['show', '--style', 'compact', '--last', '8m', '--predicate', about], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '')
  .split('\n').filter(line => /^\d/.test(line)).map(line => line.slice(0, 500));

/** Every server there is, and what started it: launchd is 1. */
const servers = () => run('/bin/ps', ['-axo', 'pid=,ppid=,comm=']).split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
  .filter(found => found && basename(found[3]) === 'fn-internet-server').map(found => ({ pid: Number(found[1]), parent: Number(found[2]) }));
/** The feed reader is the same program, started by the server. */
const top = () => { const all = servers(); return all.filter(one => !all.some(other => other.pid === one.parent)); };
const apps = () => spawnSync('/usr/bin/pgrep', ['-x', 'fn-internet'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);

async function until(what, seconds, look) {
  const start = Date.now();
  for (;;) {
    const found = await look();
    if (found) return { found, took: Math.round((Date.now() - start) / 100) / 10 };
    if (Date.now() - start > seconds * 1000) fail(`After ${seconds} seconds, still not so: ${what}.`);
    await sleep(200);
  }
}

/** The first line the server says on the app's socket, or null if nobody answers. */
const hello = then => new Promise(done => {
  const socket = connect(join(files, 'server.sock'));
  const end = answer => { clearTimeout(timer); socket.destroy(); done(answer); };
  const timer = setTimeout(end, 3000, null);
  socket.once('error', () => end(null));
  createInterface({ input: socket }).on('error', () => {}).once('line', line => { if (then) socket.write(then, () => end(JSON.parse(line))); else end(JSON.parse(line)); });
});
const answers = async () => (await hello())?.event === 'hello' && (await fetch('http://127.0.0.1:4317/api/v1/server').catch(() => null))?.ok === true;
const byItself = async ({ not } = {}) => { const all = top(); return all.length === 1 && all[0].parent === 1 && all[0].pid !== not && await answers() && all[0].pid; };
const openApp = async () => { run('/usr/bin/open', [installed]); await until('the app is open', 30, () => apps().length === 1); };
const quitApp = async () => { run('/usr/bin/osascript', ['-e', `tell application "${NAME}" to quit`]); await until('the app has quit', 20, () => apps().length === 0); };

let failed = true;
let stuck = false;
try {
  run('/usr/bin/ditto', [built, installed]);
  // An unsigned copy can't be registered. This is a signature with no name in it, inside out.
  for (const path of [program('fn-internet-server'), installed]) run('/usr/bin/codesign', ['--force', '--sign', '-', path]);
  if (service('status') !== 'off') fail('A new copy should have it off.');
  if (top().length) fail('Something already runs a server here.');
  say('Off until it\'s turned on');

  if (service('on') !== 'on') fail('macOS didn\'t turn it on.');
  // For a minute or two at a time, macOS can't start any service that's new to it. The app keeps at it, and so does this.
  for (let tries = 0; await sleep(2000), ask('status').stuck; tries++) {
    if (tries === 12) fail('macOS never started it.');
    console.log('macOS can\'t start it yet. Off and on again…');
    await sleep(20_000);
    service('off');
    await sleep(1000);
    if (service('on') !== 'on') fail('macOS didn\'t turn it on again.');
  }
  const { found: first, took } = await until('the server runs by itself', 60, byItself);
  if (service('on') !== 'on') fail('Turning it on twice should change nothing.');
  say(`Turned on, macOS starts it and it answers (${took} s)`);

  await sleep(6000);
  process.kill(first, 'SIGKILL');
  const killed = await until('macOS started another server', 40, () => byItself({ not: first }));
  say(`Killed, it comes back (${killed.took} s)`);

  // The one way the system can't even start it that can be made to happen: there's nothing there to start.
  const server = program('fn-internet-server');
  renameSync(server, `${server}-away`);
  process.kill(killed.found, 'SIGKILL');
  await until('the app says macOS can\'t start it', 20, () => ask('status').stuck);
  renameSync(`${server}-away`, server);
  await until('it starts now there\'s something to start', 40, byItself);
  if (ask('status').stuck) fail('It runs, so it isn\'t stuck.');
  say('The app can tell when macOS can\'t start it');

  await hello('{"do":"stop"}\n');
  await until('the server has stopped', 20, () => top().length === 0);
  await sleep(12_000);
  if (top().length) fail('It was asked to stop, and macOS started it again.');
  if (service('status') !== 'on') fail('Stopping it shouldn\'t turn it off.');
  say('Asked to stop, it stays stopped');

  await openApp();
  const joined = await until('opening the app starts it again', 60, byItself);
  await sleep(5000);
  if (await byItself() !== joined.found) fail(`The app should use the server macOS runs, and there are: ${JSON.stringify(top())}`);
  say(`Opening the app starts it, and the app has none of its own (${joined.took} s)`);

  await quitApp();
  await sleep(3000);
  if (await byItself() !== joined.found) fail('Quitting the app should leave the server as it is.');
  say('Quitting the app leaves it running');

  await openApp();
  await sleep(5000);
  if (await byItself() !== joined.found) fail(`The app should have joined the running server, and there are: ${JSON.stringify(top())}`);
  for (const pid of apps()) process.kill(pid, 'SIGKILL');
  await until('the app is gone', 10, () => apps().length === 0);
  await sleep(3000);
  if (await byItself() !== joined.found) fail('Killing the app should leave the server as it is.');
  say('Killing the app leaves it running');

  if (service('off') !== 'off') fail('macOS didn\'t turn it off.');
  await until('the server has ended', 20, async () => top().length === 0 && await hello() === null);
  say('Turned off, it ends');

  await openApp();
  await until('the app runs a server of its own', 60, async () => { const all = top(); return all.length === 1 && all[0].parent === apps()[0] && (await fetch('http://127.0.0.1:4317/api/v1/server').catch(() => null))?.ok; });
  if (service('on') !== 'on') fail('macOS didn\'t turn it on again.');
  // It finds the library in use, says so, and ends. The app is told nothing, because nobody asked it.
  await until('the second server gave up', 40, () => { const last = JSON.parse(readFileSync(join(files, 'server-status.json'), 'utf8')); return last.state === 'failed' && last.error?.code === 'library_in_use'; });
  await quitApp();
  const handed = await until('the background server took over', 60, byItself);
  say(`An app with a server of its own hands over when it quits (${handed.took} s)`);
  failed = false;
} finally {
  if (failed) {
    // Only for this one fault, which macOS names in its own log: a service in its records without the app it belongs to.
    try { stuck = ask('status').stuck && macSaid(`process == "backgroundtaskmanagementd" AND eventMessage CONTAINS "fullPath is nil" AND eventMessage CONTAINS "${ID}"`).length > 0; } catch { /* The app isn't there to ask. */ }
    console.error('Servers:', JSON.stringify(top()), 'Apps:', JSON.stringify(apps()));
    console.error(spawnSync('/bin/launchctl', ['print', SERVICE], { encoding: 'utf8' }).stdout.split('\n').filter(line => /state =|pid =|last exit|runs =|spawn|error/.test(line)).join('\n'));
    console.error(macSaid(`eventMessage CONTAINS "${ID}" OR eventMessage CONTAINS "fn-internet-server"`).filter(line => / (launchd|xpcproxy|smd|amfid|kernel|syspolicyd|backgroundtaskmanagementd)\[/.test(line) && !/target\/release|effectiveItem|itemWithAppURL/.test(line)).slice(-60).join('\n'));
    for (const path of [log, join(files, 'server-status.json')]) try { console.error(`${path}:\n${readFileSync(path, 'utf8').slice(-3000)}`); } catch { /* It never got that far. */ }
  }
  // Everything here was made by this script: none of it was there when it started.
  for (const pid of apps()) process.kill(pid, 'SIGKILL');
  try { service('off'); } catch (error) { console.error(error.message); }
  await sleep(2000);
  for (const path of [installed, files, library]) rmSync(path, { recursive: true, force: true });
  if (stuck) {
    // Nothing in this repository can put that right.
    console.log('::warning title=Background server not checked::macOS couldn\'t start any new service on this runner, so the rest went unchecked.');
    process.exit(0);
  }
}
