import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { appFiles, crashesBefore, filesBeside, logWriter, MOST_CRASHES, readSettings, readStatus, settingsArguments, writeStatus } from '../dist/adapters/app-files.js';
import { createPodcastConnector } from '../dist/connectors/podcast.js';
import { openOwnerSocket } from '../dist/adapters/owner-socket.js';
import { InternetService } from '../dist/core/service.js';
import { announce, announceToPhones, announcement } from '../dist/core/tailnet.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

// A server nobody started: what it reads of the app's, what it leaves for the app, and how the app joins it. Synthetic
// libraries only, and nothing leaves this computer.

const windows = process.platform === 'win32';
const fixture = name => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const web = fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url));
const noStore = ['--import', new URL('./no-os-store.mjs', import.meta.url).href];

test('saved settings become the arguments the app would have given', () => {
  const { new: fresh, read, damaged } = JSON.parse(windows ? fixture('app-settings').replaceAll('"/opt/', '"C:/opt/') : fixture('app-settings'));
  assert.deepEqual(settingsArguments(null), { args: fresh, damaged: false });
  assert.deepEqual(settingsArguments('{}'), { args: fresh, damaged: false });
  for (const { name, settings, args } of read) assert.deepEqual(settingsArguments(JSON.stringify(settings)), { args, damaged: false }, name);
  for (const settings of damaged) assert.deepEqual(settingsArguments(JSON.stringify(settings)), { args: fresh, damaged: true }, JSON.stringify(settings));
  for (const text of ['', '{', 'null', '[7]', '"port"']) assert.deepEqual(settingsArguments(text), { args: fresh, damaged: true }, text);
});

test('the app\'s files are where Tauri puts them', () => {
  // The shell looks for the same name.
  const place = readFileSync(new URL('../src-tauri/src/background.rs', import.meta.url), 'utf8').match(/MEETING_PLACE: &str = if cfg!\(windows\) \{ "([^"]+)" \} else \{ "([^"]+)" \}/);
  assert.deepEqual(['win32', 'darwin', 'linux'].map(platform => basename(appFiles('com.example.app', platform, {}, '/home/someone').socket)), [place?.[1], place?.[2], place?.[2]]);
  const files = (platform, env = {}) => { const { settings, log } = appFiles('com.example.app', platform, env, '/home/someone'); return [settings, log]; };
  const from = (...parts) => join('/home/someone', ...parts);
  assert.deepEqual(files('darwin'), [from('Library', 'Application Support', 'com.example.app', 'desktop-settings.json'), from('Library', 'Logs', 'com.example.app', 'server.log')].map(path => filesBeside(path).settings));
  assert.deepEqual(files('linux'), [from('.config', 'com.example.app', 'desktop-settings.json'), from('.local', 'share', 'com.example.app', 'logs', 'server.log')].map(path => filesBeside(path).settings));
  assert.deepEqual(files('linux', { XDG_CONFIG_HOME: '/chosen/config', XDG_DATA_HOME: 'not/absolute' }), [join('/chosen/config', 'com.example.app', 'desktop-settings.json'), from('.local', 'share', 'com.example.app', 'logs', 'server.log')].map(path => filesBeside(path).settings));
  assert.deepEqual(files('win32', { APPDATA: '/roaming', LOCALAPPDATA: '/local' }), [join('/roaming', 'com.example.app', 'desktop-settings.json'), join('/local', 'com.example.app', 'logs', 'server.log')].map(path => filesBeside(path).settings));
  const identifier = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).identifier;
  assert.equal(appFiles().settings, appFiles(identifier).settings, 'and it looks for the installed app by itself');
  for (const id of ['', '..', '../elsewhere', 'a/b', 'a\\b']) assert.throws(() => appFiles(id), /not an app identifier/);
});

test('the log is private, is put aside when it\'s long, and never follows a link', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'logs', 'server.log');
  const log = logWriter(path, 20);
  log('first line of many\n'); log('second\n'); log('third\n');
  assert.equal(readFileSync(path, 'utf8'), 'third\n');
  assert.equal(readFileSync(`${path}.1`, 'utf8'), 'first line of many\nsecond\n');
  if (windows) return;
  assert.equal(statSync(path).mode & 0o777, 0o600);
  symlinkSync(join(dir, 'elsewhere'), join(dir, 'linked.log'));
  logWriter(join(dir, 'linked.log'))('nothing\n');
  assert.equal(existsSync(join(dir, 'elsewhere')), false);
});

test('phones are told where the server is only while its own private route leads here', () => {
  const { localPort, status, cases } = JSON.parse(fixture('tailnet-announcements'));
  for (const { name, origin, status: other, serve, peers } of cases) {
    const found = announcement(origin, localPort, { ...status, ...other }, serve);
    assert.deepEqual(found?.peers ?? null, peers, name);
    if (found) assert.equal(found.payload, `fn-internet/1 ${origin}`);
  }
  for (const nothing of [null, undefined, 7, [], 'text']) assert.equal(announcement(cases[0].origin, localPort, nothing, nothing), null);
});

test('announcements go round a large tailnet in parts, and stop when they\'re told to', async t => {
  const phone = createSocket('udp4');
  t.after(() => phone.close());
  phone.bind(0, '127.0.0.1');
  await once(phone, 'listening');
  const ad = { payload: 'fn-internet/1 https://studio.example.ts.net:8444', local: ['127.0.0.1', '::1'], peers: ['127.0.0.1'] };
  const heard = once(phone, 'message');
  assert.equal(announce(ad, 0, phone.address().port), 0);
  assert.equal(String((await heard)[0]), ad.payload);
  assert.equal(announce({ ...ad, local: [], peers: Array.from({ length: 40 }, (_, index) => `100.64.0.${index}`) }, 20), 12);

  const { localPort, status, cases } = JSON.parse(fixture('tailnet-announcements'));
  const sent = [];
  let answer = Promise.withResolvers();
  const stop = announceToPhones({ origin: cases[0].origin, localPort, everyMs: 5, read: () => answer.promise, send: (found, from) => { sent.push([found.peers.length, from]); return from + 1; } });
  answer.resolve({ status, serve: cases[0].serve });
  while (sent.length < 2) await sleep(5);
  assert.deepEqual(sent.slice(0, 2), [[4, 0], [4, 1]]);
  answer = Promise.withResolvers();
  await sleep(30);
  const before = sent.length;
  stop();
  answer.resolve({ status, serve: cases[0].serve });
  await sleep(30);
  assert.equal(sent.length, before, 'even when Tailscale answers after that');
});

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

/** Everything one connection says, line by line, and null once it's over. */
function hearing(socket) {
  socket.on('error', () => {});
  const lines = createInterface({ input: socket }).on('error', () => {})[Symbol.asyncIterator]();
  // Windows resets the connection of a server that was killed.
  return async () => { const { value, done } = await lines.next().catch(() => ({ done: true })); return done ? null : value; };
}

/** As the app comes to a server on this system: to its socket, or on Windows to the port that the file there gives it. */
async function come(path, door = windows) {
  const { port, ask, answer } = door ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const socket = door ? connect(port, '127.0.0.1') : connect(path);
  await once(socket, 'connect');
  const next = hearing(socket);
  if (door) { socket.write(`${ask}\n`); assert.equal(await next(), answer); }
  return { socket, next: async () => { const line = await next(); return line === null ? null : JSON.parse(line); } };
}

/** The app's folder with saved settings, a library, and one cleanup that stops every server before either goes. */
async function place(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fn-bg-')));
  const files = filesBeside(join(root, 'app', 'desktop-settings.json'));
  const library = plainLibrary(join(root, 'library'));
  const port = await freePort();
  mkdirSync(join(root, 'app'));
  const save = settings => writeFileSync(files.settings, JSON.stringify({ port, refreshEnabled: false, ...settings }));
  save({});
  const children = [], sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const env = { ...process.env };
  for (const name of ['FN_INTERNET_PORT', 'FN_INTERNET_NO_REFRESH', 'FN_INTERNET_DATA_DIR']) delete env[name];
  /** As the system starts it: no pipe to close, and nobody reading what it prints. */
  const start = (more = []) => {
    const child = spawn(process.execPath, [...noStore, web, '--service', '--settings', files.settings, '--data-dir', library, '--app-version', '1.2.3', ...more], { stdio: 'ignore', env });
    children.push(child);
    return child;
  };
  const until = async (state, child) => {
    for (;;) {
      const status = readStatus(files.status);
      if (status?.state === state && status.pid === child.pid) return status;
      if (child.exitCode !== null) throw new Error(`It exited with ${child.exitCode}: ${readFileSync(files.log, 'utf8')}`);
      await sleep(25);
    }
  };
  /** The app's end. It gives back each event in turn, and null once the server has gone. */
  const join_ = async () => {
    const app = await come(files.socket);
    sockets.push(app.socket);
    return app;
  };
  return { files, library, port, save, start, until, join: join_ };
}

const ended = async child => { if (child.exitCode === null && child.signalCode === null) await once(child, 'exit'); return child.exitCode; };

test('it runs by itself with the app\'s settings, and says how it\'s doing without giving anything away', { timeout: 60_000 }, async t => {
  const { files, library, port, start, until } = await place(t);
  const child = start();
  const status = await until('running', child);
  assert.deepEqual({ ...status, since: null }, { state: 'running', pid: child.pid, port, version: '1.2.3', dataDir: library, since: null });
  const answer = await fetch(`http://127.0.0.1:${port}/api/v1/server`, { headers: { origin: windows ? 'http://tauri.localhost' : 'tauri://localhost' } });
  assert.equal((await answer.json()).version, '1.2.3');
  assert.ok(answer.headers.get('access-control-allow-origin'), 'the app\'s window can use it');
  const token = readFileSync(join(library, 'credentials', 'agent-api-token.secret'), 'utf8').trim();
  for (const path of [files.status, files.log]) {
    assert.equal(readFileSync(path, 'utf8').includes(token), false);
    if (!windows) assert.equal(statSync(path).mode & 0o777, 0o600);
  }
  if (windows) return;
  child.kill('SIGTERM');
  assert.equal(await ended(child), 143, 'so the system starts another. Only the app asks for one to stay stopped');
  assert.equal(readStatus(files.status).state, 'stopped');
  assert.match(readFileSync(files.log, 'utf8'), new RegExp(`running by itself, on port ${port}\\.\\n.*asked to stop, and has\\.\\n$`));
  assert.equal(existsSync(files.socket), false);
});

test('one that can\'t start says why where the app can look, and never speaks for the one that\'s running', { timeout: 60_000 }, async t => {
  const { files, port, save, start, until } = await place(t);
  const taken = createServer().listen(port, '127.0.0.1');
  await once(taken, 'listening');
  const blocked = start();
  assert.equal(await ended(blocked), 0, 'so the system leaves it to a person');
  const { state, error } = readStatus(files.status);
  assert.deepEqual([state, error], ['failed', { code: 'port_in_use', message: 'That local port is already in use.' }]);
  taken.close();
  await once(taken, 'close');

  const child = start();
  const running = await until('running', child);
  assert.equal('error' in running, false, 'what stopped the last one is over');
  const second = start(['--port', String(await freePort())]);
  assert.equal(await ended(second), 0);
  assert.deepEqual(readStatus(files.status), running);
  assert.match(readFileSync(files.log, 'utf8'), new RegExp(`fn internet 1\\.2\\.3 is already running with this library, on port ${port}\\.`));

  child.kill('SIGKILL');
  await ended(child);
  save({ port: 'damaged' });
  assert.equal(settingsArguments(readSettings(files.settings)).damaged, true);
  const third = start(['--port', String(port), '--refresh-hours', '3']);
  await until('running', third);
  assert.match(readFileSync(files.log, 'utf8'), /The app's settings couldn't be read, so this server runs with the ones a new app has\./);
});

test('the app joins it, hears what still holds, and can ask it to stop', { timeout: 60_000 }, async t => {
  const { files, library, port, start, until, join: joinIt } = await place(t);
  // Two episodes came out in a refresh while no app was open to say so.
  const feed = ids => `<rss version="2.0"><channel><title>Show</title><description>A show</description>${ids.map(id => `<item><title>${id}</title><guid>${id}</guid><pubDate>${new Date(Date.now() - 1000).toUTCString()}</pubDate><enclosure type="audio/mpeg" url="https://media.testsite.org/${id}.mp3" /></item>`).join('')}</channel></rss>`;
  let body = feed(['old']);
  const fetcher = async url => ({ url, status: 200, body, etag: '"show"' });
  const collect = new InternetService(library, [createPodcastConnector(fetcher)]);
  try {
    collect.feedFetcher = fetcher;
    const show = collect.sourceAdd({ connectorId: 'podcast', name: 'Show', config: { url: 'https://publisher.testsite.org/show.xml' } });
    collect.podcasts.configure(show.id, { notify: true });
    await collect.sync();
    body = feed(['one', 'two', 'old']);
    await collect.sync();
  } finally { collect.close(); }

  const child = start();
  await until('running', child);
  if (!windows) {
    assert.equal(statSync(files.socket).mode & 0o777, 0o600);
    assert.equal(statSync(join(files.socket, '..')).mode & 0o777, 0o700);
  }

  // A device starts signing in, and only then does the app open.
  const challenge = createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url');
  const authorize = `http://127.0.0.1:${port}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: 'fn-internet-ios', redirect_uri: 'fninternet://oauth/callback', code_challenge_method: 'S256', scope: 'library.read', state: 's', device_name: 'Synthetic phone', code_challenge: challenge })}`;
  assert.equal((await fetch(authorize, { redirect: 'manual' })).status, 302);
  // Longer than a notice waits when someone is listening.
  await sleep(6_000);

  const app = await joinIt();
  assert.deepEqual(await app.next(), { event: 'hello', version: '1.2.3', dataDir: library, defaultLibrary: false });
  const listening = await app.next();
  assert.deepEqual({ ...listening, agentToken: '' }, { event: 'listening', port, dataDir: library, agentToken: '' });
  const agent = await fetch(`http://127.0.0.1:${port}/api/v1/agent/status`, { headers: { 'X-Fn-Internet-Agent': listening.agentToken } });
  assert.equal((await agent.json()).available, true);
  const waiting = await app.next();
  assert.deepEqual([waiting.event, typeof waiting.id], ['pending-sign-in', 'string']);
  assert.deepEqual(await app.next(), { event: 'podcast-release', title: 'Show', body: '2 new episodes' });

  // The app quits, and the server doesn't mind. Neither does it mind being told things it doesn't know.
  app.socket.destroy();
  const again = await joinIt();
  assert.equal((await again.next()).event, 'hello');
  again.socket.write('not json\n{"do":"something else"}\nnull\n');
  assert.equal((await again.next()).event, 'listening');
  assert.equal((await again.next()).event, 'pending-sign-in');
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/v1/server`)).status, 200);
  assert.equal(child.exitCode, null);
  again.socket.write('{"do":"stop"}\n');
  assert.equal(await again.next(), null);
  assert.equal(await ended(child), 0);
  assert.equal(readStatus(files.status).state, 'stopped');
  assert.equal(existsSync(files.socket), false);
});

test('where a file can\'t be a socket, it says where the door is, and only whoever read it gets in', { timeout: 30_000 }, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'fn-door-'));
  const path = join(folder, 'server-door.json');
  const opened = [], others = [];
  t.after(() => { for (const one of [...opened, ...others]) one.close(); rmSync(folder, { recursive: true, force: true }); });
  let stops = 0;
  const open = async () => { const one = await openOwnerSocket({ path, door: true, hello: { version: '1.2.3', dataDir: '/library', defaultLibrary: true }, onStop: () => { stops += 1; } }); opened.push(one); return one; };
  const server = await open();
  server.say({ event: 'listening', agentToken: 'private' });
  const door = JSON.parse(readFileSync(path, 'utf8'));
  if (!windows) assert.equal(statSync(path).mode & 0o777, 0o600);

  // Anyone on this computer can come to the port, and so can a page in a browser. None of them hears a thing.
  for (const said of [`${'0'.repeat(64)}\n`, `${door.ask.slice(0, -1)}\n`, `${door.answer}\n`, '\n', `POST / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n${door.ask}\n`, 'x'.repeat(5_000)]) {
    const socket = connect(door.port, '127.0.0.1');
    await once(socket, 'connect');
    const next = hearing(socket);
    socket.write(said);
    assert.equal(await next(), null, said.slice(0, 20));
  }
  const silent = connect(door.port, '127.0.0.1');
  await once(silent, 'connect');
  const came = Date.now();
  assert.equal(await hearing(silent)(), null);
  assert.ok(Date.now() - came < 10_000, 'and one that says nothing is let go');
  assert.equal(server.heard(), false);

  const app = await come(path, true);
  assert.deepEqual([await app.next(), await app.next()].map(({ event }) => event), ['hello', 'listening']);
  assert.equal(server.heard(), true);
  const quick = connect(door.port, '127.0.0.1');
  const next = hearing(quick);
  quick.write(`${door.ask}\n{"do":"stop"}\n`);
  assert.equal(await next(), door.answer);
  assert.equal(JSON.parse(await next()).event, 'hello');
  assert.equal(stops, 1, 'what it asked with the word still counts');

  await assert.rejects(open(), /Another server already has/);
  server.close();
  while (await app.next());
  assert.equal(existsSync(path), false);

  // One that was killed leaves the file, and anyone can have its port by now. Nobody there knows the answer.
  for (const says of [`${'0'.repeat(64)}\n`, 'HTTP/1.1 400 Bad Request\r\n\r\n'.padEnd(80)]) {
    const other = createServer(socket => { socket.on('error', () => {}); socket.end(says); });
    others.push(other);
    other.listen(0, '127.0.0.1');
    await once(other, 'listening');
    writeFileSync(path, JSON.stringify({ ...door, port: other.address().port }));
    const mine = await open();
    assert.notEqual(JSON.parse(readFileSync(path, 'utf8')).ask, door.ask, 'every run has its own words');
    assert.equal((await (await come(path, true)).next()).event, 'hello');
    mine.close();
  }
  for (const left of ['', '{"port":0}', JSON.stringify({ ...door, port: await freePort() })]) {
    writeFileSync(path, left);
    (await open()).close();
  }
});

test('one that keeps crashing right after it starts gives up, because the system never does', { timeout: 60_000 }, async t => {
  const now = Date.now(), ago = ms => new Date(now - ms).toISOString();
  const last = { state: 'running', pid: 1, since: ago(5_000), port: 1, dataDir: '' };
  assert.equal(crashesBefore(null, now), 0);
  assert.equal(crashesBefore(last, now), 1);
  assert.equal(crashesBefore({ ...last, state: 'starting', crashes: 3 }, now), 4);
  assert.equal(crashesBefore({ ...last, crashes: 3, since: ago(61_000) }, now), 0, 'one that ran for a while starts the count again');
  for (const state of ['stopped', 'failed']) assert.equal(crashesBefore({ ...last, state, crashes: 3 }, now), 0, state);
  assert.equal(crashesBefore({ ...last, since: 'whenever' }, now), 0);

  const { files, start, until } = await place(t);
  const first = start();
  await until('running', first);
  first.kill('SIGKILL');
  await ended(first);
  const second = start();
  assert.equal((await until('running', second)).crashes, 1);
  second.kill('SIGKILL');
  await ended(second);
  writeStatus(files.status, { ...readStatus(files.status), crashes: MOST_CRASHES - 1 });
  assert.equal(await ended(start()), 0);
  const { state, error } = readStatus(files.status);
  assert.deepEqual([state, error.code], ['failed', 'startup_failed']);
  assert.match(error.message, /stopped 5 times in a row/);
  const later = start();
  assert.equal('crashes' in await until('running', later), false, 'and the app opening is a new start');
});

test('a killed one leaves a socket nobody answers at, and the next one takes its place', { timeout: 60_000 }, async t => {
  const { files, start, until, join: joinIt } = await place(t);
  const first = start();
  await until('running', first);
  const app = await joinIt();
  // Heard, so it was let in. The system resets one that was still waiting for that.
  assert.equal((await app.next()).event, 'hello');
  first.kill('SIGKILL');
  await ended(first);
  while (await app.next());
  assert.equal(existsSync(files.socket), true);
  assert.equal(readStatus(files.status).state, 'running', 'which is why the app asks the socket and not this');
  await assert.rejects(joinIt(), { code: 'ECONNREFUSED' });
  const second = start();
  await until('running', second);
  assert.equal((await (await joinIt()).next()).event, 'hello');
});

test('the window may do each thing its server settings ask the shell for', () => {
  const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const allowed = JSON.parse(source('src-tauri/capabilities/default.json')).permissions;
  for (const command of ['background_server', 'set_background_server', 'stop_server', 'open_login_items', 'restart_server']) {
    assert.match(source('ui/src/lib/native.ts'), new RegExp(`invoke\\('${command}'`));
    assert.match(source('src-tauri/build.rs'), new RegExp(`"${command}"`));
    assert.match(source('src-tauri/src/lib.rs'), new RegExp(`^ {12}${command},$`, 'm'));
    // Without this the window is refused, and the setting would just never show.
    assert.ok(allowed.includes(`allow-${command.replaceAll('_', '-')}`), command);
  }
});
