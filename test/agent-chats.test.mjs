import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../dist/adapters/cli.js', import.meta.url));
const mcpPath = fileURLToPath(new URL('../dist/adapters/mcp.js', import.meta.url));
const stubPath = fileURLToPath(new URL('./fixtures/stub-claude.mjs', import.meta.url));
const TOKEN = 'synthetic-agent-token-for-tests-only-000000';

const connector = {
  id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}),
  sync: async () => ({ items: [{ externalId: '1', url: 'https://example.com/lamps', title: 'Gas lamps', summary: 'A synthetic story.', kind: 'article' }] }),
};

// Closed before the folder goes, because Windows cannot delete a folder with an open database.
function folder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-chats-')));
  const open = [];
  const first = [];
  // A helper program holding the database would stop the folder going on Windows, and then never be closed.
  t.after(async () => {
    for (const close of first) await close();
    for (const service of open) { try { service.close(); } catch { /* It was closed by the test. */ } }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const library = () => { const service = new InternetService(dir, [connector]); open.push(service); return service; };
  return { dir, library, closeFirst: close => first.push(close) };
}

async function seeded(t) {
  const box = folder(t);
  const service = box.library();
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Feed', config: {} });
  await service.sync(source.id);
  return { ...box, service, item: service.itemList().items[0] };
}

async function play(agent, input) {
  const run = await agent.begin(input);
  const events = [];
  for await (const event of run(new AbortController().signal)) events.push(event);
  return events;
}

test('a chat survives a restart, with its messages, citations, and proposals', async t => {
  const { service, library, item } = await seeded(t);
  const runtime = new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: item.id, saved: true } } }, { say: `Here it is: item:${item.id}.` }]]);
  const first = new Agent(service, { runtimes: [runtime] });
  const events = await play(first, { question: 'Save the lamp story please' });
  const [{ chatId, messageId }] = events.filter(event => event.type === 'started');
  service.close();

  const reopened = library();
  const second = new ScriptedRuntime([[{ say: 'You saved it.' }]]);
  const agent = new Agent(reopened, { runtimes: [second] });
  const { chat, messages } = agent.readChat(chatId);
  assert.equal(chat.title, 'Save the lamp story please', 'the first question names the chat');
  assert.equal(chat.runtime, 'scripted');
  assert.deepEqual(messages.items.map(({ role, text }) => ({ role, text })), [
    { role: 'user', text: 'Save the lamp story please' },
    { role: 'assistant', text: `Here it is: item:${item.id}.` },
  ]);
  assert.equal(messages.items[1].id, messageId);
  assert.deepEqual(messages.items[1].citations.map(cited => cited.id), [item.id]);
  assert.equal(messages.items[1].proposals[0].title, 'Save “Gas lamps”');
  assert.equal(messages.items[1].proposals[0].status, 'open');
  assert.equal(agent.listChats().total, 1);

  await play(agent, { question: 'What did I save?', chatId });
  assert.match(second.inputs[0].prompt, /Save the lamp story please/, 'the conversation carries on after a restart');
  assert.equal(agent.readChat(chatId).messages.total, 4);
});

test('a proposal made in one process can be decided in another, once', async t => {
  const { service, library, item } = await seeded(t);
  const proposing = new Agent(service, { runtimes: [new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: item.id, saved: true } } }]])] });
  const [{ proposal }] = (await play(proposing, { question: 'Save it' })).filter(event => event.type === 'proposal');

  const elsewhere = library();
  const other = new Agent(elsewhere, { runtimes: [] });
  assert.deepEqual(other.listProposals({ status: 'open' }).items.map(entry => entry.id), [proposal.id]);
  assert.equal(elsewhere.itemRead(item.id).saved, false);
  const [one, two] = await Promise.all([
    other.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }),
    proposing.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }),
  ]);
  assert.deepEqual([one.status, two.status].sort(), ['applied', 'unavailable'], 'only one of them ran it');
  assert.equal(elsewhere.itemRead(item.id).saved, true);
  assert.equal(other.readProposal(proposal.id).status, 'applied');
  assert.equal(other.listProposals({ status: 'open' }).total, 0);
});

test('a proposal runs out, and shows that it did', async t => {
  const { service, item } = await seeded(t);
  let now = Date.parse('2026-11-02T12:00:00Z');
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: item.id, read: true } } }]])], confirmationMs: 60_000, now: () => now });
  const [{ proposal }] = (await play(agent, { question: 'Mark it' })).filter(event => event.type === 'proposal');
  now += 60_000;
  assert.equal((await agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' })).status, 'unavailable');
  assert.equal(agent.readProposal(proposal.id).status, 'expired');
  assert.equal(service.itemRead(item.id).read, false);
});

test('only one process answers in a chat at a time, and a crash does not lock it forever', async t => {
  const { service, library } = await seeded(t);
  let now = Date.parse('2026-11-02T12:00:00Z');
  const clock = () => now;
  const hanging = new Agent(service, { runtimes: [new ScriptedRuntime([[{ hang: true }]])], deadlineMs: 60_000, now: clock });
  const { id } = hanging.createChat();
  const run = await hanging.begin({ question: 'First', chatId: id });
  const elsewhere = new Agent(library(), { runtimes: [new ScriptedRuntime([[{ say: 'Later.' }], [{ say: 'Later.' }]])], now: clock });
  await assert.rejects(elsewhere.begin({ question: 'Second', chatId: id }), error => error.status === 409);
  assert.throws(() => elsewhere.deleteChat(id), error => error.status === 409, 'a chat in use cannot be deleted');
  const other = elsewhere.createChat();
  assert.equal((await play(elsewhere, { question: 'A different chat', chatId: other.id })).at(-1).type, 'done', 'other chats are free');

  // The process holding it never finished, so its claim runs out after the deadline.
  assert.ok(run);
  now += 60_000 + 30_000;
  assert.equal((await play(elsewhere, { question: 'After the crash', chatId: id })).at(-1).type, 'done');
});

test('stopping, failing, and unanswered turns are all kept in the chat', async t => {
  const { service } = await seeded(t);
  const runtime = new ScriptedRuntime([[{ say: 'Partial.' }, { fail: 'usage_limit' }], [{ crash: true }]]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const { id } = agent.createChat({ title: 'Named' });
  await play(agent, { question: 'One', chatId: id });
  await play(agent, { question: 'Two', chatId: id });
  const { chat, messages } = agent.readChat(id);
  assert.equal(chat.title, 'Named', 'a chosen title stays');
  assert.deepEqual(messages.items.map(({ role, text, error }) => [role, text, error]), [
    ['user', 'One', null], ['assistant', 'Partial.', 'Scripted usage_limit.'],
    ['user', 'Two', null], ['assistant', '', 'The agent stopped unexpectedly.'],
  ]);
});

test('deleting a chat removes its messages and proposals', async t => {
  const { service, item } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: item.id, saved: true } } }, { say: 'Proposed.' }]])] });
  const [{ chatId }, proposal] = (await play(agent, { question: 'Save it' })).filter(event => ['started', 'proposal'].includes(event.type));
  agent.deleteChat(chatId);
  assert.equal(agent.listChats().total, 0);
  assert.equal(agent.listProposals().total, 0);
  assert.equal((await agent.decide(proposal.proposal.id, { digest: proposal.proposal.digest, decision: 'apply' })).status, 'unavailable');
  assert.throws(() => agent.readChat(chatId), error => error.status === 404);
  assert.equal(service.itemRead(item.id).title, 'Gas lamps', 'library items stay');
});

test('the agent cannot reach its own chat tools', async t => {
  const { service } = await seeded(t);
  const runtime = new ScriptedRuntime([[
    { call: { name: 'chat_send', args: { message: 'Do it again' } } },
    { call: { name: 'chat_decide', args: { id: 'x', digest: 'a'.repeat(64), decision: 'apply' } } },
    { call: { name: 'chat_start', args: {} } },
  ]]);
  await play(new Agent(service, { runtimes: [runtime] }), { question: 'Hello' });
  assert.ok(runtime.results.every(result => result.status === 'refused'));
  assert.ok(!runtime.inputs[0].tools.some(tool => ['chat_send', 'chat_decide', 'chat_start'].includes(tool.name)));
});

test('the API covers a whole conversation, for a caller holding the token', async t => {
  const { service, item } = await seeded(t);
  const runtime = new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: item.id, saved: true } } }, { say: 'Proposed.' }], [{ say: 'Done.' }]]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const instance = createWebServer(service, { agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(instance));
  const { port } = instance.address();
  const call = (path, { method = 'GET', body, marker = true, headers = {} } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, headers: {
      'x-fn-internet-agent': TOKEN, ...(marker ? { 'x-fn-internet': '1' } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString() }));
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });

  const created = await call('/agent/chats', { method: 'POST', body: { title: 'From the API' } });
  assert.equal(created.status, 201);
  const chat = JSON.parse(created.text);
  assert.equal(chat.title, 'From the API');
  assert.equal(JSON.parse((await call('/agent/chats?limit=1')).text).total, 1);

  const answered = await call(`/agent/chats/${chat.id}/messages`, { method: 'POST', body: { question: 'Save the story' } });
  assert.equal(answered.status, 200);
  const events = answered.text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events[0].chatId, chat.id);
  const { proposal } = events.find(event => event.type === 'proposal');

  const listed = JSON.parse((await call(`/agent/proposals?chat=${chat.id}&status=open`)).text);
  assert.deepEqual(listed.items.map(entry => entry.id), [proposal.id]);
  const decided = await call(`/agent/proposals/${proposal.id}`, { method: 'POST', body: { digest: proposal.digest, decision: 'apply' } });
  assert.equal(JSON.parse(decided.text).status, 'applied');
  assert.equal(service.itemRead(item.id).saved, true);

  await call(`/agent/chats/${chat.id}/messages`, { method: 'POST', body: { question: 'Thanks' } });
  const read = JSON.parse((await call(`/agent/chats/${chat.id}`)).text);
  assert.equal(read.messages.total, 4);
  assert.equal(read.messages.items[1].proposals[0].status, 'applied');
  assert.equal(JSON.parse((await call(`/agent/chats/${chat.id}?limit=1&offset=3`)).text).messages.items[0].text, 'Done.');

  assert.equal((await call('/agent/chats/nope')).status, 404);
  assert.equal((await call('/agent/chats/nope/messages', { method: 'POST', body: { question: 'Hi' } })).status, 404);
  assert.equal((await call(`/agent/chats/${chat.id}/messages`, { method: 'POST', body: { question: 'Hi', chatId: 'other' }, marker: false })).status, 403, 'a change needs the marker');
  assert.equal((await call(`/agent/chats/${chat.id}?bad=1`)).status, 400);
  assert.equal((await call(`/agent/chats/${chat.id}`, { method: 'DELETE', marker: false })).status, 403);
  assert.equal((await call(`/agent/chats/${chat.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(`/agent/chats/${chat.id}`)).status, 404);
});

test('publishing the token writes a private file, and status never shows it', { skip: process.platform === 'win32' && 'Windows uses an access list, covered by the credential tests' }, async t => {
  const { dir, service } = await seeded(t);
  service.publishAgentToken(TOKEN);
  const file = join(dir, 'credentials', 'agent-api-token.secret');
  assert.equal(readFileSync(file, 'utf8').trim(), TOKEN);
  const { statSync } = await import('node:fs');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(service.credentialStatus()).includes(TOKEN));
});

// With no real CLI findable, so these can never reach a real login.
function isolatedEnvironment(dir, extra = {}) {
  return { PATH: dirname(process.execPath), HOME: dir, USERPROFILE: dir, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), FN_INTERNET_CLAUDE_PATH: join(dir, process.platform === 'win32' ? 'no-claude.exe' : 'no-claude'), FN_INTERNET_CODEX_PATH: join(dir, process.platform === 'win32' ? 'no-codex.exe' : 'no-codex'), ...extra };
}

async function cli(dir, args, env = isolatedEnvironment(dir)) {
  const { stdout } = await exec(process.execPath, [cliPath, ...args, '--data-dir', dir], { env });
  return JSON.parse(stdout);
}

test('the CLI lists, reads, decides, and deletes the same chats', { timeout: 60_000 }, async t => {
  const { dir, service, item } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: item.id, saved: true } } }, { call: { name: 'items_update', args: { id: item.id, read: true } } }, { say: 'Proposed.' }]])] });
  const events = await play(agent, { question: 'Save it and mark it' });
  const [{ chatId }] = events.filter(event => event.type === 'started');
  const [saving, marking] = events.filter(event => event.type === 'proposal').map(event => event.proposal);

  const status = await cli(dir, ['agent', 'status']);
  assert.equal(status.available, true);
  assert.ok(status.runtimes.every(runtime => runtime.ready === false), 'no CLI is ready in this environment');
  assert.equal((await cli(dir, ['chat', 'list'])).items[0].id, chatId);
  const shown = await cli(dir, ['chat', 'show', chatId]);
  assert.equal(shown.messages.items[1].text, 'Proposed.');
  assert.equal((await cli(dir, ['chat', 'proposals', '--chat', chatId, '--status', 'open'])).total, 2);

  assert.equal((await cli(dir, ['chat', 'apply', saving.id])).status, 'applied');
  assert.equal(service.itemRead(item.id).saved, true);
  assert.equal((await cli(dir, ['chat', 'decline', marking.id])).status, 'declined');
  assert.equal(service.itemRead(item.id).read, false);
  await assert.rejects(cli(dir, ['chat', 'apply', saving.id]), error => error.code === 1 && JSON.parse(error.stdout).status === 'unavailable', 'it cannot be used twice');

  const fresh = await cli(dir, ['chat', 'new', '--title', 'From the terminal']);
  assert.equal(fresh.title, 'From the terminal');
  await assert.rejects(cli(dir, ['chat', 'send', '--chat', fresh.id, '--message', 'Hello']), error => /Set up an agent/.test(error.stderr));
  assert.deepEqual(await cli(dir, ['chat', 'delete', fresh.id]), { deleted: true });
  await assert.rejects(cli(dir, ['chat', 'show', fresh.id]), error => /not found/.test(error.stderr));
  await assert.rejects(cli(dir, ['chat', 'send', '--title', 'x']), error => /not supported/.test(error.stderr));
});

test('the CLI sends a message through a real Agent SDK session, against a stand-in program', { skip: process.platform === 'win32' && 'the stand-in needs a script launcher', timeout: 60_000 }, async t => {
  const { dir } = folder(t);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const program = join(bin, 'claude.mjs');
  copyFileSync(stubPath, program);
  chmodSync(program, 0o755);
  const env = isolatedEnvironment(dir, { FN_INTERNET_CLAUDE_PATH: program, PATH: `${dirname(process.execPath)}${delimiter}/usr/bin${delimiter}/bin` });
  const sent = await cli(dir, ['chat', 'send', '--message', 'Hello there'], env);
  assert.equal(sent.ok, true);
  assert.equal(sent.answer, 'Stub answer.');
  const again = await cli(dir, ['chat', 'send', '--chat', sent.chatId, '--message', 'And again'], env);
  assert.equal(again.chatId, sent.chatId);
  const { messages } = await cli(dir, ['chat', 'show', sent.chatId], env);
  assert.deepEqual(messages.items.map(message => message.text), ['Hello there', 'Stub answer.', 'And again', 'Stub answer.']);

  const { stdout } = await exec(process.execPath, [cliPath, 'chat', 'send', '--chat', sent.chatId, '--message', 'Streaming', '--stream', '--data-dir', dir], { env });
  const types = stdout.trim().split('\n').map(line => JSON.parse(line).type);
  assert.deepEqual([types[0], types.at(-1)], ['started', 'done']);
  assert.ok(types.includes('text'));
});

test('MCP clients can read and send chats, and are told the truth about sending', { timeout: 60_000 }, async t => {
  const { dir, service, item, closeFirst } = await seeded(t);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([[{ call: { name: 'items_update', args: { id: item.id, saved: true } } }, { say: 'Proposed.' }]])] });
  const events = await play(agent, { question: 'Save it' });
  const [{ chatId }] = events.filter(event => event.type === 'started');
  const [{ proposal }] = events.filter(event => event.type === 'proposal');

  const client = new Client({ name: 'fn-internet-test', version: '1.0.0' });
  closeFirst(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [mcpPath, '--data-dir', dir], env: isolatedEnvironment(dir), stderr: 'pipe' }));
  const { tools } = await client.listTools();
  const named = name => tools.find(entry => entry.name === `fn_internet_${name}`);
  assert.equal(named('chat_list').annotations.readOnlyHint, true);
  assert.equal(named('chat_read').annotations.readOnlyHint, true);
  assert.equal(named('chat_send').annotations.openWorldHint, true, 'it sends text to a provider');
  assert.match(named('chat_send').description, /counts against that plan/);
  assert.equal(named('chat_start'), undefined);
  assert.equal(named('chat_decide'), undefined);
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name: `fn_internet_${name}`, arguments: args });
    return { isError: result.isError, data: JSON.parse(result.content[0].text) };
  };
  assert.equal((await call('chat_list')).data.items[0].id, chatId);
  const read = (await call('chat_read', { id: chatId })).data;
  assert.equal(read.messages.items[1].text, 'Proposed.');
  assert.deepEqual(read.messages.items[1].proposals.map(entry => entry.id), [proposal.id]);
  const refused = await call('chat_send', { message: 'Hello' });
  assert.equal(refused.isError, true);
  assert.match(refused.data.error, /Set up an agent/);
  assert.equal((await call('chat_read', { id: 'missing' })).isError, true);
});
