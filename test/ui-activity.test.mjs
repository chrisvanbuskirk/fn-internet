import assert from 'node:assert/strict';
import test from 'node:test';
import { clockText, duration, nextActivity, pastLabel, stepLines, storedActivity, timingSummary, tokenDetail, tokenText, trailText } from '../ui/src/lib/activity.ts';

const now = (step, label, since) => ({ step, label, since: `2026-12-30T19:00:${since}Z` });

test('each step the stream says ends the one before it, timed by the server\'s clock', () => {
  let live = nextActivity(undefined, now('waiting', 'Waiting for Claude', '00.000'));
  live = nextActivity(live, now('thinking', 'Thinking', '02.200'));
  live = nextActivity(live, now('retrying', 'Trying again, 1 of 10', '07.000'));
  live = nextActivity(live, now('retrying', 'Trying again, 2 of 10', '08.000'));
  live = nextActivity(live, now('writing', 'Writing the answer', '10.500'));
  assert.equal(live.startedAt, '2026-12-30T19:00:00.000Z');
  assert.equal(live.now.label, 'Writing the answer');
  assert.deepEqual(live.steps, [
    { step: 'waiting', label: 'Waiting for Claude', ms: 2_200 },
    { step: 'thinking', label: 'Thinking', ms: 4_800 },
    { step: 'retrying', label: 'Trying again', ms: 3_500 },
  ], 'tries in a row are one stretch, as the server keeps them');
  assert.equal(trailText(live.steps), 'Waited 2s · Thought 5s · Tried again 4s');
});

test('the trail keeps the last four steps, and says a tool\'s step as done', () => {
  const steps = ['Reading item', 'Searching the web', 'Checking podcasts', 'Saving note', 'Reading your library'].map(label => ({ step: 'tool', label, ms: 1_000 }));
  assert.equal(trailText(steps), '… · Searched the web 1s · Checked podcasts 1s · Saved note 1s · Read your library 1s');
  assert.equal(trailText([{ step: 'tool', label: 'Reading item', ms: 120 }, { step: 'thinking', label: 'Thinking', ms: 3_000 }]), 'Thought 3s', 'a step too quick to read is left out as it goes by');
  assert.equal(pastLabel('Waiting for the local model'), 'Waited for the local model');
  assert.equal(pastLabel('Something new'), 'Something new', 'a label it doesn\'t know stays as the server said it');
});

test('an answer the server is still writing shows the step it is on, and the time before it', () => {
  const timing = {
    ms: 9_000, thinkingMs: 4_000,
    steps: [{ step: 'waiting', label: 'Waiting for Codex', ms: 1_000 }, { step: 'thinking', label: 'Thinking', ms: 4_000 }, { step: 'writing', label: 'Writing the summary', ms: 4_000 }],
    now: now('writing', 'Writing the summary', '05.000'),
  };
  const live = storedActivity(timing);
  assert.deepEqual(live.steps.map(step => step.label), ['Waiting for Codex', 'Thinking'], 'the step it is on is not before itself');
  assert.equal(live.startedAt, '2026-12-30T19:00:00.000Z');
  assert.equal(storedActivity({ ...timing, now: undefined }), null, 'a finished answer has no step');
  assert.equal(storedActivity(undefined), null, 'nor does one from before');
});

test('times read as a person says them', () => {
  assert.equal(duration(400), '0.4s');
  assert.equal(duration(30), '0.1s');
  assert.equal(duration(4_600), '5s');
  assert.equal(duration(4_600, true), '4s', 'a live timer counts whole seconds');
  assert.equal(duration(65_000), '1m 5s');
  assert.equal(duration(120_000), '2m');
  assert.equal(clockText(7_900), '0:07');
  assert.equal(clockText(135_000), '2:15');
  assert.equal(clockText(-50), '0:00');
});

test('the line under an answer says how long, how long it thought, and its tokens where counted', () => {
  const timing = { ms: 14_200, thinkingMs: 4_800, steps: [{ step: 'waiting', label: 'Waiting for Claude', ms: 2_000 }, { step: 'thinking', label: 'Thinking', ms: 4_800 }, { step: 'writing', label: 'Writing the answer', ms: 7_400 }], inputTokens: 12_300, outputTokens: 96 };
  assert.equal(timingSummary(timing), 'Took 14s · thought 5s · 12.4k tokens');
  assert.equal(tokenDetail(timing), '12,300 in, 96 out');
  assert.deepEqual(stepLines(timing), ['Waited for Claude · 2s', 'Thought · 5s', 'Wrote the answer · 7s']);
  assert.equal(timingSummary({ ms: 3_000, thinkingMs: 0, steps: [] }), 'Took 3s', 'a runtime that says nothing of thinking or tokens shows neither');
  assert.equal(tokenText({ ms: 0, thinkingMs: 0, steps: [], outputTokens: 1 }), '1 token');
  assert.equal(tokenText({ ms: 0, thinkingMs: 0, steps: [], inputTokens: 240_000, outputTokens: 900 }), '241k tokens');
});
