import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { extractTakeoutSubscriptionsCsv } from '../ui/src/lib/takeout-zip.ts';
import {
  appendTopicWord,
  clampOnboardingStep,
  isWizardCreatedSource,
  nextOnboardingStep,
  OnboardingSaver,
  onboardingSteps,
  onboardingTopicsFromCatalog,
  prevOnboardingStep,
  RUNTIME_FOR_CLI,
} from '../ui/src/lib/onboarding.ts';
import { SERVER_RUNS_ON, serverRuns } from '../ui/src/lib/server-runs.ts';

test('onboardingSteps builds the wizard sequence from selectedKinds in canonical order', () => {
  assert.deepEqual(
    onboardingSteps({ selectedKinds: [] }),
    ['welcome', 'choose', 'helper', 'server', 'finish'],
  );

  assert.deepEqual(
    onboardingSteps({ selectedKinds: ['people', 'websites'] }),
    ['welcome', 'choose', 'websites', 'people', 'helper', 'server', 'finish'],
  );

  assert.deepEqual(
    onboardingSteps({ selectedKinds: ['youtube', 'podcasts', 'websites', 'people'] }),
    ['welcome', 'choose', 'websites', 'podcasts', 'youtube', 'people', 'helper', 'server', 'finish'],
  );
});

test('step navigation and clamping handle deselected kinds and legacy step IDs safely', () => {
  const ctx = { selectedKinds: ['websites', 'people'] };
  assert.equal(prevOnboardingStep('welcome', ctx), null);
  assert.equal(nextOnboardingStep('welcome', ctx), 'choose');
  assert.equal(nextOnboardingStep('choose', ctx), 'websites');
  assert.equal(nextOnboardingStep('websites', ctx), 'people');
  assert.equal(nextOnboardingStep('people', ctx), 'helper');
  // Before collecting, because the background switch there restarts the server.
  assert.equal(nextOnboardingStep('helper', ctx), 'server');
  assert.equal(nextOnboardingStep('server', ctx), 'finish');
  assert.equal(clampOnboardingStep('server', ctx), 'server');
  assert.equal(nextOnboardingStep('finish', ctx), null);

  assert.equal(clampOnboardingStep('podcasts', ctx), 'choose');
  assert.equal(clampOnboardingStep('websites', ctx), 'websites');
  assert.equal(clampOnboardingStep('agent', ctx), 'welcome');
  assert.equal(clampOnboardingStep('social-bluesky', ctx), 'people');
  assert.equal(clampOnboardingStep('social-bluesky', { selectedKinds: ['websites'] }), 'choose');
  assert.equal(clampOnboardingStep('agent-chat', ctx), 'helper');
  assert.equal(clampOnboardingStep('launch', ctx), 'finish');
});

test('onboardingTopicsFromCatalog derives unique plain topics from catalog sections and Apple podcast genres', () => {
  const catalog = {
    sections: [
      { id: 'news', title: 'News', items: [] },
      { id: 'technology', title: 'Technology', items: [] },
      { id: 'podcasts', title: 'Podcasts', items: [] },
      { id: 'youtube', title: 'YouTube', items: [] },
    ],
    online: [
      { kind: 'podcast', provider: 'Apple', noun: 'podcasts', section: 'podcasts', categories: ['Technology', 'History', 'Science'], charts: true },
    ],
  };
  assert.deepEqual(onboardingTopicsFromCatalog(catalog), ['News', 'Technology', 'History', 'Science']);
  assert.deepEqual(onboardingTopicsFromCatalog(null), []);
});

test('appendTopicWord inserts plain words into FILL_MY_LIBRARY without duplicates', () => {
  const prefix = 'Help me fill my library. I like ';
  assert.equal(appendTopicWord('', 'Science', prefix), 'Help me fill my library. I like Science');
  assert.equal(appendTopicWord(prefix, 'Science', prefix), 'Help me fill my library. I like Science');
  assert.equal(appendTopicWord(`${prefix}Science`, 'History', prefix, ['Science']), 'Help me fill my library. I like Science, History');
  assert.equal(appendTopicWord(`${prefix}Science, History`, 'science', prefix, ['Science', 'History']), 'Help me fill my library. I like Science, History');
});

test('appendTopicWord judges a topic by the clicks, not by words already in the draft', () => {
  const prefix = 'Help me fill my library. I like ';
  // A topic inside another topic still goes in.
  assert.equal(
    appendTopicWord(`${prefix}Society & Culture`, 'Culture', prefix, ['Society & Culture']),
    'Help me fill my library. I like Society & Culture, Culture',
  );
  // Words the person typed never count as a click.
  assert.equal(appendTopicWord('I like science', 'Science', prefix), 'I like science, Science');
  // A sentence that ends gets the topic as a list item, not after a stray comma.
  assert.equal(appendTopicWord('I like science.', 'Technology', prefix), 'I like science, Technology');
  assert.equal(appendTopicWord('Topics:', 'News', prefix), 'Topics: News');
});

test('each detected CLI maps to the runtime ID the core gives it', () => {
  // Choosing an ID no runtime has falls back to another agent without saying so, as `grok` once did.
  const core = {};
  for (const file of ['agent-claude.ts', 'agent-codex.ts', 'agent-grok.ts']) {
    const id = /readonly id = '([^']+)'/.exec(readFileSync(new URL(`../src/core/${file}`, import.meta.url), 'utf8'))?.[1];
    assert.ok(id, file);
    core[file] = id;
  }
  assert.deepEqual(RUNTIME_FOR_CLI, {
    claude: core['agent-claude.ts'],
    codex: core['agent-codex.ts'],
    grok: core['agent-grok.ts'],
  });
});

function savedState(patch) {
  return {
    status: patch.status ?? 'in_progress',
    step: patch.step ?? null,
    selectedKinds: patch.selectedKinds ?? [],
    selectedSocial: patch.selectedSocial ?? [],
    completedAt: null,
  };
}

test('OnboardingSaver sends one change at a time, in order, merging what arrives meanwhile', async () => {
  const sent = [];
  const saved = [];
  let release;
  const saver = new OnboardingSaver(patch => {
    sent.push(patch);
    if (sent.length === 1) return new Promise(resolve => { release = () => resolve(savedState(patch)); });
    return Promise.resolve(savedState(patch));
  }, { onSaved: state => saved.push(state), wait: async () => {} });

  const first = saver.save({ status: 'in_progress', step: 'websites' });
  void saver.save({ status: 'in_progress', step: 'podcasts' });
  void saver.save({ status: 'skipped' });
  assert.equal(saver.busy, true);
  assert.equal(sent.length, 1, 'nothing more goes out while a change is on its way');
  release();
  await first;
  assert.deepEqual(sent, [
    { status: 'in_progress', step: 'websites' },
    { status: 'skipped', step: 'podcasts' },
  ]);
  // Only the last answer is shown, so an older one never undoes a newer change.
  assert.deepEqual(saved.map(state => state.status), ['skipped']);
  assert.equal(saver.busy, false);
});

test('OnboardingSaver sends a failed change again, as after a server restart, with newer changes on top', async () => {
  const sent = [];
  const waits = [];
  let failures = 2;
  const saver = new OnboardingSaver(patch => {
    sent.push(patch);
    if (failures-- > 0) return Promise.reject(new Error('The local server could not be reached.'));
    return Promise.resolve(savedState(patch));
  }, { wait: async ms => { waits.push(ms); } });

  await saver.save({ status: 'completed', step: 'launch' });
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.at(-1), { status: 'completed', step: 'launch' });
  assert.deepEqual(waits, [500, 1000]);
});

test('OnboardingSaver gives up after its retries and says so once', async () => {
  const given = [];
  const saver = new OnboardingSaver(
    () => Promise.reject(new Error('down')),
    { wait: async () => {}, retries: 2, onGiveUp: error => given.push(error.message) },
  );
  await saver.save({ status: 'skipped' });
  assert.deepEqual(given, ['down']);
  assert.equal(saver.busy, false);
});

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, content, deflate = true } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const raw = Buffer.from(content, 'utf8');
    const data = deflate ? deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);

    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  const full = Buffer.concat([...locals, cd, eocd]);
  return full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
}

test('extractTakeoutSubscriptionsCsv extracts subscriptions.csv directly from deflated and stored Takeout ZIP archives', async () => {
  const csv = 'Channel Id,Channel Url,Channel Title\nUC1234567890123456789012,http://www.youtube.com/channel/UC1234567890123456789012,Test Channel\n';
  const deflated = makeZip([
    { name: 'Takeout/archive_browser.html', content: '<html></html>', deflate: true },
    { name: 'Takeout/YouTube and YouTube Music/subscriptions/subscriptions.csv', content: csv, deflate: true },
  ]);
  assert.equal(await extractTakeoutSubscriptionsCsv(deflated), csv);

  const stored = makeZip([
    { name: 'Takeout/YouTube and YouTube Music/subscriptions/subscriptions.csv', content: csv, deflate: false },
  ]);
  assert.equal(await extractTakeoutSubscriptionsCsv(stored), csv);

  const missing = makeZip([{ name: 'Takeout/archive_browser.html', content: '<html></html>' }]);
  await assert.rejects(() => extractTakeoutSubscriptionsCsv(missing), /No subscriptions\.csv/);
});

test('isWizardCreatedSource admits only affirmatively created sources into wizard ownership (M-05)', () => {
  assert.equal(isWizardCreatedSource({ created: true }), true);
  assert.equal(isWizardCreatedSource({}), false, 'missing created flag from an older server must fail closed');
  assert.equal(isWizardCreatedSource({ created: false }), false);
});

test('serverRuns says what goes on and what stops, for each way the switches can be', () => {
  const goes = options => serverRuns({ background: false, keepRunning: true, autostart: false, mac: true, ...options }).map(run => `${run.id} ${run.goes}`);
  assert.deepEqual(goes({}), ['window on', 'quit stops', 'login stops']);
  assert.deepEqual(goes({ autostart: true }), ['window on', 'quit stops', 'login back']);
  assert.deepEqual(goes({ keepRunning: false }), ['window stops', 'quit stops', 'login stops']);
  // A server the system runs needs neither the window nor the app.
  assert.deepEqual(goes({ background: true, keepRunning: false }), ['window on', 'quit on', 'login back']);

  const words = options => serverRuns({ background: false, keepRunning: true, autostart: true, mac: true, ...options }).map(run => run.then).join(' ');
  assert.match(words({}), /menu bar/);
  assert.match(words({ mac: false }), /system tray/);
  assert.doesNotMatch(words({ mac: false }), /menu bar/);
  for (const run of serverRuns({ background: true, keepRunning: true, autostart: false, mac: true })) assert.ok(SERVER_RUNS_ON[run.goes]);
});
