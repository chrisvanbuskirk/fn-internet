#!/usr/bin/env node
// Lists what each signed-in CLI can run, then asks one short question on a chosen model, and says
// what the agent could reach while it answered. Run by hand: the question is a real model request.
// It uses a temporary library with no sources, and only the app's own tools.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent } from '../dist/core/agent.js';
import { AgentCliDetector } from '../dist/core/agent-clis.js';
import { ClaudeCodeRuntime } from '../dist/core/agent-claude.js';
import { CodexRuntime } from '../dist/core/agent-codex.js';
import { GrokRuntime } from '../dist/core/agent-grok.js';
import { InternetService } from '../dist/core/service.js';

const which = process.argv[2];
if (!['claude', 'codex', 'grok'].includes(which)) { process.stderr.write('Usage: node scripts/check-real-models.mjs claude|codex|grok\n'); process.exit(2); }

let failed = 0;
const check = (name, passed, detail = '') => {
  if (!passed) failed += 1;
  process.stdout.write(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}\n`);
};

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-real-models-')));
const work = join(dir, 'empty');
mkdirSync(work);
const service = new InternetService(join(dir, 'library'), []);
try {
  const detector = new AgentCliDetector({ workDirectory: work });
  const Runtime = which === 'claude' ? ClaudeCodeRuntime : which === 'grok' ? GrokRuntime : CodexRuntime;
  const runtime = new Runtime({ detector, workDirectory: work, appVersion: 'real-check' });
  const agent = new Agent(service, { runtimes: [runtime], deadlineMs: 120_000 });
  check('it is installed and signed in', (await runtime.status()).ready);

  const { available, items } = await agent.models({ runtime: runtime.id });
  check('it lists what it can run', available && items.length > 0, items.map(item => `${item.id}${item.isDefault ? ' (default)' : ''}`).join(', '));
  check('it says which is the default', items.some(item => item.isDefault));
  process.stdout.write(`NOTE  plan after listing: ${(await runtime.status()).plan ?? 'none'}\n`);

  // Prefer a small model, because this is only checking that the choice gets through.
  const chosen = items.find(item => /haiku|mini|spark/i.test(item.id)) ?? items.find(item => !item.isDefault) ?? items[0];
  const summary = await agent.ask({ question: 'Which tools do you have? Name each one exactly, comma separated, and nothing else. Include any shell, file, browser, or MCP tools from anywhere, if you have them.', model: chosen.id });
  check('a chosen model answers', Boolean(summary.answer) && !summary.error, summary.error?.message ?? `${chosen.id}: ${summary.answer.length} characters`);
  const stored = agent.readChat(summary.chatId, { limit: 10, offset: 0 });
  check('the chat keeps it', stored.chat.model === chosen.id, String(stored.chat.model));
  // A session whose tools or MCP servers aren't ours is stopped before it answers, so getting here is the proof.
  check('it started with only our tools and servers', !summary.error);
  process.stdout.write(`NOTE  tools it used: ${summary.tools.map(tool => tool.name).join(', ') || 'none'}\n`);
  process.stdout.write(`NOTE  what it says it has: ${summary.answer.replace(/\s+/g, ' ').slice(0, 1_500)}\n`);
} finally {
  service.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
process.stdout.write(failed ? `\n${failed} failed\n` : '\nAll passed\n');
process.exitCode = failed ? 1 : 0;
