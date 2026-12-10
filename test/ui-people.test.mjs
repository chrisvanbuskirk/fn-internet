import test from 'node:test';
import assert from 'node:assert/strict';
import { peopleHash, peoplePlace, personTrouble } from '../ui/src/lib/people.ts';
import { routeFromHash } from '../ui/src/lib/routes.ts';
import { startTrail, visit } from '../ui/src/lib/history.ts';

test('People is one section, and a network narrows it', () => {
  assert.deepEqual(routeFromHash('#people'), { view: 'people', sourceId: null, network: null, everyone: false });
  assert.deepEqual(routeFromHash('#people/everyone'), { view: 'people', sourceId: null, network: null, everyone: true });
  for (const network of ['x', 'bluesky', 'mastodon']) {
    assert.deepEqual(routeFromHash(`#${network}`), { view: 'people', sourceId: null, network, everyone: false }, 'a link to a network, such as a heading on Today, still leads to its posts');
    assert.deepEqual(routeFromHash(`#${network}/everyone`), { view: 'people', sourceId: null, network, everyone: true });
  }
  assert.deepEqual(routeFromHash('#people/person/abc'), { view: 'people', sourceId: 'abc', network: null, everyone: true }, "a person's page sits beside the list of everyone");
  assert.deepEqual(routeFromHash('#bluesky/person/did%3Aplc%3Aone'), { view: 'people', sourceId: 'did:plc:one', network: 'bluesky', everyone: true });
  assert.equal(routeFromHash('#mentions').view, 'mentions', 'Mentions stays a page of its own');
  assert.equal(routeFromHash('#youtube').view, 'youtube');
});

test('an address People does not have opens nothing of its own', () => {
  for (const hash of ['people/person', 'people/person/', 'people/person/a/b', 'people/nobody', 'people/everyone/more', 'threads', 'x/settings']) {
    assert.equal(peoplePlace(hash), null, hash);
  }
  assert.equal(routeFromHash('#people/nobody').view, 'today');
  assert.deepEqual(peoplePlace('people/person/%E0%A4%A'), { network: null, everyone: true, personId: '%E0%A4%A' }, 'a malformed link stays literal');
});

test('every place in People has one address, which reads back as the same place', () => {
  const places = [
    { network: null, everyone: false, personId: null },
    { network: null, everyone: true, personId: null },
    { network: 'x', everyone: false, personId: null },
    { network: 'mastodon', everyone: true, personId: null },
    { network: null, everyone: true, personId: 'a b/c' },
    { network: 'bluesky', everyone: true, personId: 'did:plc:one' },
  ];
  for (const place of places) assert.deepEqual(peoplePlace(peopleHash(place).slice(1)), place);
  assert.equal(peopleHash({ network: null, everyone: false, personId: null }), '#people');
  assert.equal(peopleHash({ network: 'x', everyone: false, personId: null }), '#x');
  assert.equal(peopleHash({ network: null, everyone: false, personId: 'p' }), '#people/person/p', 'a person is always beside the list of everyone');
});

test('each place in People is a step back and forward', () => {
  const trail = ['#people', '#x', '#x/everyone', '#x/person/p', '#people'].reduce(visit, startTrail('#today'));
  assert.deepEqual(trail.entries.map(entry => entry.hash), ['today', 'people', 'x', 'x/everyone', 'x/person/p', 'people']);
});

test("a row says what is wrong with someone, and nothing about collection when nothing is", () => {
  assert.equal(personTrouble({ lastError: null, following: true }), null);
  assert.equal(personTrouble({ lastError: null, following: null }), null, 'someone added by hand was never followed by an account');
  assert.deepEqual(personTrouble({ lastError: null, following: false }), { text: 'No longer followed', tone: 'warn' });
  assert.deepEqual(personTrouble({ lastError: 'Provider returned HTTP 500', following: false }), { text: 'Last collection failed', tone: 'error' }, "the server's own words stay on their page");
});
