import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkApi, validate } from '../scripts/check-api.mjs';

const spec = JSON.parse(readFileSync(new URL('../server-assets/openapi.json', import.meta.url), 'utf8'));
const demo = fileURLToPath(new URL('../scripts/demo-server.mjs', import.meta.url));
const freePort = () => new Promise((resolve, reject) => { const probe = createServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

/** The synthetic demo library, on a port of its own. It holds every kind of thing, so most reads have something to return. */
async function demoServer(t) {
  const port = await freePort();
  const child = spawn(process.execPath, [demo, '--port', String(port)], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, FN_INTERNET_NO_OS_STORE: '1' } });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { errors = (errors + chunk).slice(-2_000); });
  let exited = null;
  child.once('exit', code => { exited = code; });
  t.after(() => { child.kill(); });
  const base = `http://127.0.0.1:${port}`;
  // A loaded Windows runner, with every other test file running beside this one, has taken more than 15 s to bring the demo library up, so wait by the clock, and stop at once if the server quits.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && exited === null) {
    try { if ((await fetch(`${base}/api/v1/status`, { signal: AbortSignal.timeout(1_000) })).ok) return base; } catch { /* Not listening yet. */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(exited === null ? `The demo server did not start within 60 s. ${errors}` : `The demo server quit (exit ${exited}) before it started. ${errors}`);
}

test('every read the contract lists answers in the shape it promises', { timeout: 180_000 }, async t => {
  const base = await demoServer(t);
  const report = await checkApi({ base, spec, token: 'demo-agent-token' });
  const failed = report.results.filter(entry => entry.outcome === 'failed').map(entry => `GET ${entry.path}: ${entry.problems.slice(0, 3).join('; ')}`);
  assert.deepEqual(failed, [], 'a route and the contract disagree');
  const extras = report.results.flatMap(entry => entry.extras.map(extra => `GET ${entry.path} returns ${extra}`));
  assert.deepEqual(extras, [], 'a route returns a field the contract doesn\'t mention, so a client couldn\'t know it\'s there');
  assert.equal(report.reads, Object.values(spec.paths).filter(operations => operations.get).length, 'every read is accounted for');
  // Skipping has to stay the exception, or a pass would mean little. These are the ones with a reason.
  const skipped = Object.fromEntries(report.results.filter(entry => entry.outcome === 'skipped').map(entry => [entry.path, entry.why]));
  assert.ok(report.passed >= 50, `only ${report.passed} reads were checked: ${JSON.stringify(skipped)}`);
  for (const path of ['/sources', '/sources/{id}', '/items', '/items/{id}', '/status', '/onboarding', '/people', '/x/feed', '/home', '/edition', '/accounts', '/agent/chats', '/refreshes', '/collection-log', '/retention', '/schedules', '/podcasts/transcripts/search', '/podcasts/playback', '/podcasts/sources/{id}/playback', '/podcasts/sources/{id}/related']) {
    assert.equal(report.results.find(entry => entry.path === path)?.outcome, 'passed', `GET ${path} was ${skipped[path] ?? 'not checked'}`);
  }
});

test('the checker only ever reads', async () => {
  const sent = [];
  const fetcher = async (address, options = {}) => { sent.push(options.method ?? 'GET'); return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }); };
  await checkApi({ base: 'http://127.0.0.1:1', spec, fetcher, token: '' });
  assert.ok(sent.length > 20);
  assert.deepEqual([...new Set(sent)], ['GET']);
});

test('a server that has fallen behind the contract is caught, and the report says where', async () => {
  const small = { servers: [{ url: '/api/v1' }], paths: { '/things': { get: { responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Page' } } } } } } } },
    components: { schemas: { Page: { type: 'object', required: ['items', 'total'], properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Thing' } }, total: { type: 'integer', minimum: 0 } } },
      Thing: { type: 'object', required: ['id', 'kind'], properties: { id: { type: 'string' }, kind: { enum: ['a', 'b'] }, when: { type: ['string', 'null'], format: 'date-time' } } } } } };
  const answer = body => async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const good = await checkApi({ base: 'http://x', spec: small, token: '', fetcher: answer({ items: [{ id: '1', kind: 'a', when: null }], total: 1 }) });
  assert.deepEqual([good.passed, good.failed, good.undocumented], [1, 0, 0]);
  const behind = await checkApi({ base: 'http://x', spec: small, token: '', fetcher: answer({ items: [{ id: 1, kind: 'c', extra: true }, { id: 2, kind: 'c', extra: true }], total: -1 }) });
  assert.equal(behind.failed, 1);
  assert.deepEqual(behind.results[0].problems, [
    '$.items[].id: is integer, and the contract says string',
    '$.items[].kind: is "c", which isn\'t one of ["a","b"]',
    '$.total: -1 is below the least allowed, 0',
  ], 'each fault once, however many rows have it');
  assert.deepEqual(behind.results[0].extras, ['$.items[].extra'], 'and a field the contract doesn\'t mention is reported, not failed');
  const wrongStatus = await checkApi({ base: 'http://x', spec: small, token: '', fetcher: async () => new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }) });
  assert.match(wrongStatus.results[0].problems[0], /answered 500, which the contract doesn't list/);
  const notJson = await checkApi({ base: 'http://x', spec: small, token: '', fetcher: async () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }) });
  assert.match(notJson.results[0].problems[0], /and the contract says JSON/);
});

test('shapes made of parts, and shapes with alternatives, are checked as a whole', () => {
  const parts = { components: { schemas: { Base: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } } } };
  const both = { allOf: [{ $ref: '#/components/schemas/Base' }, { type: 'object', required: ['score'], properties: { score: { type: 'number' } } }] };
  assert.deepEqual(validate(both, { id: 'a', score: 1.5 }, parts), { problems: [], extras: [] }, 'one part doesn\'t call the other\'s fields unknown');
  assert.deepEqual(validate(both, { id: 'a', score: 1, more: 1 }, parts).extras, ['$.more']);
  assert.match(validate(both, { id: 'a' }, parts).problems[0], /score: is missing/);
  const either = { oneOf: [{ type: 'null' }, { type: 'object', required: ['name'], properties: { name: { type: 'string' } } }] };
  assert.deepEqual(validate(either, null, parts).problems, []);
  assert.deepEqual(validate(either, { name: 'x' }, parts).problems, []);
  assert.match(validate(either, { name: 1 }, parts).problems[0], /matches none of the 2 shapes allowed/);
  assert.match(validate({ type: 'object', additionalProperties: false, properties: { a: {} } }, { a: 1, b: 2 }, parts).problems[0], /b: isn't in the contract, which allows nothing else here/);
  assert.match(validate({ $ref: '#/components/schemas/Gone' }, {}, parts).problems[0], /which isn't there/);
});

test('the server reports the contract it answers to, and every change, a mark that says so', async () => {
  const { CONTRACT_VERSION, CAPABILITIES } = await import('../dist/adapters/web.js');
  assert.equal(CONTRACT_VERSION, spec.info.version, 'raise CONTRACT_VERSION in src/adapters/web.ts with the contract\'s version');
  const described = spec.components.schemas.ServerInformation.properties.capabilities.description;
  for (const name of CAPABILITIES) assert.ok(described.includes(`\`${name}\``), `the contract says what ${name} means`);
  // A mutation without the marker is refused, so the contract has to tell a client to send it.
  const unmarked = Object.entries(spec.paths).filter(([path]) => !path.startsWith('/oauth/')).flatMap(([path, item]) => ['post', 'put', 'patch', 'delete']
    .filter(verb => item[verb] && !(item[verb].parameters ?? []).some(parameter => parameter.name === 'X-Fn-Internet')).map(verb => `${verb} ${path}`));
  assert.deepEqual(unmarked, []);
});
