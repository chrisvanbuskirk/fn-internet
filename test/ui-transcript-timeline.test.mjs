import assert from 'node:assert/strict';
import test from 'node:test';
import { currentPassage, transcriptTimeline } from '../ui/src/lib/transcript-timeline.ts';

test('the playing transcript follows audio time in both directions, through gaps, overlaps and untimed text', () => {
  const rows = [[null, null], [10, 12], [2, 6], [4, 5], [15, null], [20, 22]];
  const timeline = transcriptTimeline(rows.map(([start, end]) => ({ start, end, text: 'Passage' })));
  for (const [time, index] of [[0, -1], [2, 2], [4, 3], [5, 2], [6, -1], [10, 1], [12, -1], [17, 4], [21, 5], [22, -1], [3, 2]]) {
    assert.equal(currentPassage(timeline, time), index, `at ${time}s`);
  }
  assert.equal(currentPassage(transcriptTimeline([{ start: null, end: null, text: 'Plain text' }]), 0), -1);
});
