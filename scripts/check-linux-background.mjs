#!/usr/bin/env node
// Installs the app on a Linux computer that has none, from its .deb and then as an AppImage, turns the background server on,
// and checks that systemd runs it: without the app, again after a crash, at login, and not again once it's asked to stop.
// Then that opening, quitting, and killing the app leave it alone, and that taking the app away leaves nothing running.
// It installs the app, makes a library, and logs its own account out and in, so it runs only on GitHub's own computers, and
// only where the app was never used.
// node scripts/check-linux-background.mjs src-tauri/target/release/bundle/{deb/*.deb,appimage/*.AppImage}
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const ID = 'com.fninternet.desktop';
const UNIT = `${ID}.server.service`;
const refuse = why => { console.error(why); process.exit(2); };
if (process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true') refuse('This installs the app and logs its account out, so it runs only on GitHub\'s Linux computers.');
const packages = process.argv.slice(2).map(path => resolve(path));
const deb = packages.find(path => path.endsWith('.deb')) ?? refuse('Say which .deb to check.');
const image = packages.find(path => path.endsWith('.AppImage')) ?? refuse('Say which AppImage to check.');

const home = homedir();
const files = join(home, '.config', ID);
const unit = join(home, '.config', 'systemd', 'user', UNIT);
const atLogin = join(home, '.config', 'systemd', 'user', 'default.target.wants', UNIT);
const library = join(home, '.local', 'share', 'fn-internet');
const logs = join(home, '.local', 'share', ID);
const installed = '/usr/bin/fn-internet';
/** With a quote, a dollar, and a percent sign, which systemd reads as more than letters. */
const folder = mkdtempSync(join(tmpdir(), 'fn internet\'s 100% $HOME-'));
for (const path of [installed, files, unit, library, logs]) if (existsSync(path)) refuse(`${path} is already there, and this leaves other people's things alone.`);

const { uid } = userInfo();
const runtime = `/run/user/${uid}`;
const env = { ...process.env, XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` };
const fail = message => { throw new Error(message); };
const say = message => console.log(`✓ ${message}`);
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000 }).trim();
const user = (...args) => run('systemctl', '--user', ...args);
const unitSays = what => user('show', `--property=${what}`, '--value', UNIT);

/** What the app itself says and does about the service, with no window. */
let program = installed;
const service = asked => {
  const { stdout, status } = spawnSync(program, ['--background-server', asked], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 60_000 });
  const answer = JSON.parse(stdout || '{}');
  if (!answer.ok || status !== 0) fail(`"${asked}" didn't work (${status}): ${stdout}`);
  return answer.state;
};

/** Every program here that's the app's, by the file it runs. */
function programs() {
  const all = readdirSync('/proc').filter(name => /^\d+$/.test(name)).flatMap(pid => {
    try {
      // A program whose file has been replaced or taken away since says so after its name.
      const name = basename(readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ''));
      if (name !== 'fn-internet' && name !== 'fn-internet-server') return [];
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      return /^State:\s+Z/m.test(status) ? [] : [{ pid: Number(pid), parent: Number(/^PPid:\s+(\d+)/m.exec(status)[1]), name }];
    } catch { return []; }
  });
  const servers = all.filter(one => one.name === 'fn-internet-server');
  return {
    // The feed reader is the same program, started by the server.
    servers: servers.filter(one => !servers.some(other => other.pid === one.parent)),
    apps: all.filter(one => one.name === 'fn-internet'),
  };
}
const end = (pid, signal) => { try { process.kill(pid, signal); } catch { /* It has ended. */ } };
/** What shows an AppImage its own files while it runs. */
const mounts = () => readFileSync('/proc/mounts', 'utf8').split('\n').filter(line => line.includes('/.mount_')).length;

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
  const finish = answer => { clearTimeout(timer); socket.destroy(); done(answer); };
  const timer = setTimeout(finish, 3000, null);
  socket.once('error', () => finish(null));
  createInterface({ input: socket }).on('error', () => {}).once('line', line => { if (then) socket.write(then, () => finish(JSON.parse(line))); else finish(JSON.parse(line)); });
});
const serves = async () => (await fetch('http://127.0.0.1:4317/api/v1/server').catch(() => null))?.ok === true;
const byItself = async ({ not } = {}) => {
  const { servers: [server, ...more] } = programs();
  return server && !more.length && server.pid !== not && String(server.pid) === unitSays('MainPID') && (await hello())?.event === 'hello' && await serves() && server.pid;
};
const nobody = () => programs().servers.length === 0;
const lastWord = () => JSON.parse(readFileSync(join(files, 'server-status.json'), 'utf8'));
const openApp = async () => {
  spawn(program, [], { detached: true, env, stdio: 'ignore' }).unref();
  return (await until('the app is open', 30, () => programs().apps[0]?.pid)).found;
};
/** Closes the window, which is what quits an app that's set not to stay in the tray. */
const quitApp = () => until('the app has quit', 30, () => { spawnSync('wmctrl', ['-c', 'fn internet'], { env }); return programs().apps.length === 0; });
const logOut = () => run('sudo', 'systemctl', 'stop', `user@${uid}.service`);
const logIn = async () => {
  run('sudo', 'systemctl', 'start', `user@${uid}.service`);
  await until('this account is logged in', 20, () => existsSync(join(runtime, 'bus')));
  // As a desktop does once it's up. Without it, what the app asks of the desktop has no screen, and it waits 25 seconds for an answer.
  run('dbus-update-activation-environment', '--systemd', 'DISPLAY');
};

async function everything(kind) {
  if (service('status') !== 'off' || existsSync(unit)) fail('A new copy should have it off.');
  if (service('off') !== 'off') fail('Turning it off when it\'s off should change nothing.');
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, 'desktop-settings.json'), JSON.stringify({ refreshEnabled: false, keepRunning: false }));
  say(`${kind}: off until it's turned on`);

  if (service('on') !== 'on') fail('systemd didn\'t turn it on.');
  const { found: first, took } = await until('the server runs by itself', 60, byItself);
  const written = statSync(unit).mtimeMs;
  if (service('on') !== 'on') fail('Turning it on twice should change nothing.');
  await sleep(1_000);
  if (await byItself() !== first) fail('Turning it on twice should leave the server running.');
  say(`Turned on, systemd starts it and it answers (${took} s)`);

  end(first, 'SIGKILL');
  const killed = await until('another server started', 40, () => byItself({ not: first }));
  say(`Killed, it comes back (${killed.took} s)`);

  await hello('{"do":"stop"}\n');
  await until('the server has stopped', 20, nobody);
  await sleep(8_000);
  if (!nobody()) fail('It was asked to stop, and something started it again.');
  if (service('status') !== 'on') fail('Stopping it shouldn\'t turn it off.');
  say('Asked to stop, it stays stopped');

  let app = await openApp();
  const joined = await until('opening the app starts it again', 60, byItself);
  await sleep(4_000);
  if (await byItself() !== joined.found) fail(`The app should use the server systemd runs, and there are: ${JSON.stringify(programs())}`);
  say(`Opening the app starts it, and the app has none of its own (${joined.took} s)`);

  await quitApp();
  await sleep(2_000);
  if (await byItself() !== joined.found) fail('Quitting the app should leave the server as it is.');
  say('Quitting the app leaves it running');

  app = await openApp();
  await sleep(5_000);
  if (await byItself() !== joined.found) fail(`The app should have joined the running server, and there are: ${JSON.stringify(programs())}`);
  end(app, 'SIGKILL');
  await until('the app is gone', 10, () => programs().apps.length === 0);
  await sleep(2_000);
  if (await byItself() !== joined.found) fail('Killing the app should leave the server as it is.');
  if (statSync(unit).mtimeMs !== written) fail('Nothing about the service changed, and it was written again.');
  say('Killing the app leaves it running');

  logOut();
  if (!nobody() || lastWord().state !== 'stopped') fail(`Logged out, it should have been asked to finish: ${JSON.stringify(lastWord())}`);
  await logIn();
  const again = await until('logging in starts it', 60, byItself);
  say(`Logging out ends it, and logging in starts it with no app (${again.took} s)`);

  end(again.found, 'SIGTERM');
  const told = await until('another server started', 40, () => byItself({ not: again.found }));
  user('stop', UNIT);
  if (!nobody() || unitSays('ActiveState') !== 'inactive') fail(`Stopped by systemd, it should have ended well: ${unitSays('ActiveState')}`);
  user('start', UNIT);
  await until('it runs again', 40, byItself);
  say(`Told to end by anything but systemd, it comes back (${told.took} s)`);

  if (service('off') !== 'off') fail('systemd didn\'t turn it off.');
  if (!nobody() || await hello() !== null || existsSync(unit) || existsSync(atLogin)) fail('Turned off, it should have ended and left nothing behind.');
  if (lastWord().state !== 'stopped') fail(`It should have been asked to finish, and it was: ${lastWord().state}`);
  say('Turned off, it finishes and ends');

  app = await openApp();
  await until('the app runs a server of its own', 60, async () => { const { servers } = programs(); return servers.length === 1 && servers[0].parent === app && await serves(); });
  if (service('on') !== 'on') fail('systemd didn\'t turn it on again.');
  // It finds the library in use, says so, and ends. The app is told nothing, because nobody asked it.
  await until('the second server gave up', 40, () => lastWord().state === 'failed' && lastWord().error?.code === 'library_in_use' && programs().servers.length === 1);
  await quitApp();
  const handed = await until('the background server took over', 60, byItself);
  say(`An app with a server of its own hands over when it quits (${handed.took} s)`);
  return handed.found;
}

let failed = true;
const display = spawn('Xvfb', [':77', '-screen', '0', '1280x900x24'], { stdio: 'ignore' });
env.DISPLAY = ':77';
let windows;
try {
  await until('there is a screen', 20, () => existsSync('/tmp/.X11-unix/X77'));
  windows = spawn('openbox', [], { env, stdio: 'ignore' });
  await logIn();

  run('sudo', 'apt-get', 'install', '-y', deb);
  const before = await everything('.deb');
  run('sudo', 'apt-get', 'install', '-y', '--reinstall', deb);
  if (await byItself() !== before) fail('A new version over the last one should leave the server running until the app is opened.');
  say('A new version over the last one leaves it running');
  run('sudo', 'apt-get', 'remove', '-y', 'fn-internet');
  if (existsSync(installed) || !nobody() || lastWord().state !== 'stopped') fail('Taking the app away should have stopped its server.');
  logOut();
  await logIn();
  await sleep(7_000);
  if (!nobody() || unitSays('ActiveState') !== 'inactive' || unitSays('ConditionResult') !== 'no') fail(`With no app there, logging in should do nothing: ${unitSays('ActiveState')}`);
  say('Taking the app away stops it, and logging in after that does nothing');
  for (const path of [unit, atLogin]) rmSync(path);
  user('daemon-reload');
  for (const path of [files, library, logs]) rmSync(path, { recursive: true });

  program = join(folder, 'fn internet.AppImage');
  const put = () => { copyFileSync(image, `${program}.new`); chmodSync(`${program}.new`, 0o755); renameSync(`${program}.new`, program); };
  put();
  await everything('AppImage');
  put();
  const last = await byItself();
  if (!last) fail('A new AppImage in place of the last one should leave the server running until the app is opened.');
  user('restart', UNIT);
  await until('the new AppImage\'s server runs', 60, () => byItself({ not: last }));
  say('A new AppImage can take its place while it runs');

  const moved = join(folder, 'moved.AppImage');
  renameSync(program, moved);
  program = moved;
  await openApp();
  await until('the service leads to where the AppImage is now', 20, () => readFileSync(unit, 'utf8').includes('moved.AppImage'));
  await quitApp();
  logOut();
  await logIn();
  await until('the moved AppImage\'s server runs', 60, byItself);
  say('Opening a moved AppImage puts its service right');
  if (service('off') !== 'off' || !nobody()) fail('systemd didn\'t turn it off.');
  await until('no AppImage is left open', 10, () => mounts() === 0);
  say('Nothing an AppImage opened is left behind');
  failed = false;
} finally {
  if (failed) {
    console.error('Programs:', JSON.stringify(programs()), 'Mounts:', mounts());
    for (const path of [unit, join(logs, 'logs', 'server.log'), join(files, 'server-status.json')]) try { console.error(`${path}:\n${readFileSync(path, 'utf8').slice(-4000)}`); } catch { /* It never got that far. */ }
    for (const args of [['systemctl', '--user', 'status', UNIT], ['journalctl', '--user', '-n', '60', '--no-pager']]) console.error(spawnSync(args[0], args.slice(1), { encoding: 'utf8', env }).stdout);
  }
  // Everything here was made by this script: none of it was there when it started.
  spawnSync('systemctl', ['--user', 'disable', '--now', UNIT], { env });
  const { servers, apps } = programs();
  for (const { pid } of [...apps, ...servers]) end(pid, 'SIGKILL');
  windows?.kill();
  display.kill();
  await sleep(1_000);
  if (existsSync(installed)) spawnSync('sudo', ['apt-get', 'remove', '-y', 'fn-internet'], { stdio: 'ignore' });
  for (const path of [unit, files, library, logs, folder]) rmSync(path, { recursive: true, force: true });
}
