import type { Person } from './types.ts';

export type Network = Person['network'];
export const NETWORKS: readonly Network[] = ['x', 'bluesky', 'mastodon'];
export const NETWORK_NAMES: Record<Network, string> = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' };
export const isNetwork = (value: string): value is Network => (NETWORKS as readonly string[]).includes(value);

/** Where someone is in People: reading posts or looking at everyone, on every network or one, with a person's page open or not. */
export interface PeoplePlace { network: Network | null; everyone: boolean; personId: string | null }

const decoded = (value: string) => {
  try { return decodeURIComponent(value); } catch { return value; /* A malformed link stays literal. */ }
};

/** The address of a place in People. A network's own name is still an address, for that network's posts. */
export function peopleHash({ network, everyone, personId }: PeoplePlace): string {
  const base = network ?? 'people';
  if (personId) return `#${base}/person/${encodeURIComponent(personId)}`;
  return everyone ? `#${base}/everyone` : `#${base}`;
}

/** Reads such an address, or null for any other. */
export function peoplePlace(hash: string): PeoplePlace | null {
  const [base = '', mode, id, ...more] = hash.split('/');
  if (base !== 'people' && !isNetwork(base)) return null;
  const network = base === 'people' ? null : base;
  if (mode === undefined) return { network, everyone: false, personId: null };
  if (more.length) return null;
  if (mode === 'everyone' && id === undefined) return { network, everyone: true, personId: null };
  if (mode === 'person' && id) return { network, everyone: true, personId: decoded(id) };
  return null;
}

/**
 * A person is quieted where a website or a show is paused: the same switch on a source, with one word for each, wherever
 * a source can be either. A quiet is a state someone is in, so its button stays "Quiet" and reads as pressed.
 */
export function stopWords(connectorId: string): { person: boolean; stopped: string; stop: string; resume: string; said(name: string, collecting: boolean): string } {
  const person = isNetwork(connectorId);
  return {
    person,
    stopped: person ? 'Quieted' : 'Paused',
    stop: person ? 'Quiet' : 'Pause',
    resume: person ? 'Quieted' : 'Resume',
    said: (name, collecting) => person ? (collecting ? `${name} is no longer quieted.` : `${name} quieted.`) : `${name} ${collecting ? 'resumed' : 'paused'}.`,
  };
}

/**
 * What someone's row says in place of their newest post, when there's something to say. A person who is collected and
 * followed has nothing here, so a list of people reads as people, not as a list of collection states.
 */
export function personTrouble(person: Pick<Person, 'lastError' | 'following'>): { text: string; tone: 'error' | 'warn' } | null {
  if (person.lastError) return { text: 'Last collection failed', tone: 'error' };
  if (person.following === false) return { text: 'No longer followed', tone: 'warn' };
  return null;
}
