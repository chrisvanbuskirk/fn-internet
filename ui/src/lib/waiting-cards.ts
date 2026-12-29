import { useEffect, useState } from 'react';
import { agentApi } from './agent.ts';
import { onCardDecided, onTurnEnded } from './live-turn.ts';
import type { AgentChat, AutomationList, Page } from './types.ts';

const LOOK_AGAIN_MS = 30_000;

/** How many cards are waiting in chats, and in the runs of automations. The two are never counted twice. */
export interface WaitingCards { chats: number; automations: number }
const NONE: WaitingCards = { chats: 0, automations: 0 };

const sum = (rows: readonly { waiting: number }[]) => rows.reduce((total, row) => total + row.waiting, 0);

/** Cards waiting for the person, for the sidebar. A scheduled run or a program can make one at any time, so it looks again by itself. */
export function useWaitingCards(epoch: number): WaitingCards {
  const [cards, setCards] = useState(NONE);
  useEffect(() => {
    let current = true;
    let seq = 0;
    const count = () => {
      if (document.visibilityState === 'hidden') return;
      const request = ++seq;
      // The chat list leaves out an automation's runs, which its own page counts.
      void Promise.all([agentApi<Page<AgentChat>>('/agent/chats?limit=100&waiting=true'), agentApi<AutomationList>('/agent/automations')])
        .then(([chats, automations]) => {
          if (!current || request !== seq) return;
          const next = { chats: sum(chats.items), automations: sum(automations.items) };
          setCards(shown => shown.chats === next.chats && shown.automations === next.automations ? shown : next);
        })
        .catch(() => { /* The counts stay as they were. */ });
    };
    count();
    const timer = setInterval(count, LOOK_AGAIN_MS);
    const stops = [onTurnEnded(count), onCardDecided(count)];
    window.addEventListener('focus', count);
    window.addEventListener('fn:chats-changed', count);
    return () => {
      current = false;
      clearInterval(timer);
      for (const stop of stops) stop();
      window.removeEventListener('focus', count);
      window.removeEventListener('fn:chats-changed', count);
    };
  }, [epoch]);
  return cards;
}
