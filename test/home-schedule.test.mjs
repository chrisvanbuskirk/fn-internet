// Home's designs on a schedule. The core says which shows when, from the clock and the library, and nothing a page does counts.
// Every time here is local to one time zone with daylight saving, so the changes of clock are on known days.
process.env.TZ = 'America/New_York';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { z } from 'zod';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { clockLabel, homeDay, homeSlot, homeTimesRefusal, parseClock } from '../dist/core/schedule.js';
import { HomeChoiceError, InternetService } from '../dist/core/service.js';
import { HomeConflict } from '../dist/core/store.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { holdsSwitch, nextLook, pickedAgain, refreshPending, scheduleMoved, switchDue, waitedForRefresh } from '../ui/src/lib/home-schedule.ts';
import { otherDevice } from './fixtures/other-device.mjs';

const at = (month, day, hour, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();
const times = (...entries) => entries.map(([clock, design]) => ({ at: parseClock(clock), design }));
const DAY = times(['07:00', 'paper'], ['12:00', 'cards'], ['18:00', 'evening'], ['21:00', 'bed']);

test('a time is written as on a clock', () => {
  assert.equal(parseClock('07:30'), 450);
  assert.equal(parseClock('7:05'), 425);
  assert.equal(clockLabel(450), '07:30');
  for (const wrong of ['24:00', '7', '07:60', '07:30:00', 'noon']) assert.throws(() => parseClock(wrong), /07:30/, wrong);
});

test('a schedule has a few times, far enough apart, including across midnight', () => {
  assert.equal(homeTimesRefusal(DAY), null);
  assert.match(homeTimesRefusal(times(['07:00', 'a'], ['07:20', 'b'])), /less than 30 minutes/);
  assert.match(homeTimesRefusal(times(['00:10', 'a'], ['23:50', 'b'])), /23:50 and 00:10/, 'the last time runs on into the first');
  assert.match(homeTimesRefusal(times(['07:00', 'a'], ['07:00', 'b'])), /twice/);
  assert.match(homeTimesRefusal(Array.from({ length: 9 }, (_, hour) => ({ at: hour * 60, design: 'a' }))), /at most 8/);
  assert.equal(homeTimesRefusal([]), null, 'no schedule');
});

test('each design runs until the next time, and the last one of the day runs on past midnight', () => {
  const shown = now => { const slot = homeSlot(DAY, now); return { design: DAY[slot.index].design, startedAt: slot.startedAt, nextAt: slot.nextAt }; };
  assert.deepEqual(shown(at(11, 6, 12)), { design: 'cards', startedAt: at(11, 6, 12), nextAt: at(11, 6, 18) }, 'a time starts on the minute');
  assert.deepEqual(shown(at(11, 6, 11, 59)), { design: 'paper', startedAt: at(11, 6, 7), nextAt: at(11, 6, 12) });
  assert.deepEqual(shown(at(11, 6, 23, 59)), { design: 'bed', startedAt: at(11, 6, 21), nextAt: at(11, 7, 7) });
  assert.deepEqual(shown(at(11, 7, 1)), { design: 'bed', startedAt: at(11, 6, 21), nextAt: at(11, 7, 7) }, 'after midnight');
  assert.equal(homeSlot([], at(11, 6, 9)), null);
  const one = times(['21:00', 'bed']);
  assert.deepEqual(homeSlot(one, at(11, 6, 9)), { index: 0, startedAt: at(11, 5, 21), nextAt: at(11, 6, 21) });
});

test('the clock changing for daylight saving moves nothing but the hours between', () => {
  // The clocks went back an hour at 02:00 on November 1, 2026, and forward an hour at 02:00 on March 8.
  const autumn = homeSlot(DAY, at(11, 1, 6));
  assert.equal(DAY[autumn.index].design, 'bed');
  assert.equal(new Date(autumn.startedAt).toISOString(), '2026-11-01T01:00:00.000Z', '21:00 the evening before, in summer time');
  assert.equal(new Date(autumn.nextAt).toISOString(), '2026-11-01T12:00:00.000Z', '07:00, in winter time');
  const spring = homeSlot(DAY, at(3, 8, 6));
  assert.equal(new Date(spring.startedAt).toISOString(), '2026-03-08T02:00:00.000Z');
  assert.equal(new Date(spring.nextAt).toISOString(), '2026-03-08T11:00:00.000Z');
  assert.equal(homeDay(DAY, at(3, 8, 6, 59)), '2026-03-07');
  assert.equal(homeDay(DAY, at(3, 8, 7)), '2026-03-08');
});

test('Home\'s day stays yesterday\'s until the first design of the morning starts', () => {
  assert.equal(homeDay(DAY, at(11, 7, 0, 30)), '2026-11-06', 'so a page read after midnight keeps the evening\'s items');
  assert.equal(homeDay(DAY, at(11, 7, 6, 59)), '2026-11-06');
  assert.equal(homeDay(DAY, at(11, 7, 7)), '2026-11-07');
  assert.equal(homeDay([], at(11, 7, 0, 30)), '2026-11-07', 'with no schedule, the day starts at midnight');
  assert.equal(homeDay(times(['13:00', 'a'], ['21:00', 'b']), at(11, 7, 9)), '2026-11-07', 'a first time in the afternoon isn\'t a morning, so the day starts at midnight');
});

test('the window loads Home again once the time has passed and the person isn\'t in the middle of something', () => {
  const idle = { itemOpen: false, answering: false, cardWaiting: false, changing: false };
  const changesAt = new Date(at(11, 6, 12)).toISOString();
  assert.equal(switchDue(changesAt, at(11, 6, 11, 59)), false);
  assert.equal(switchDue(changesAt, at(11, 6, 12)), true);
  assert.equal(switchDue(null, at(11, 6, 12)), false);
  assert.equal(switchDue('not a time', at(11, 6, 12)), false);
  assert.equal(holdsSwitch(idle), false);
  for (const busy of ['itemOpen', 'answering', 'cardWaiting', 'changing']) assert.equal(holdsSwitch({ ...idle, [busy]: true }), true, busy);
  // Only these four exist. A message from the frame has nowhere to go.
  assert.deepEqual(Object.keys(idle).sort(), ['answering', 'cardWaiting', 'changing', 'itemOpen']);
  assert.equal(nextLook(changesAt, at(11, 6, 11)), 60_000, 'at least once a minute, because a computer can sleep through a timer');
  assert.equal(nextLook(changesAt, at(11, 6, 11, 59) + 30_000), 30_250);
  assert.equal(nextLook(changesAt, at(11, 6, 13)), 60_000, 'past the time, it looks again a minute later rather than all the time');
  assert.equal(nextLook(null, at(11, 6, 13)), 60_000, 'with no schedule it still looks, in case one is set somewhere else');
  // A schedule changed on another device or in another chat shows within a minute, from the core's answer alone.
  assert.equal(scheduleMoved({ design: 'a', changesAt }, { showing: { id: 'a' }, changesAt }), false);
  assert.equal(scheduleMoved({ design: 'a', changesAt }, { showing: { id: 'b' }, changesAt }), true);
  assert.equal(scheduleMoved({ design: 'a', changesAt: null }, { showing: { id: 'a' }, changesAt }), true);
});

test('only other items in the same design on the same day wait for an open item', () => {
  const view = (ids, change = {}) => ({ version: 2, date: '2026-11-11', design: { id: 'one', name: 'One' }, items: ids.map(id => ({ id, read: false, saved: false })), ...change });
  assert.equal(pickedAgain(view(['a', 'b']), view(['c', 'b'])), true);
  assert.equal(pickedAgain(view(['a', 'b']), view(['a'])), true);
  assert.equal(pickedAgain(view(['a', 'b']), view(['a', 'b'])), false, 'a mark changes, and nothing moves');
  assert.equal(pickedAgain(view(['a']), view(['b'], { version: 3 })), false, 'a change someone asked for shows at once');
  assert.equal(pickedAgain(view(['a']), view(['b'], { design: { id: 'two', name: 'Two' } })), false);
  assert.equal(pickedAgain(view(['a']), view(['b'], { date: '2026-11-12' })), false);
  assert.equal(pickedAgain(null, view(['b'])), false);
});

test('a design that starts with a refresh waits for it, so the day\'s selection has what it brought', () => {
  const seven = new Date(at(11, 6, 7)).toISOString();
  assert.equal(refreshPending({ running: true, nextRunAt: null }, at(11, 6, 7)), true);
  assert.equal(refreshPending({ running: false, nextRunAt: seven }, at(11, 6, 7)), true, 'due now, before the app\'s schedule has woken for it');
  assert.equal(refreshPending({ running: false, nextRunAt: new Date(at(11, 6, 12)).toISOString() }, at(11, 6, 7, 1)), false, 'done, and next at noon');
  assert.equal(refreshPending(null, at(11, 6, 7)), false, 'with the app\'s refresh off there\'s nothing to wait for');
  assert.equal(waitedForRefresh(seven, at(11, 6, 7, 4)), false);
  assert.equal(waitedForRefresh(seven, at(11, 6, 7, 5)), true, 'and it never waits more than five minutes');
});

function connector() {
  const stand = { id: 'rss', name: 'Stand-in', description: 'Offline test data', configSchema: z.strictObject({ n: z.number().optional() }),
    async sync(source) { return { items: Array.from({ length: 6 }, (_, n) => ({ externalId: `a${n}-${source.id}`, url: `https://example.com/${n}/${source.id}`, title: `Story ${n} from ${source.name}`, kind: 'article', publishedAt: new Date(Date.now() - n * 60_000).toISOString() })) }; } };
  return stand;
}

async function library(t, start = at(11, 6, 9)) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-home-schedule-')));
  const clock = { now: start };
  const service = new InternetService(dir, [connector()], { now: () => clock.now });
  t.after(() => { try { service.close(); } catch { /* A test may have closed it. */ } rmSync(dir, { recursive: true, force: true }); });
  for (let n = 0; n < 4; n++) await service.sync(service.sourceAdd({ connectorId: 'rss', name: `Example ${n}`, config: { n }, weight: 5 }).id);
  return { service, dir, clock };
}

/** A morning paper, cards at lunch, and a reading list before bed. */
function scheduled(service) {
  service.homeUse({ starter: 'newspaper' });
  const lunch = service.homeDesignAdd({ name: 'Lunch', starter: 'cards' });
  const bed = service.homeDesignAdd({ name: 'Before bed', starter: 'reading-list' });
  service.homeScheduleSet({ times: [{ at: '07:00', design: 'home' }, { at: '12:00', design: lunch.id }, { at: '21:00', design: bed.id }] });
  return { lunch, bed };
}

test('a library starts with one design, which is the page it already had', async t => {
  const { service } = await library(t);
  const view = service.homeRead();
  assert.deepEqual(view.design, { id: 'home', name: 'Home page' });
  assert.deepEqual(view.designs, [{ id: 'home', name: 'Home page' }]);
  assert.equal(view.shownBy, 'only');
  assert.equal(view.changesAt, null);
  assert.equal(view.next, null);
  assert.equal(view.version, 0);
  assert.deepEqual(service.homeSchedule().times, []);
});

test('the design showing is the one the schedule names, and the view says until when and what comes next', async t => {
  const { service, clock } = await library(t);
  const { lunch, bed } = scheduled(service);
  const shows = () => { const view = service.homeRead(); return [view.design.name, view.shownBy, view.changesAt && new Date(view.changesAt).getTime(), view.next?.name ?? null]; };
  assert.deepEqual(shows(), ['Home page', 'schedule', at(11, 6, 12), 'Lunch']);
  clock.now = at(11, 6, 12);
  assert.deepEqual(shows(), ['Lunch', 'schedule', at(11, 6, 21), 'Before bed']);
  clock.now = at(11, 7, 1);
  assert.deepEqual(shows(), ['Before bed', 'schedule', at(11, 7, 7), 'Home page']);
  assert.equal(service.homeRead().date, '2026-11-06', 'after midnight it\'s still the evening\'s day');
  clock.now = at(11, 7, 7);
  assert.equal(service.homeRead().date, '2026-11-07');
  // Each design has its own versions, and its own page.
  assert.notEqual(service.homeRead().version, (clock.now = at(11, 7, 12), service.homeRead().version));
  assert.equal(service.homeDesigns().items.find(design => design.id === lunch.id).label, 'Cards');
  assert.equal(service.homeDesigns().items.find(design => design.id === bed.id).scheduled, true);
});

test('each design keeps its own arrangement of the same day\'s selection', async t => {
  const { service, clock } = await library(t);
  scheduled(service);
  const morning = service.homeRead().items.map(item => item.id);
  clock.now = at(11, 6, 12);
  const lunch = service.homeRead().items.map(item => item.id);
  const today = new Set(service.todayRead({ date: '2026-11-06' }).items.map(item => item.id));
  assert.ok(morning.length && lunch.length);
  for (const id of [...morning, ...lunch]) assert.ok(today.has(id), 'from the stored selection');
  clock.now = at(11, 6, 9);
  assert.deepEqual(service.homeRead().items.map(item => item.id), morning, 'coming back the same day, nothing has moved');
});

test('Undo and versions belong to one design, and an edit goes to the design its version came from', async t => {
  const { service, clock } = await library(t);
  const { lunch } = scheduled(service);
  const paper = service.homeRead();
  const lunchFirst = service.homeDesigns().items.find(design => design.id === lunch.id).version;
  // Written while the morning paper is showing, from Lunch's version, so it changes Lunch.
  service.homePublish({ source: '<article data-slot="lead"><span data-field="source"></span><h1 data-field="title"></h1></article>', basedOn: lunchFirst });
  assert.equal(service.homeRead().version, paper.version, 'the design showing didn\'t change');
  assert.equal(service.homeVersions(lunch.id).items.length, 1, 'the page written for Lunch, and not the theme it began as');
  assert.throws(() => service.homePublish({ source: '<article data-slot="lead"><span data-field="source"></span></article>', basedOn: lunchFirst }), HomeConflict, 'an edit from a version that has moved on is refused');
  service.homeUndo();
  assert.equal(service.homeVersions(lunch.id).items.find(item => item.current).id !== lunchFirst, true, 'Undo on the design showing left Lunch alone');
  service.homeUndo({ design: lunch.id });
  assert.equal(service.homeVersions(lunch.id).items.find(item => item.current).id, lunchFirst);
  assert.throws(() => service.homeUndo({ design: lunch.id }), /first version/, 'a new design always has a version, so its number says which design it is');
  clock.now = at(11, 6, 12);
  assert.equal(service.homeRead().canUndo, false);
});

test('a page that froze the window is marked on its own design, even after a switch', async t => {
  const { service, clock } = await library(t);
  scheduled(service);
  clock.now = at(11, 6, 11, 59);
  const paper = service.homeRead().version;
  service.homeRenderReport({ version: paper, state: 'started' });
  clock.now = at(11, 6, 12, 1);
  // The new window reports the page the shell got away from, after the schedule moved on.
  service.homeRenderReport({ version: paper, state: 'refused', reason: 'froze' });
  assert.equal(service.homeRead().problem, null, 'the design showing now is fine');
  clock.now = at(11, 6, 13);
  service.homeChoose({ design: 'home' });
  assert.match(service.homeRead().problem, /froze the window/);
});

test('a design chosen from the bar shows until the schedule\'s next time', async t => {
  const { service, clock } = await library(t);
  const { bed } = scheduled(service);
  const view = service.homeChoose({ design: bed.id });
  assert.equal(view.design.id, bed.id);
  assert.equal(view.shownBy, 'chosen');
  assert.equal(new Date(view.changesAt).getTime(), at(11, 6, 12));
  clock.now = at(11, 6, 12);
  assert.equal(service.homeRead().design.name, 'Lunch', 'and then the schedule takes over');
  assert.equal(service.homeChoose({ design: bed.id }).design.id, bed.id);
  assert.equal(service.homeChoose({ design: service.homeSchedule().times[1].design }).shownBy, 'schedule', 'choosing what the schedule shows anyway is the schedule');
  assert.throws(() => service.homeChoose({ design: 'nothing' }), HomeChoiceError);
});

test('with no schedule, a design chosen stays, and clearing a schedule keeps the design showing', async t => {
  const { service, clock } = await library(t);
  const { lunch } = scheduled(service);
  clock.now = at(11, 6, 13);
  service.homeScheduleSet({ times: [] });
  assert.equal(service.homeRead().design.id, lunch.id);
  assert.equal(service.homeRead().changesAt, null);
  clock.now = at(11, 8, 9);
  assert.equal(service.homeRead().design.id, lunch.id, 'days later');
  assert.equal(service.homeChoose({ design: 'home' }).design.id, 'home');
});

test('the schedule\'s Undo puts back the one before, and doing it again comes back', async t => {
  const { service } = await library(t);
  assert.throws(() => service.homeScheduleUndo(), /no earlier schedule/);
  const { lunch } = scheduled(service);
  service.homeScheduleSet({ times: [{ at: '08:00', design: lunch.id }] });
  assert.deepEqual(service.homeSchedule().times.map(time => time.at), ['08:00']);
  assert.deepEqual(service.homeScheduleUndo().times.map(time => time.at), ['07:00', '12:00', '21:00']);
  assert.deepEqual(service.homeScheduleUndo().times.map(time => time.at), ['08:00']);
});

test('a schedule is checked when it\'s set, and a damaged one is no schedule rather than an error', async t => {
  const { service } = await library(t);
  const { lunch } = scheduled(service);
  for (const [times, pattern] of [
    [[{ at: '07:00', design: 'home' }, { at: '07:10', design: lunch.id }], /less than 30 minutes/],
    [[{ at: '25:00', design: 'home' }], /07:30/],
    [[{ at: '07:00', design: 'gone' }], /no design/],
  ]) assert.throws(() => service.homeScheduleSet({ times }), error => error instanceof HomeChoiceError && pattern.test(error.message));
  assert.equal(service.homeScheduleRefusal([{ at: '07:00', design: 'home' }]), null);
  service.store.settingSet('home.schedule', [{ at: 'seven', design: 'home' }]);
  assert.deepEqual(service.homeSchedule().times, []);
  assert.equal(service.homeRead().design.id, 'home');
  service.store.settingSet('home.schedule', [{ at: 420, design: 'home' }, { at: 430, design: lunch.id }]);
  assert.deepEqual(service.homeSchedule().times, [], 'too close together is no schedule too');
});

test('designs have names of their own, a few at most, and the first one stays', async t => {
  const { service } = await library(t);
  const { lunch } = scheduled(service);
  assert.throws(() => service.homeDesignAdd({ name: 'lunch' }), /already a design called lunch/);
  assert.throws(() => service.homeDesignAdd({ name: 'Bad​name' }));
  assert.throws(() => service.homeDesignAdd({ name: 'Two', starter: 'cards', from: 'home' }));
  const copy = service.homeDesignAdd({ name: 'Copy' });
  assert.equal(service.homeSource(undefined, copy.id).source, service.homeSource(undefined, 'home').source, 'with nothing to start from, it copies the design showing');
  assert.deepEqual(service.homeDesignRename({ design: copy.id, name: 'Evening news' }), { id: copy.id, name: 'Evening news' });
  assert.throws(() => service.homeDesignRemove({ design: 'home' }), /first design stays/);
  assert.throws(() => service.homeDesignRemove({ design: lunch.id }), /schedule shows this design/);
  service.homeChoose({ design: copy.id });
  const versions = service.homeVersions(copy.id).items.map(item => item.id);
  service.homeDesignRemove({ design: copy.id });
  assert.equal(service.homeRead().design.id, 'home', 'a removed design that was chosen stops showing');
  for (const id of versions) assert.throws(() => service.homeUse({ version: id }), /no version/, 'its versions went with it');
  while (service.homeDesigns().items.length < service.homeDesigns().max) service.homeDesignAdd({ name: `Design ${service.homeDesigns().items.length}`, starter: 'cards' });
  assert.throws(() => service.homeDesignAdd({ name: 'One more', starter: 'cards' }), /at most 12/);
});

test('designs and the schedule are open to read, and only this computer or an approving device changes them', async t => {
  const { service } = await library(t);
  const server = createWebServer(service, { tailscaleOrigin: 'https://studio.example.ts.net:8444' });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const send = (method, path, body, headers = {}) => fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-fn-internet': '1', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  // A device the owner signed in and allowed to read, and no more.
  const elsewhere = { 'x-forwarded-for': '100.64.0.2', ...await otherDevice(service, ['library.read']) };
  const unknown = { 'x-forwarded-for': '100.64.0.2' };

  const made = await send('POST', '/home/designs', { name: 'Lunch', starter: 'cards' });
  assert.equal(made.status, 201);
  const { id } = await made.json();
  assert.equal((await (await send('PATCH', `/home/designs/${id}`, { name: 'Midday' })).json()).name, 'Midday');
  const set = await send('PUT', '/home/schedule', { times: [{ at: '07:00', design: 'home' }, { at: '12:00', design: id }] });
  assert.equal(set.status, 200);
  assert.deepEqual((await set.json()).times.map(time => time.name), ['Home page', 'Midday']);
  assert.equal((await send('POST', `/home/designs/${id}/remove`, {})).status, 400, 'the schedule shows it');
  assert.equal((await send('PUT', '/home/schedule', { times: [{ at: '7', design: 'home' }] })).status, 400);
  assert.equal((await (await send('POST', '/home/choose', { design: id })).json()).design.id, id);
  for (const path of ['/home/designs', '/home/schedule', `/home/versions?design=${id}`]) {
    assert.equal((await send('GET', path, undefined, elsewhere)).status, 200, `a device allowed to read can read ${path}, like the page`);
    assert.equal((await send('GET', path, undefined, unknown)).status, 401, `${path} with no device signed in`);
  }
  assert.equal((await send('GET', '/home/versions?design=gone')).status, 404);
  for (const [method, path, body] of [['POST', '/home/designs', { name: 'Another' }], ['PATCH', `/home/designs/${id}`, { name: 'Other' }], ['POST', `/home/designs/${id}/remove`, {}], ['PUT', '/home/schedule', { times: [] }], ['POST', '/home/schedule/undo', {}], ['POST', '/home/choose', { design: 'home' }]]) {
    assert.equal((await send(method, path, body, elsewhere)).status, 403, `${method} ${path} from a device that can only read`);
    assert.equal((await send(method, path, body, unknown)).status, 401, `${method} ${path} with no device signed in`);
  }
  assert.equal((await send('DELETE', `/home/designs/${id}`)).status, 405);
  assert.equal((await send('GET', '/home/choose')).status, 405);
  assert.equal((await send('POST', '/home/schedule/undo', {})).status, 200);
  assert.equal((await send('POST', `/home/designs/${id}/remove`, {})).status, 200, 'once it\'s out of the schedule');
});

test('the CLI makes designs and sets the schedule, with the same checks', async t => {
  const { service, dir } = await library(t);
  service.close();
  const cli = (...args) => runCli(['home', ...args, '--data-dir', dir]);
  const lunch = await cli('design-add', '--name', 'Lunch', '--starter', 'cards');
  assert.equal(lunch.name, 'Lunch');
  assert.deepEqual((await cli('designs')).items.map(design => design.name), ['Home page', 'Lunch']);
  const set = await cli('schedule-set', '--times', `07:00=home,12:00=${lunch.id}`);
  assert.deepEqual(set.times.map(time => time.name), ['Home page', 'Lunch']);
  await assert.rejects(cli('schedule-set', '--times', '07:00'), /07:00=DESIGN/);
  await assert.rejects(cli('schedule-set', '--times', `07:00=home,07:15=${lunch.id}`), /30 minutes/);
  await assert.rejects(cli('design-remove', '--design', lunch.id), /schedule shows this design/);
  assert.deepEqual((await cli('schedule-set', '--times', '')).times, []);
  assert.equal((await cli('schedule-undo')).times.length, 2);
  assert.equal((await cli('choose', '--design', lunch.id)).design.id, lunch.id);
  assert.equal((await cli('versions', '--design', lunch.id)).items.length, 1);
});

test('a page that keeps going gets more only while its design is in force, and on Home\'s day', async t => {
  const { service, clock } = await library(t);
  const night = service.homeDesignAdd({ name: 'Before bed', starter: 'long-list' });
  service.homeScheduleSet({ times: [{ at: '07:00', design: 'home' }, { at: '21:00', design: night.id }] });
  clock.now = at(11, 6, 23);
  const view = service.homeRead();
  assert.equal(view.design.id, night.id);
  assert.equal(view.more, true);
  const first = service.homeMore({ version: view.version, date: view.date, after: 0 });
  assert.equal(first.stale, false);
  clock.now = at(11, 7, 1);
  assert.equal(service.homeRead().date, view.date, 'after midnight it\'s still the evening\'s day');
  assert.equal(service.homeMore({ version: view.version, date: view.date, after: first.next }).stale, false);
  clock.now = at(11, 7, 7, 1);
  // That version is still its own design's current one, but the morning design is showing now.
  assert.equal(service.homeDesigns().items.find(design => design.id === night.id).version, view.version);
  assert.equal(service.homeMore({ version: view.version, date: view.date, after: first.next }).stale, true);
});

test('the list of everything on a schedule has each of Home\'s times, which run without the server\'s schedule', async t => {
  const { service, clock } = await library(t);
  const home = () => service.scheduleOverview().filter(row => row.kind === 'home');
  assert.deepEqual(home(), [], 'no schedule, no rows');
  const { lunch, bed } = scheduled(service);
  const iso = time => new Date(time).toISOString();
  assert.deepEqual(home(), [
    { kind: 'home', at: '07:00', design: 'home', name: 'Home page', showing: true, nextAt: iso(at(11, 7, 7)) },
    { kind: 'home', at: '12:00', design: lunch.id, name: 'Lunch', showing: false, nextAt: iso(at(11, 6, 12)) },
    { kind: 'home', at: '21:00', design: bed.id, name: 'Before bed', showing: false, nextAt: iso(at(11, 6, 21)) },
  ]);
  assert.equal(service.scheduleOverview().at(-1).kind, 'home', 'after everything that runs with a refresh');

  clock.now = at(11, 7, 1);
  assert.deepEqual(home().map(row => row.showing), [false, false, true], 'the evening\'s design runs on past midnight');
  service.homeChoose({ design: lunch.id });
  assert.deepEqual(home().map(row => row.showing), [false, false, false], 'while a design chosen from the bar shows, no time is showing');
  service.homeDesignRename({ design: bed.id, name: 'Late' });
  assert.equal(home()[2].name, 'Late');

  const server = createWebServer(service, {});
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => closeWebServer(server));
  const read = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/schedules/overview`, { headers: { 'x-fn-internet': '1' } })).json();
  assert.equal(read.scheduled, false);
  assert.equal(read.items.filter(row => row.kind === 'home').length, 3, 'listed even when this server runs no schedule, because they follow the clock');
});
