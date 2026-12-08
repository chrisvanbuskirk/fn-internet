import { ProviderBusyError, ProviderRefusedError, type KeyedFetcher } from '../connectors/api-http.js';
import type { KeyProvider } from './providers.js';

/**
 * Checking a saved key, on a person's click. Each check is a read that costs nothing: an account read where the company has
 * one, a list of models where it doesn't, and for Brave, which has neither, a search with no words, which it turns away
 * after checking the key and doesn't charge for. Nothing a check reads reaches a model, and only fixed fields are read.
 */
export type KeyCheckOutcome = 'works' | 'refused' | 'no_credit' | 'limited' | 'unavailable' | 'unclear';
export interface KeyCheckResult { id: KeyProvider['id']; outcome: KeyCheckOutcome; message: string; checkedAt: string }

/** Refused before anything was asked of the company. */
export class KeyCheckError extends Error {
  constructor(message: string, readonly code: 'not_set_up' | 'busy') { super(message); }
}

const CHECK_MS = 15_000;

type Found = { outcome: KeyCheckOutcome; message: string };
interface KeyCheck {
  url: string;
  /** What a 200 says. Without one, a 200 means the key works. */
  answer?(data: unknown, name: string): Found;
  /** What a refusal says, for a company whose refusals need reading. Without one, 400 to 403 mean the key was refused. */
  refusal?(status: number, body: unknown, name: string): Found | undefined;
  /** Said after a refusal, for keys a person can limit. */
  limitedKeys?: string;
}

const count = (value: number) => value.toLocaleString('en-US');
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const field = (value: unknown, ...path: string[]): unknown => path.reduce<unknown>((at, key) => at && typeof at === 'object' && Object.hasOwn(at, key) ? (at as Record<string, unknown>)[key] : undefined, value);
const works = (name: string, more = ''): Found => ({ outcome: 'works', message: `${name} accepted the key.${more ? ` ${more}` : ''}` });
const refused = (name: string, more = ''): Found => ({ outcome: 'refused', message: `${name} didn't accept this key. Check that it was copied whole, or make a new one.${more ? ` ${more}` : ''}` });
const unclear = (name: string): Found => ({ outcome: 'unclear', message: `${name} answered in a way fn internet doesn't recognize, so it can't tell whether the key works.` });

export const KEY_CHECKS: Record<KeyProvider['id'], KeyCheck> = {
  anthropic: { url: 'https://api.anthropic.com/v1/models' },
  brave: {
    // Brave checks the key before the words, and charges only for a search that succeeds, so a search with no words is free.
    // A wrong key gets SUBSCRIPTION_TOKEN_INVALID and a good one VALIDATION, which was so on November 25, 2026.
    url: 'https://api.search.brave.com/res/v1/web/search',
    refusal: (status, body, name) => {
      const code = field(body, 'error', 'code');
      if (status === 422 && code === 'VALIDATION') return works(name);
      if (code === 'SUBSCRIPTION_TOKEN_INVALID') return refused(name);
      return status === 401 || status === 403 ? undefined : unclear(name);
    },
  },
  firecrawl: {
    url: 'https://api.firecrawl.dev/v2/team/credit-usage',
    answer: (data, name) => {
      const left = num(field(data, 'data', 'remainingCredits'));
      const plan = num(field(data, 'data', 'planCredits'));
      return works(name, left === undefined ? '' : plan === undefined || plan < left ? `It has ${count(left)} credits left.` : `It has ${count(left)} of ${count(plan)} credits left.`);
    },
  },
  perplexity: { url: 'https://api.perplexity.ai/v1/models' },
  elevenlabs: {
    url: 'https://api.elevenlabs.io/v1/user/subscription',
    answer: (data, name) => {
      const used = num(field(data, 'character_count'));
      const limit = num(field(data, 'character_limit'));
      return works(name, used === undefined || limit === undefined ? '' : `It has ${count(Math.max(0, limit - used))} of ${count(limit)} characters left this period.`);
    },
    // A key limited to speech can't read the subscription, and ElevenLabs says so rather than refusing the key.
    refusal: (_status, body, name) => field(body, 'detail', 'status') === 'missing_permissions' ? works(name, 'It isn\'t allowed to read your subscription, so what\'s left isn\'t shown.') : undefined,
  },
  openai: { url: 'https://api.openai.com/v1/models', limitedKeys: 'A restricted key also needs permission to read models.' },
  xai: {
    url: 'https://api.x.ai/v1/api-key',
    answer: (data, name) => {
      if (field(data, 'api_key_disabled') === true) return { outcome: 'refused', message: `${name} has this key turned off. Turn it on in xAI's console, or make a new one.` };
      if (field(data, 'api_key_blocked') === true) return { outcome: 'refused', message: `${name} has blocked this key.` };
      if (field(data, 'team_blocked') === true) return { outcome: 'refused', message: `${name} has blocked the team this key belongs to.` };
      return works(name);
    },
  },
};

/** Asks the company about the key, and says what it answered. A key never appears in what comes back. */
export async function checkKey(provider: KeyProvider, apiKey: string, fetcher: KeyedFetcher, now: () => Date, pace?: () => Promise<void>): Promise<KeyCheckResult> {
  const check = KEY_CHECKS[provider.id];
  const name = provider.company;
  let found: Found;
  try {
    await pace?.();
    const data = await fetcher(provider.id, check.url, { apiKey, signal: AbortSignal.timeout(CHECK_MS), keepRefusal: true });
    found = check.answer?.(data, name) ?? works(name);
  } catch (error) {
    found = failed(error, check, name);
  }
  return { id: provider.id, ...found, checkedAt: now().toISOString() };
}

function failed(error: unknown, check: KeyCheck, name: string): Found {
  if (error instanceof ProviderBusyError) return { outcome: 'limited', message: `${name} is turning requests away right now, which can mean too many at once or no credit left. Try again later.` };
  if (error instanceof ProviderRefusedError) {
    const status = error.status ?? 0;
    const read = check.refusal?.(status, error.body, name);
    if (read) return read;
    if (status === 402) return { outcome: 'no_credit', message: `${name} accepted the key, but the account has no credit left.` };
    // xAI answers a wrong key with 400, and the others with 401 or 403.
    if (status >= 400 && status <= 403) return refused(name, check.limitedKeys);
    return unclear(name);
  }
  return { outcome: 'unavailable', message: `${name} couldn't be reached. Try again later.` };
}
