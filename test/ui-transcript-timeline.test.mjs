import assert from 'node:assert/strict';
import test from 'node:test';
import { accumulateWheelPause, currentPassage, followPassage, transcriptTimeline, wheelDeltaPx } from '../ui/src/lib/transcript-timeline.ts';

test('the playing transcript follows audio time in both directions, through gaps, overlaps and untimed text', () => {
  const rows = [[null, null], [10, 12], [2, 6], [4, 5], [15, null], [20, 22]];
  const timeline = transcriptTimeline(rows.map(([start, end]) => ({ start, end, text: 'Passage' })));
  for (const [time, index] of [[0, -1], [2, 2], [4, 3], [5, 2], [6, -1], [10, 1], [12, -1], [17, 4], [21, 5], [22, -1], [3, 2]]) {
    assert.equal(currentPassage(timeline, time), index, `at ${time}s`);
  }
  assert.equal(currentPassage(transcriptTimeline([{ start: null, end: null, text: 'Plain text' }]), 0), -1);
});

test('followPassage keeps the most recent spoken passage across silence gaps so pagination never stalls', () => {
  const rows = [[2, 6], [10, 12], [20, 22]];
  const timeline = transcriptTimeline(rows.map(([start, end]) => ({ start, end, text: 'Passage' })));
  for (const [time, index] of [[0, -1], [2, 0], [8, 0], [10, 1], [15, 1], [20, 2], [30, 2]]) {
    assert.equal(followPassage(timeline, time), index, `follow at ${time}s`);
  }
  assert.equal(followPassage(transcriptTimeline([{ start: null, end: null, text: 'Plain text' }]), 10), -1);
});

test('wheelDeltaPx normalizes line and page modes and accumulateWheelPause handles slow smooth trackpad scrolls', () => {
  assert.equal(wheelDeltaPx(3, 0, 500), 3);
  assert.equal(wheelDeltaPx(1, 1, 500), 20);
  assert.equal(wheelDeltaPx(-1, 2, 500), -500);

  // A single tiny trackpad graze does not disengage follow.
  let state = { accumulated: 0, lastAt: 0 };
  let step = accumulateWheelPause(state, 4, 1000);
  assert.equal(step.pause, false);
  state = step.next;

  // Slow continuous trackpad scrolling within 300ms accumulates past 12px and disengages follow.
  step = accumulateWheelPause(state, 4, 1050);
  assert.equal(step.pause, false);
  step = accumulateWheelPause(step.next, 5, 1100);
  assert.equal(step.pause, true);

  // Line-mode mouse wheel (1 line = 20px) disengages immediately.
  step = accumulateWheelPause({ accumulated: 0, lastAt: 0 }, wheelDeltaPx(-1, 1, 400), 2000);
  assert.equal(step.pause, true);

  // Widely spaced single grazes expire after 300ms and do not accumulate.
  step = accumulateWheelPause({ accumulated: 8, lastAt: 1000 }, 5, 1400);
  assert.equal(step.pause, false);
  assert.equal(step.next.accumulated, 5);
});
