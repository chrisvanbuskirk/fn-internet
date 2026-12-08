#!/usr/bin/env node
// Stands in for the Claude Code program, with no login and no model. It records how it was
// started and what arrived on stdin, beside itself, then answers in the stream-json format.
import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.argv[2] === '--version') { process.stdout.write('2.1.305 (Claude Code)\n'); process.exit(0); }
if (process.argv[2] === 'auth') { process.stdout.write(`${JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })}\n`); process.exit(0); }

const log = new URL('./stub-claude.log', import.meta.url);
writeFileSync(log, `${JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd() })}\n`);
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const common = { uuid: '00000000-0000-4000-8000-000000000000', session_id: 'stub' };

for await (const line of createInterface({ input: process.stdin })) {
  appendFileSync(log, `${line}\n`);
  const message = JSON.parse(line);
  if (message.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } });
  } else if (message.type === 'user') {
    send({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], permissionMode: 'dontAsk', apiKeySource: 'none', plugins: [], cwd: process.cwd(), model: 'stub', claude_code_version: '0.0.0', slash_commands: [], output_style: 'default', skills: [], ...common });
    send({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Stub answer.' }] }, parent_tool_use_id: null, ...common });
    send({ type: 'result', subtype: 'success', is_error: false, result: 'Stub answer.', num_turns: 1, duration_ms: 1, duration_api_ms: 1, total_cost_usd: 0, usage: {}, modelUsage: {}, permission_denials: [], stop_reason: 'end_turn', ...common });
  }
}
