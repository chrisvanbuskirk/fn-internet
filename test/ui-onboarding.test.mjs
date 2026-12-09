import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendTopicWord,
  clampOnboardingStep,
  nextOnboardingStep,
  onboardingSteps,
  onboardingTopicsFromCatalog,
  prevOnboardingStep,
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
  assert.equal(appendTopicWord(`${prefix}Science`, 'History', prefix), 'Help me fill my library. I like Science, History');
  assert.equal(appendTopicWord(`${prefix}Science, History`, 'science', prefix), 'Help me fill my library. I like Science, History');
});
