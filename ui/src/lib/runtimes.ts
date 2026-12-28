import type { AgentRuntimeStatus } from './types.ts';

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
