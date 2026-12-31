import { useEffect, useMemo, useState } from 'react';
import {
  AUTOMATION_SAMPLE_COUNT, AUTOMATION_SAMPLES, CHAT_SAMPLE_COUNT, CHAT_SAMPLES, rememberShown, sampleRequests, searchCostsNothing,
  type SampleContext, type SampleRequest,
} from '../../../src/core/sample-requests.ts';
import { effectiveTheme, storedTheme, systemPrefersDark } from './theme.ts';
import type { AgentRuntimeStatus } from './types.ts';

export type SamplePool = 'chat' | 'automation';

const POOLS: Record<SamplePool, { samples: readonly SampleRequest[]; count: number }> = {
  chat: { samples: CHAT_SAMPLES, count: CHAT_SAMPLE_COUNT },
  automation: { samples: AUTOMATION_SAMPLES, count: AUTOMATION_SAMPLE_COUNT },
};

/** Which requests were shown on this computer, newest first, so the next new chat shows others. */
const KEY = 'fn-internet.sample-requests';
type Shown = Record<SamplePool, string[]>;

function loadShown(): Shown {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Record<SamplePool, unknown>>;
    const ids = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
    return { chat: ids(stored.chat), automation: ids(stored.automation) };
  } catch {
    return { chat: [], automation: [] };
  }
}

function saveShown(pool: SamplePool, ids: string[]): void {
  try { localStorage.setItem(KEY, JSON.stringify({ ...loadShown(), [pool]: ids })); } catch { /* The next chat may show some of these again. */ }
}

/** What a new chat knows of the library and the agent, for which requests can work. */
export function sampleContext(kinds: ReadonlySet<string>, readable: readonly string[], runtime: AgentRuntimeStatus | undefined): SampleContext {
  return { kinds, readable, freeSearch: searchCostsNothing(runtime), dark: effectiveTheme(storedTheme(), systemPrefersDark()) === 'dark' };
}

const opening = (open: boolean) => ({ open, seed: Math.floor(Math.random() * 2 ** 32), shown: loadShown() });

/**
 * The requests a blank chat offers. They're picked when a blank chat opens (`open` turns true), from the ones shown
 * least recently, and kept until the next one opens, so they don't change while the person is looking, as the view
 * redraws, or for the moment a sent request takes to become its chat. Only a change in what can work picks again, from
 * the same seed and the same history. They count as shown only while `showing`.
 */
export function useSampleRequests(pool: SamplePool, context: SampleContext, open: boolean, showing: boolean): string[] {
  const [opened, setOpened] = useState(() => opening(open));
  if (opened.open !== open) setOpened(open ? opening(true) : { ...opened, open: false });
  const fits = [pool, [...context.kinds].sort().join(','), [...context.readable].sort().join(','), context.freeSearch, context.dark].join('|');
  // `fits` says everything about `context` that the pick reads.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const picked = useMemo(() => sampleRequests(POOLS[pool].samples, context, { count: POOLS[pool].count, seed: opened.seed, recent: opened.shown[pool] }), [fits, opened.seed, opened.shown]);
  useEffect(() => { if (showing) saveShown(pool, rememberShown(opened.shown[pool], picked)); }, [showing, opened.shown, pool, picked]);
  return picked.map(sample => sample.text);
}
