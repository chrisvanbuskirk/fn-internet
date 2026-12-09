import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  appendTopicWord,
  clampOnboardingStep,
  nextOnboardingStep,
  OnboardingSaver,
  onboardingSteps,
  onboardingTopicsFromCatalog,
  prevOnboardingStep,
  RUNTIME_FOR_CLI,
} from '../ui/src/lib/onboarding.ts';

test('onboardingSteps dynamically branches social networks and omits agent-chat when no agent is ready', () => {
  assert.deepEqual(
    onboardingSteps({ selectedSocial: [], agentReady: false }).map(step => step.id),
    ['agent', 'websites', 'podcasts', 'youtube', 'social-pick', 'launch'],
  );

  assert.deepEqual(
    onboardingSteps({ selectedSocial: ['x', 'bluesky'], agentReady: true }).map(step => step.id),
    ['agent', 'websites', 'podcasts', 'youtube', 'social-pick', 'social-bluesky', 'social-x', 'agent-chat', 'launch'],
  );

  assert.deepEqual(
    onboardingSteps({ selectedSocial: ['mastodon'], agentReady: false }).map(step => step.id),
    ['agent', 'websites', 'podcasts', 'youtube', 'social-pick', 'social-mastodon', 'launch'],
  );
});

test('step navigation and clamping handle deselected branches and missing agents safely', () => {
  const ctx = { selectedSocial: ['bluesky'], agentReady: true };
  assert.equal(prevOnboardingStep('agent', ctx), null);
  assert.equal(nextOnboardingStep('social-pick', ctx), 'social-bluesky');
  assert.equal(nextOnboardingStep('social-bluesky', ctx), 'agent-chat');
  assert.equal(nextOnboardingStep('agent-chat', ctx), 'launch');
  assert.equal(nextOnboardingStep('launch', ctx), null);

  assert.equal(clampOnboardingStep('social-x', ctx), 'agent');
  assert.equal(clampOnboardingStep('agent-chat', { selectedSocial: [], agentReady: false }), 'agent');
  assert.equal(clampOnboardingStep('podcasts', ctx), 'podcasts');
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
  return { status: patch.status ?? 'in_progress', step: patch.step ?? null, selectedSocial: patch.selectedSocial ?? [], completedAt: null };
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
