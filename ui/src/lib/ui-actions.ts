import { useSyncExternalStore } from 'react';
import { chooseTheme } from './theme.ts';
import { chooseTextSize } from './text-size.ts';
import type { UiWindowAction } from './types.ts';

export interface CuratedReadingList {
  id: number;
  title: string;
  ids: string[];
}

type UiActionHandler = (action: Exclude<UiWindowAction, { ui: 'appearance' } | { ui: 'show_items' }>) => Promise<void> | void;

let handler: UiActionHandler | null = null;
let readingList: CuratedReadingList | null = null;
let nextListId = 1;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setUiActionHandler(next: UiActionHandler | null): void {
  handler = next;
}

export function useAgentReadingList(): CuratedReadingList | null {
  return useSyncExternalStore(subscribe, () => readingList);
}

export function openAgentReadingList(title: string, ids: string[]): void {
  readingList = { id: nextListId++, title, ids: [...new Set(ids)] };
  notify();
}

export function closeAgentReadingList(): void {
  if (!readingList) return;
  readingList = null;
  notify();
}

/** Dispatches a validated local UI action from the agent (either immediately or after confirming a card). */
export async function dispatchUiAction(action: UiWindowAction): Promise<void> {
  if (action.ui === 'appearance') {
    if (action.theme) chooseTheme(action.theme);
    if (action.textSize) chooseTextSize(action.textSize);
    return;
  }
  if (action.ui === 'show_items') {
    openAgentReadingList(action.title, action.ids);
    return;
  }
  closeAgentReadingList();
  await handler?.(action);
}
