import type { AgentChat, AgentRuntimeStatus, AgentScope, ChatMessage } from './types.ts';

/**
 * The agent in use. One the person picked stays theirs while it isn't ready, so a question never goes to a different
 * company because a sign-in ran out. The first ready one answers only when nothing has been picked, or when what was
 * picked isn't offered here any more.
 */
export function runtimeInUse(runtimes: readonly AgentRuntimeStatus[], chosen: string | null): AgentRuntimeStatus | undefined {
  return (chosen ? runtimes.find(entry => entry.id === chosen) : undefined) ?? runtimes.find(entry => entry.ready);
}

/** Why an agent can't answer. Most reasons already name it. */
export function notReadyReason({ name, problem }: Pick<AgentRuntimeStatus, 'name' | 'problem'>): string {
  if (!problem) return `${name} isn't ready.`;
  return problem.startsWith(name) ? problem : `${name} isn't ready. ${problem}`;
}

/** An ask field puts a question that was never taken back in its box. Everywhere else, only Try again has it. */
export const KEEPS_ITS_WORDS = /^(?:item|section|note|home):/;

export interface RetryTarget {
  question: string;
  scope: AgentScope | null;
  runtime: string;
  model: string | null;
  suggested: boolean;
}

/**
 * Whether a stored assistant message may safely offer Try again, and the exact prompt + scope to resend.
 * Refuses automations, program chats, program-authored or imported user messages (`readUntrusted`), continuations
 * (where the previous message is not a `user` turn), turns that already committed side effects or active/applied cards,
 * unready runtimes, and item-scoped turns whose item has since been removed.
 */
export function storedRetryTarget(
  chat: AgentChat | null,
  messages: readonly ChatMessage[],
  index: number,
  runtimes: readonly AgentRuntimeStatus[],
): RetryTarget | null {
  if (!chat || !chat.runtime || chat.automationId || chat.origin === 'program') return null;
  if (index !== messages.length - 1 || index <= 0) return null;
  const message = messages[index]!;
  if (message.role !== 'assistant' || !message.complete || !message.error) return null;
  if (message.hasSideEffects) return null;
  if (message.proposals.some(card => card.status === 'open' || card.status === 'working' || card.status === 'applied')) return null;
  if (!runtimes.some(entry => entry.id === chat.runtime && entry.ready)) return null;
  const origin = messages[index - 1]!;
  if (origin.role !== 'user' || origin.readUntrusted) return null;
  const scope = origin.scope ?? null;
  if (scope?.kind === 'item' && chat.context?.kind === 'item' && chat.context.itemId === scope.itemId && chat.context.removed) {
    return null;
  }
  return { question: origin.text, scope, runtime: chat.runtime, model: chat.model, suggested: Boolean(origin.chosen) };
}

export interface LiveExchangeForRetry {
  running: boolean;
  started: boolean;
  error: string | null;
  hasSideEffects?: boolean;
  changes?: readonly unknown[];
  proposals: readonly { state: string }[];
  continuations?: readonly unknown[];
  sent: { runtime: string };
}

/** Whether the latest live exchange may safely offer Try again. */
export function canRetryLiveExchange(
  exchange: LiveExchangeForRetry | undefined,
  busy: boolean,
  threadKey: string,
  runtimes: readonly AgentRuntimeStatus[],
): boolean {
  if (!exchange || busy || exchange.running || !exchange.error) return false;
  if (!runtimes.some(entry => entry.id === exchange.sent.runtime && entry.ready)) return false;
  if (exchange.continuations?.length) return false;
  if (exchange.hasSideEffects || exchange.changes?.length) return false;
  if (exchange.proposals.some(proposal => proposal.state === 'open' || proposal.state === 'working' || proposal.state === 'applied')) return false;
  return exchange.started || !KEEPS_ITS_WORDS.test(threadKey);
}
