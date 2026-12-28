import type { KeysStatus } from './types.ts';

const STORES = { keychain: 'Keychain', 'credential-manager': 'Credential Manager', 'secret-service': 'Secret Service' };
const storeName = (keys: KeysStatus) => keys.store ? STORES[keys.store] : 'the system credential store';
const opening = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

function pausedText(keys: KeysStatus): string {
  const [last, ...rest] = [...keys.paused].reverse();
  if (!last) return '';
  const names = rest.length ? `${[...rest].reverse().join(', ')}${rest.length > 1 ? ',' : ''} and ${last}` : last;
  return ` Paused until then: ${names}.`;
}

/** Why a development run's keys are in plain files, which otherwise looks like something went wrong. */
const DEVELOPMENT_PLAIN = 'This is a development run, which keeps keys in private files in the library folder, not encrypted at rest, because every rebuild looks like a new app to the credential store. A packaged app encrypts the keys of a new library.';

/**
 * What moves a library's plain keys into Keychain, for someone who has only the packaged app. It's shown to copy and never run from here,
 * because everything using the library has to be stopped first, this app included.
 */
export function moveKeysCommand(keys: KeysStatus, dataDir: string | null): string | null {
  if (keys.state !== 'plain' || keys.store !== 'keychain' || !dataDir) return null;
  return `'/Applications/fn internet.app/Contents/MacOS/fn-internet-server' --migrate-credentials --confirm --data-dir '${dataDir.replaceAll("'", "'\\''")}'`;
}

/** The Settings row. Every state has one, because this is where a person looks to find out. */
export function keysRow(keys: KeysStatus, running?: 'packaged' | 'development'): { tag: string; on: boolean; detail: string } {
  const store = storeName(keys);
  switch (keys.state) {
    case 'none': return { tag: 'Nothing saved', on: false, detail: `Keys you save are encrypted, and the key that opens them goes in ${store}, not the library folder.` };
    case 'no-store': return { tag: "Can't encrypt", on: false, detail: "This computer has no credential store that fn internet can use, so that wasn't saved. You can keep keys in plain files instead." };
    case 'encrypted':
    case 'unchecked': return { tag: 'Encrypted', on: true, detail: `Your keys are encrypted, and the key that opens them is in ${store}, not the library folder.` };
    case 'waiting': return { tag: 'Waiting for approval', on: false, detail: `Approve the prompt from ${store} if there is one. Saved keys work as soon as it answers.` };
    case 'locked': return { tag: 'Locked', on: false, detail: `${opening(store)} is locked or refused, so saved keys can't be used. Nothing is lost. Unlock it or approve its prompt, and this picks up by itself, though it can take up to an hour to ask again.` };
    case 'missing': return { tag: 'Key missing', on: false, detail: `The key that opens your saved keys isn't in ${store}. Don't delete anything yet. If it's really gone, the operations guide says how to start again, and every key can be issued again by its provider.` };
    case 'plain': return { tag: 'Not encrypted', on: false, detail: running === 'development' ? DEVELOPMENT_PLAIN : `Your keys are in private files in the library folder, and are not encrypted at rest. Other standard accounts on this computer can't open them. An administrator, a program running as you, or a backup of this folder can. ${running === 'packaged' ? `A library from before keys were encrypted stays this way until you move them into ${store}.` : 'The operations guide says how to move them.'}` };
    case 'moving': return { tag: 'Moving', on: false, detail: 'Moving your keys into encrypted files stopped part way, and every key still reads. Restarting the server finishes it. If this stays, the operations guide says what to do.' };
    case 'going-back': return { tag: 'Going back', on: false, detail: 'Going back to plain files stopped part way. Every key still reads, but nothing can be saved, and accounts due a refresh wait. Run credentials decrypt-to-files again to finish it.' };
    case 'unreadable': return { tag: 'Settings unreadable', on: false, detail: 'credentials/storage.json in the library folder can\'t be read or isn\'t right. Nothing has been deleted, so don\'t delete anything. The operations guide says what to do.' };
  }
}

/** What a person agrees to, in full, before a library stops encrypting what's saved in it. */
export const PLAIN_FILES_WARNING = "Keys, sign-ins, and the list of paired devices saved from now on go in private files in the library folder, and are not encrypted at rest. Other standard accounts on this computer can't open them. An administrator, a program running as you, or a backup of this folder can, and a change to the list of paired devices couldn't be detected. If this computer gets a credential store later, the operations guide says how to move them.";

/** Said where a key is typed, because a library can be in plain files without anyone having chosen that on this screen. */
export const plainNote = (keys: KeysStatus | null) => keys?.state === 'plain' ? " It won't be encrypted, because this library keeps keys in plain files." : '';

/** What goes across the top of the window, for states where something has stopped working. */
export function keysBanner(keys: KeysStatus): string | null {
  const store = storeName(keys);
  const paused = pausedText(keys);
  switch (keys.state) {
    case 'waiting': return `Waiting for ${store} to allow your saved keys. Approve its prompt if there is one.${paused}`;
    case 'locked': return `${opening(store)} is locked or refused, so saved keys can't be used. Nothing is lost.${paused} Everything else keeps collecting.`;
    case 'missing': return `The key that opens your saved keys isn't in ${store}, so they can't be read.${paused} Everything else keeps collecting.`;
    case 'going-back': return `Going back to plain files stopped part way. Keys still read, but nothing can be saved.${paused}`;
    case 'unreadable': return `This library's credential settings can't be read, so saved keys may not work. Don't delete anything.${paused}`;
    default: return null;
  }
}

/** It can change by itself once the store answers, so these get looked at again. */
export const keysMayChange = (keys: KeysStatus) => keysBanner(keys) !== null || keys.state === 'moving';
