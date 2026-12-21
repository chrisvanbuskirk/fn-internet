import assert from 'node:assert/strict';
import test from 'node:test';
import {
  IDLE_SLEEP_TIMER,
  chapterEndTime,
  chooseSleepTimer,
  effectiveSleepVolume,
  extendSleepTimer,
  formatSleepCountdown,
  pauseSleepTimer,
  resumeSleepTimer,
  seekSleepTimer,
  sleepFadeFactor,
  sleepTimerShortLabel,
  tickSleepTimer,
} from '../ui/src/lib/sleep-timer.ts';

test('formats sleep countdowns, fade curve, and chapter boundaries', () => {
  assert.equal(formatSleepCountdown(3600), '1:00:00');
  assert.equal(formatSleepCountdown(300), '5:00');
  assert.equal(formatSleepCountdown(61.2), '1:02');
  assert.equal(formatSleepCountdown(0.2), '0:01');
  assert.equal(formatSleepCountdown(0), '0:00');

  assert.equal(sleepFadeFactor(15), 1);
  assert.equal(sleepFadeFactor(10), 1);
  assert.equal(sleepFadeFactor(5), 0.5);
  assert.equal(sleepFadeFactor(0), 0);

  const chapters = [
    { startTime: 0, endTime: 120 },
    { startTime: 120 },
    { startTime: 480 },
  ];
  assert.equal(chapterEndTime(30, chapters), 120);
  assert.equal(chapterEndTime(180, chapters), 480);
  assert.equal(chapterEndTime(500, chapters), null);
});

test('timed sleep timer freezes while paused, extends, fades volume, and triggers pause', () => {
  const chapters = [{ startTime: 0, endTime: 120 }, { startTime: 120, endTime: 360 }];
  let state = chooseSleepTimer('5m', { playing: true, nowMs: 1_000, currentTime: 0, chapters });
  assert.equal(sleepTimerShortLabel(state), '5:00');

  // Advance 200 seconds while playing -> 100s remaining.
  let step = tickSleepTimer(state, { playing: true, nowMs: 201_000, currentTime: 200 });
  assert.equal(step.triggeredNotice, null);
  state = step.next;
  assert.equal(state.remainingSeconds, 100);
  assert.equal(sleepTimerShortLabel(state), '1:40');

  // Add +5 minutes -> 400s remaining.
  state = extendSleepTimer(state, 300, { playing: true, nowMs: 201_000 });
  assert.equal(state.remainingSeconds, 400);
  assert.equal(sleepTimerShortLabel(state), '6:40');

  // Pausing freezes the countdown and restores full base volume.
  state = pauseSleepTimer(state, 201_000);
  step = tickSleepTimer(state, { playing: false, nowMs: 2_000_000, currentTime: 200 });
  assert.equal(step.triggeredNotice, null);
  assert.equal(step.next.remainingSeconds, 400);
  assert.equal(effectiveSleepVolume(step.next, 0.8, false), 0.8);

  // Resume and reach 5 seconds left -> volume fades to 50% of base volume.
  state = resumeSleepTimer(step.next, 2_000_000);
  step = tickSleepTimer(state, { playing: true, nowMs: 2_395_000, currentTime: 595 });
  assert.equal(step.triggeredNotice, null);
  assert.ok(Math.abs(effectiveSleepVolume(step.next, 0.8, true) - 0.4) < 0.001);

  // Reach zero -> triggers pause and resets state.
  step = tickSleepTimer(step.next, { playing: true, nowMs: 2_401_000, currentTime: 601 });
  assert.equal(step.triggeredNotice, 'Sleep timer paused playback.');
  assert.deepEqual(step.next, IDLE_SLEEP_TIMER);
});

test('end of chapter tracks chapter changes on seek and pauses at the boundary', () => {
  const chapters = [{ startTime: 0, endTime: 120 }, { startTime: 120, endTime: 300 }];
  let state = chooseSleepTimer('end_of_chapter', { playing: true, nowMs: 1_000, currentTime: 30, chapters });
  assert.equal(sleepTimerShortLabel(state), 'End ch.');
  assert.equal(state.chapterEndTime, 120);

  // Seeking into chapter 2 updates the target chapter end instead of firing immediately.
  state = seekSleepTimer(state, 150, chapters);
  assert.equal(state.chapterEndTime, 300);

  let step = tickSleepTimer(state, { playing: true, nowMs: 2_000, currentTime: 200 });
  assert.equal(step.triggeredNotice, null);

  step = tickSleepTimer(step.next, { playing: true, nowMs: 3_000, currentTime: 300 });
  assert.equal(step.triggeredNotice, 'Sleep timer paused at end of chapter.');
  assert.deepEqual(step.next, IDLE_SLEEP_TIMER);
});
