import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { SCHEMA_VERSION } from '../dist/core/schema.js';

const TOKEN = 'a'.repeat(43);
const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };
const MODELS = [
  { id: 'default', name: 'Default (recommended)', description: 'The default', isDefault: true },
  { id: 'large', name: 'Large', description: 'Uses a plan faster', isDefault: false },
  { id: 'small', name: 'Small', description: null, isDefault: false },
];

function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-models-'))));
  const service = new InternetService(dir, []);
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { dir, service };
}

const say = { say: 'Answered.' };

async function ask(agent, input, author) {
  const run = await agent.begin(input, author);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return events;
}

test('a person chooses from what the CLI lists, and the chat keeps it', async t => {
  const { service } = library(t);
  const runtime = new ScriptedRuntime([[say], [say], [say], [say]], { models: MODELS });
  const agent = new Agent(service, { runtimes: [runtime] });

  const first = await ask(agent, { question: 'Hello', model: 'large' });
  const started = first.find(event => event.type === 'started');
  const chatId = started.chatId;
  assert.equal(started.model, 'large');
  assert.equal(runtime.inputs[0].model, 'large');
  assert.equal(agent.readChat(chatId, { limit: 10, offset: 0 }).chat.model, 'large');
  assert.equal(agent.readChat(chatId, { limit: 10, offset: 0 }).messages.items.at(-1).model, 'large', 'the record says what answered');

  await ask(agent, { chatId, question: 'And again' });
  assert.equal(runtime.inputs[1].model, 'large', 'leaving it out keeps what the chat has');

  await ask(agent, { chatId, question: 'Smaller', model: 'small' });
  assert.equal(runtime.inputs[2].model, 'small');

  await ask(agent, { chatId, question: 'Back', model: null });
  assert.equal(runtime.inputs[3].model, null);
  assert.equal(agent.readChat(chatId, { limit: 10, offset: 0 }).chat.model, null);
  assert.equal(runtime.modelsAsked, 1, 'the CLI is only started once to ask');
});

test('nothing but a listed model gets through, and a refusal starts nothing', async t => {
  const { service } = library(t);
  const runtime = new ScriptedRuntime([[say]], { models: MODELS });
  const agent = new Agent(service, { runtimes: [runtime] });
  await assert.rejects(ask(agent, { question: 'Hello', model: 'made-up' }), /not available/);
  for (const model of ['--dangerously-skip-permissions', '-p', '', 'a b', 'a;b', 'x'.repeat(101), 7]) {
    await assert.rejects(ask(agent, { question: 'Hello', model }), undefined, String(model));
  }
  assert.equal(runtime.inputs.length, 0);
  assert.equal(agent.status !== undefined, true);
  assert.equal((await agent.status()).busy, false, 'a refusal leaves the agent free');
});

test('only a person can choose, and a program keeps what the chat has', async t => {
  const { service } = library(t);
  const runtime = new ScriptedRuntime([[say], [say]], { models: MODELS });
  const agent = new Agent(service, { runtimes: [runtime] });
  await assert.rejects(ask(agent, { question: 'Hello', model: 'large' }, 'program'), /Only a person/);
  await assert.rejects(ask(agent, { question: 'Hello', model: null }, 'program'), /Only a person/);
  assert.equal(runtime.inputs.length, 0);
  const chatId = (await ask(agent, { question: 'Hello', model: 'large' })).find(event => event.type === 'started').chatId;
  await ask(agent, { chatId, question: 'From a program' }, 'program');
  assert.equal(runtime.inputs[1].model, 'large');
});

test('a chat whose model has gone goes back to the default, and a failed list doesn\'t get in the way', async t => {
  const { service } = library(t);
  let list = MODELS;
  const runtime = new ScriptedRuntime([[say], [say]], { models: MODELS });
  runtime.models = async () => { if (list instanceof Error) throw list; return list; };
  const agent = new Agent(service, { runtimes: [runtime] });
  const chatId = (await ask(agent, { question: 'Hello', model: 'large' })).find(event => event.type === 'started').chatId;

  list = MODELS.filter(model => model.id !== 'large');
  const fresh = new Agent(service, { runtimes: [runtime] });
  await ask(fresh, { chatId, question: 'Still there?' });
  assert.equal(runtime.inputs[1].model, null);
  assert.equal(fresh.readChat(chatId, { limit: 10, offset: 0 }).chat.model, null);

  const failing = new ScriptedRuntime([[say], [say], [say]], { models: new Error('The CLI is broken.') });
  const broken = new Agent(service, { runtimes: [failing] });
  assert.deepEqual(await broken.models(), { runtime: 'scripted', available: false, items: [] });
  await ask(broken, { question: 'Hello' });
  await ask(broken, { question: 'Hello', model: null });
  assert.deepEqual(failing.inputs.map(input => input.model), [null, null], 'the default still works');
  await assert.rejects(ask(broken, { question: 'Hello', model: 'large' }), /not available/);
  assert.equal(failing.modelsAsked, 1, 'a failure isn\'t retried on every question');

  const silent = new ScriptedRuntime([[say]]);
  const noList = new Agent(service, { runtimes: [silent] });
  assert.equal((await noList.models()).available, false);
  await ask(noList, { question: 'Hello' });
  assert.equal(silent.inputs[0].model, null);
});

test('sending what a chat already has isn\'t a new choice, and the default isn\'t a choice at all', async t => {
  const { service } = library(t);
  const runtime = new ScriptedRuntime([[say], [say], [say]], { models: MODELS });
  let list = MODELS;
  runtime.models = async () => list;
  const agent = new Agent(service, { runtimes: [runtime] });
  const chatId = (await ask(agent, { question: 'Hello', model: 'large' })).find(event => event.type === 'started').chatId;

  // What the window does when the CLI stops listing a chat's model.
  list = MODELS.filter(model => model.id !== 'large');
  const fresh = new Agent(service, { runtimes: [runtime] });
  await ask(fresh, { chatId, question: 'Still there?', model: 'large' });
  assert.equal(runtime.inputs[1].model, null);
  assert.equal(fresh.readChat(chatId, { limit: 10, offset: 0 }).chat.model, null);

  await ask(fresh, { chatId, question: 'Default please', model: 'default' });
  assert.equal(runtime.inputs[2].model, null, 'a CLI doesn\'t have to accept its default row as a name');
  assert.equal(fresh.readChat(chatId, { limit: 10, offset: 0 }).chat.model, null);
});

test('listing doesn\'t hold the agent, and a person who left before it started is heard', async t => {
  const { service } = library(t);
  const runtime = new ScriptedRuntime([[say, { hang: true }]], { models: MODELS });
  let answer;
  runtime.models = () => new Promise(resolve => { answer = () => resolve(MODELS); });
  const agent = new Agent(service, { runtimes: [runtime] });
  const server = createWebServer(service, { agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.listening ? closeWebServer(server) : undefined);
  const { port } = server.address();
  const { id } = await agent.createChat({});
  const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1/agent/chats/${id}/messages`, method: 'POST', headers: { 'x-fn-internet-agent': TOKEN, 'x-fn-internet': '1', 'content-type': 'application/json' } });
  request.on('error', () => undefined);
  request.end(JSON.stringify({ question: 'Hello', model: 'large' }));
  while (!answer) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await agent.status()).busy, false, 'it isn\'t holding the agent yet');
  request.destroy();
  await new Promise(resolve => setTimeout(resolve, 50));
  answer();
  for (let tries = 0; tries < 200 && runtime.stopped === 0 && (await agent.status()).busy; tries++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await agent.status()).busy, false, 'nobody is left listening, so it stops');
});

test('an odd row from the CLI is left out rather than offered', async t => {
  const { service } = library(t);
  const runtime = new ScriptedRuntime([], { models: [MODELS[1], { id: '--inject', name: 'Bad', description: null, isDefault: false }, { id: 'no-name', name: '', description: null, isDefault: false }, { id: 'extra', name: 'Extra', description: 'x'.repeat(501), isDefault: false }] });
  const agent = new Agent(service, { runtimes: [runtime] });
  assert.deepEqual((await agent.models()).items.map(item => item.id), ['large']);
  await assert.rejects(agent.models({ runtime: 'nope' }), /not available/);
});

test('over the API, a paired device can see the list, and only one that can approve can choose', async t => {
  const { service } = library(t);
  const runtime = new ScriptedRuntime([[say], [say], [say]], { models: MODELS });
  const agent = new Agent(service, { runtimes: [runtime] });
  const server = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}`, agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.listening ? closeWebServer(server) : undefined);
  const call = (path, { method = 'GET', body, as } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path: `/api/v1${path}`, method, headers: {
      ...(as === undefined ? { 'x-fn-internet-agent': TOKEN } : { ...TAILNET, ...(as ? { 'x-fn-internet-agent': as } : {}) }),
      ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }),
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString(); let json; try { json = JSON.parse(text); } catch { /* A stream. */ } resolve({ status: response.statusCode, text, json }); });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const pair = async canApprove => {
    const { json: { code } } = await call('/agent/devices/pairing', { method: 'POST', body: { canApprove } });
    return (await call('/agent/devices/pair', { method: 'POST', body: { code }, as: null })).json.token;
  };
  const chat = async as => (await call('/agent/chats', { method: 'POST', body: {}, as })).json.id;

  assert.deepEqual((await call('/agent/models')).json.items, MODELS);
  assert.equal((await call('/agent/models?runtime=scripted')).json.runtime, 'scripted');
  assert.equal((await call('/agent/models?runtime=nope')).status, 400);
  assert.equal((await call('/agent/models?other=1')).status, 400);
  assert.equal((await call('/agent/models', { as: null })).status, 401, 'not without pairing');

  const readOnly = await pair(false);
  assert.equal((await call('/agent/models', { as: readOnly })).json.items.length, 3);
  assert.equal((await call(`/agent/chats/${await chat(readOnly)}/messages`, { method: 'POST', body: { question: 'Hi', model: 'large' }, as: readOnly })).status, 403);
  assert.equal(runtime.inputs.length, 0);

  const trusted = await pair(true);
  const chosen = await call(`/agent/chats/${await chat(trusted)}/messages`, { method: 'POST', body: { question: 'Hi', model: 'large' }, as: trusted });
  assert.equal(chosen.status, 200);
  assert.equal(runtime.inputs[0].model, 'large');
  const here = await chat();
  assert.equal((await call(`/agent/chats/${here}/messages`, { method: 'POST', body: { question: 'Hi', model: 'small' } })).status, 200);
  assert.equal(runtime.inputs[1].model, 'small');
  assert.equal((await call(`/agent/chats/${here}`)).json.chat.model, 'small');
  assert.equal((await call('/agent/chats')).json.items.find(entry => entry.id === here).model, 'small');
});

test('a chat\'s model survives an export, and an old export still imports', async t => {
  const { service } = library(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[say]], { models: MODELS })] });
  const chatId = (await ask(agent, { question: 'Hello', model: 'large' })).find(event => event.type === 'started').chatId;
  const lines = [...agent.exportChats({ chatId })];
  const record = lines.find(line => line.chat);
  assert.equal(record.chat.model, 'large');
  assert.equal(record.messages.at(-1).model, 'large');

  const other = library(t);
  const importer = new Agent(other.service, { runtimes: [] });
  const old = { ...record, chat: { ...record.chat }, messages: record.messages.map(({ model: _model, ...message }) => message) };
  delete old.chat.model;
  async function* source() { yield JSON.stringify(lines[0]); yield JSON.stringify(old); }
  const result = await importer.importChats(source());
  assert.equal(result.imported, 1, JSON.stringify(result));
  assert.equal(importer.readChat(chatId, { limit: 10, offset: 0 }).chat.model, null);

  // A file can say what answered, but it doesn't get to choose what answers next.
  const third = library(t);
  const runtime = new ScriptedRuntime([[say]], { models: MODELS });
  const receiving = new Agent(third.service, { runtimes: [runtime] });
  async function* full() { yield JSON.stringify(lines[0]); yield JSON.stringify(record); }
  assert.equal((await receiving.importChats(full())).imported, 1);
  const read = receiving.readChat(chatId, { limit: 10, offset: 0 });
  assert.equal(read.chat.model, null);
  assert.equal(read.messages.items.at(-1).model, 'large', 'the record stays');
  await ask(receiving, { chatId, question: 'Hello again' });
  assert.equal(runtime.inputs[0].model, null);
});

test('a new library ends on the newest schema', async t => {
  const { dir, service } = library(t);
  service.close();
  const check = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  check.close();
});

test('the CLI has nothing to list when no agent can say, and rejects a made-up model', async t => {
  const { dir, service } = library(t);
  service.close();
  await assert.rejects(runCli(['--data-dir', dir, 'agent', 'models', '--runtime', 'nope']), /not available/);
});
