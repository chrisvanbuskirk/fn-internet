#!/usr/bin/env node
// Checks a running fn internet server against its published API contract, server-assets/openapi.json.
//
// It makes every read the contract lists, with IDs it finds in the server's own lists, and checks each answer has
// the shape the contract promises. It only ever sends GET, so it changes nothing, and it's safe to point at a real
// library. Use it before building a client against the API, and after changing a route.
//
//   node scripts/check-api.mjs                        the app on this computer, port 4317
//   node scripts/check-api.mjs --url http://127.0.0.1:4399
//   node scripts/check-api.mjs --json                 the whole report, for another program
//   node scripts/check-api.mjs --strict               fields the contract doesn't mention count as failures
//
// Routes that need the agent's token are skipped unless FN_INTERNET_AGENT_TOKEN is set in the environment. The token
// is never taken as an argument, because arguments show up in process lists and shell history.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

/** Reads the contract makes that this never sends, and why. */
const NEVER = new Map([
  ['/accounts/{provider}/begin', 'starts a sign-in in a browser'],
  ['/accounts/{provider}/callback', 'finishes a sign-in'],
  ['/home/more', 'stores what Home added as it was scrolled'],
  ['/oauth/authorize', 'starts a device sign-in, which takes the place of one that is waiting'],
  ['/agent/chats/export', 'streams every chat'],
  ['/podcasts/episodes/{id}/audio', 'streams a whole audio file'],
  ['/notes/{id}/audio', 'streams a whole audio file'],
]);

const typeOf = value => value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
const fits = (type, value) => type === typeOf(value) || (type === 'number' && typeof value === 'number') || (type === 'object' && typeOf(value) === 'object');

/**
 * Checks a value against a schema from the contract. It knows the parts of JSON Schema the contract uses, and says so
 * if it meets one it doesn't, rather than passing something it never checked.
 */
export function validate(schema, value, spec, at = '$', out = { problems: [], extras: [] }, alsoKnown = null) {
  if (schema === true || schema === undefined) return out;
  if (schema.$ref) {
    const target = resolve(schema, spec);
    if (!target) { out.problems.push(`${at}: the contract points at ${schema.$ref}, which isn't there`); return out; }
    return validate(target, value, spec, at, out, alsoKnown);
  }
  // A shape made of several parts knows every field any part lists, so one part doesn't call another's fields unknown.
  if (schema.allOf) {
    const together = new Set([...(alsoKnown ?? []), ...fieldsOf(schema, spec)]);
    for (const part of schema.allOf) validate(part, value, spec, at, out, together);
    // Each part sees the same unknown field, and it's one finding.
    out.extras.splice(0, out.extras.length, ...new Set(out.extras));
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (!schema[key]) continue;
    const tries = schema[key].map(part => validate(part, value, spec, at));
    const passing = tries.filter(attempt => attempt.problems.length === 0);
    if (!passing.length) out.problems.push(`${at}: matches none of the ${schema[key].length} shapes allowed. Nearest: ${[...tries].sort((a, b) => a.problems.length - b.problems.length)[0].problems[0]}`);
    else out.extras.push(...passing[0].extras);
  }
  if (schema.if) {
    const applies = validate(schema.if, value, spec, at).problems.length === 0;
    if (applies && schema.then) validate(schema.then, value, spec, at, out);
    if (!applies && schema.else) validate(schema.else, value, spec, at, out);
  }
  if ('const' in schema && schema.const !== value) out.problems.push(`${at}: is ${JSON.stringify(value)?.slice(0, 40)}, and the contract says it is always ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) out.problems.push(`${at}: is ${JSON.stringify(value)?.slice(0, 40)}, which isn't one of ${JSON.stringify(schema.enum).slice(0, 120)}`);
  if (schema.type !== undefined) {
    const types = [schema.type].flat();
    if (!types.some(type => fits(type, value))) { out.problems.push(`${at}: is ${typeOf(value)}, and the contract says ${types.join(' or ')}`); return out; }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) out.problems.push(`${at}: ${value} is below the least allowed, ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.problems.push(`${at}: ${value} is above the most allowed, ${schema.maximum}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) out.problems.push(`${at}: is shorter than ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) out.problems.push(`${at}: is longer than ${schema.maxLength} characters`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) out.problems.push(`${at}: doesn't match the pattern the contract gives`);
    if (schema.format === 'date-time' && Number.isNaN(Date.parse(value))) out.problems.push(`${at}: isn't a date and time`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) out.problems.push(`${at}: has ${value.length} entries, fewer than ${schema.minItems}`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.problems.push(`${at}: has ${value.length} entries, more than ${schema.maxItems}`);
    // The first few say as much as all of them, and a list can hold a hundred.
    if (schema.items) value.slice(0, 25).forEach((entry, index) => validate(schema.items, entry, spec, `${at}[${index}]`, out));
  }
  if (typeOf(value) === 'object') {
    for (const key of schema.required ?? []) if (!(key in value)) out.problems.push(`${at}.${key}: is missing, and the contract says it's always there`);
    const known = schema.properties ?? {};
    for (const [key, entry] of Object.entries(value)) {
      if (key in known) validate(known[key], entry, spec, `${at}.${key}`, out);
      else if (schema.additionalProperties === false) out.problems.push(`${at}.${key}: isn't in the contract, which allows nothing else here`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') validate(schema.additionalProperties, entry, spec, `${at}.${key}`, out);
      // Only where the contract lists fields at all. An object it leaves open says nothing about what belongs.
      else if (schema.properties && !schema.oneOf && !schema.anyOf && !alsoKnown?.has(key) && !(schema.allOf && fieldsOf(schema, spec).has(key))) out.extras.push(`${at}.${key}`);
    }
  }
  return out;
}

const resolve = (schema, spec) => schema.$ref ? schema.$ref.replace(/^#\//, '').split('/').reduce((node, key) => node?.[key], spec) : schema;
/** Every field a shape lists, through the parts it's made of. */
function fieldsOf(schema, spec, seen = new Set()) {
  const target = resolve(schema, spec);
  if (!target || seen.has(target)) return new Set();
  seen.add(target);
  return new Set([...Object.keys(target.properties ?? {}), ...(target.allOf ?? []).flatMap(part => [...fieldsOf(part, spec, seen)])]);
}

/** Where to find something to put in a path, from the server's own lists. Null means there's nothing to read it with. */
function finders(read) {
  const first = async (path, pick = body => body?.items?.[0]?.id) => { const answer = await read(path); return answer.status === 200 ? pick(answer.body) ?? null : null; };
  const source = connector => first(`/sources?limit=1${connector ? `&connectorId=${connector}` : ''}`);
  const item = async connector => first(`/items?limit=1${connector ? `&connectorId=${connector}` : ''}`);
  return {
    '/sources/{id}': () => source(), '/sources/{id}/removal': () => source(), '/sources/{id}/retention': () => source(), '/sources/{id}/schedule': () => source(),
    '/sources/{id}/avatar': async () => first('/people?limit=50', body => body?.items?.find(person => person.avatar)?.id),
    '/items/{id}': () => item(), '/items/{id}/thread': () => item('bluesky'),
    '/items/{id}/references': () => item(),
    '/items/{id}/related': () => item(),
    '/items/{id}/text': async () => first('/items?limit=50', body => body?.items?.find(entry => entry.hasText)?.id),
    '/items/{id}/image': async () => first('/items?limit=50', body => body?.items?.find(entry => entry.imageUrl)?.id),
    '/people/{id}': () => first('/people?limit=1'),
    '/notes/{id}': () => first('/notes?limit=1'),
    '/notes/{id}/audio/meta': () => first('/notes?limit=1'),
    '/refreshes/{id}': () => first('/refreshes?limit=1'),
    '/podcasts/sources/{id}': () => source('podcast'), '/podcasts/sources/{id}/playback': () => source('podcast'), '/podcasts/sources/{id}/related': () => source('podcast'), '/podcasts/episodes/{id}': () => item('podcast'),
    '/catalog/{id}/icon': async () => first('/catalog', body => body?.sections?.flatMap(section => section.items).find(entry => entry.hasIcon)?.id),
    '/agent/chats/{id}': () => first('/agent/chats?limit=1'),
    '/agent/automations/{id}': () => first('/agent/automations', body => (body?.items ?? body)?.[0]?.id),
    '/sites/{id}/removal': () => first('/sites'),
  };
}

/** Query a read needs before it means anything. */
const NEEDS = { '/podcasts/transcripts/search': 'query=repair', '/home/preview': 'starter=front', '/agent/chats/search': 'query=the', '/agent/chats/current': 'section=today', '/people/mentions': 'query=a' };

/**
 * Makes every read in the contract against `base`, and returns one entry for each: passed, failed with what was
 * wrong, or skipped with why. `fetcher` is for tests.
 */
export async function checkApi({ base, spec, token = process.env.FN_INTERNET_AGENT_TOKEN, fetcher = fetch }) {
  const prefix = (spec.servers?.[0]?.url ?? '').replace(/\/$/, '');
  const read = async (path, under = prefix) => {
    try {
      const response = await fetcher(`${base}${under}${path}`, { headers: token ? { 'x-fn-internet-agent': token } : {}, signal: AbortSignal.timeout(20_000) });
      const type = response.headers.get('content-type') ?? '';
      const text = type.includes('json') ? await response.text() : (await response.arrayBuffer(), '');
      let body; try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
      return { status: response.status, type, body, parsed: !text || body !== undefined };
    } catch (error) { return { status: 0, type: '', body: undefined, parsed: false, error: error instanceof Error ? error.message : 'no answer' }; }
  };
  const find = finders(read);
  const results = [];
  for (const [path, operations] of Object.entries(spec.paths).sort(([a], [b]) => a.localeCompare(b))) {
    const operation = operations.get;
    if (!operation) continue;
    const entry = { path, operation: operation.operationId ?? null, status: null, outcome: 'passed', problems: [], extras: [], why: null };
    results.push(entry);
    const skip = why => { entry.outcome = 'skipped'; entry.why = why; };
    if (NEVER.has(path)) { skip(`not sent: it ${NEVER.get(path)}`); continue; }
    let address = path;
    if (path.includes('{')) {
      const names = [...path.matchAll(/\{([^}]+)\}/g)].map(match => match[1]);
      // An image is asked for by a name inside its item, which only that item's own page knows.
      if (names.length > 1 || !find[path]) { skip('nothing here says which one to ask for'); continue; }
      const value = await find[path]();
      if (value === null || value === undefined) { skip('the library has nothing to read it with'); continue; }
      address = path.replace(/\{[^}]+\}/, encodeURIComponent(String(value)));
    }
    if (NEEDS[path]) address += `?${NEEDS[path]}`;
    // A few routes sit outside the versioned API, and say so with a server of their own.
    const answer = await read(address, operations.servers ? operations.servers[0].url.replace(/\/$/, '') : prefix);
    entry.status = answer.status;
    if (answer.status === 0) { entry.outcome = 'failed'; entry.problems.push(`no answer: ${answer.error}`); continue; }
    if (answer.status === 401 || answer.status === 403) { skip(token ? 'refused, even with the agent token' : 'needs the agent token, or this computer'); continue; }
    if (answer.status === 404 && path.includes('{')) { skip('what it pointed at has gone'); continue; }
    const documented = operation.responses?.[String(answer.status)] ?? operation.responses?.default;
    if (!documented) { entry.outcome = 'failed'; entry.problems.push(`answered ${answer.status}, which the contract doesn't list`); continue; }
    if (answer.status >= 400) { skip(`answered ${answer.status}, as the contract allows`); continue; }
    const content = documented.content ?? {};
    const promised = content['application/json']?.schema;
    if (!promised) {
      const kinds = Object.keys(content);
      if (kinds.length && !kinds.some(kind => answer.type.startsWith(kind.split('/')[0] === '*' ? '' : kind.replace('/*', '/')))) { entry.outcome = 'failed'; entry.problems.push(`came back as ${answer.type || 'nothing'}, and the contract says ${kinds.join(' or ')}`); }
      continue;
    }
    if (!answer.parsed || answer.body === undefined) { entry.outcome = 'failed'; entry.problems.push(`came back as ${answer.type || 'nothing'}, and the contract says JSON`); continue; }
    const checked = validate(promised, answer.body, spec);
    // The same fault, or the same field, in every row of a list is one finding.
    const once = lines => [...new Set(lines.map(line => line.replace(/\[\d+\]/g, '[]')))];
    entry.problems = once(checked.problems);
    entry.extras = once(checked.extras);
    if (entry.problems.length) entry.outcome = 'failed';
  }
  const count = outcome => results.filter(entry => entry.outcome === outcome).length;
  return { base, reads: results.length, passed: count('passed'), failed: count('failed'), skipped: count('skipped'), undocumented: results.reduce((sum, entry) => sum + entry.extras.length, 0), results };
}

const run = async () => {
  const { values } = parseArgs({ options: { url: { type: 'string', default: 'http://127.0.0.1:4317' }, spec: { type: 'string' }, json: { type: 'boolean' }, strict: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (values.help) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).map(line => line.replace(/^\/\/ ?/, '')).join('\n')); return 0; }
  const spec = JSON.parse(readFileSync(values.spec ?? fileURLToPath(new URL('../server-assets/openapi.json', import.meta.url)), 'utf8'));
  const report = await checkApi({ base: values.url.replace(/\/$/, ''), spec });
  const bad = report.failed + (values.strict ? report.undocumented : 0);
  if (values.json) { console.log(JSON.stringify(report, null, 2)); return bad ? 1 : 0; }
  for (const entry of report.results) {
    if (entry.outcome === 'failed') { console.log(`FAIL  GET ${entry.path}`); for (const problem of entry.problems.slice(0, 8)) console.log(`        ${problem}`); if (entry.problems.length > 8) console.log(`        and ${entry.problems.length - 8} more`); }
    else if (entry.outcome === 'skipped') console.log(`skip  GET ${entry.path}: ${entry.why}`);
    else console.log(`ok    GET ${entry.path}`);
    for (const extra of entry.extras.slice(0, 6)) console.log(`        not in the contract: ${extra}`);
  }
  console.log(`\n${report.reads} reads against ${report.base}: ${report.passed} passed, ${report.failed} failed, ${report.skipped} skipped. ${report.undocumented} field${report.undocumented === 1 ? '' : 's'} the contract doesn't mention.`);
  return bad ? 1 : 0;
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await run();
