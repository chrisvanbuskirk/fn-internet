import { native } from './native.ts';

/**
 * Opens a page in the Browser view. The shell decides what may open, so a refusal leaves this view where it is. A page
 * opened from somewhere else begins a visit, so Back from it returns there. An address typed in the page's own bar
 * `continues` the visit.
 */
export async function openPage(address: string, continues = false): Promise<void> {
  await native.browserOpen(address, continues);
  location.hash = 'browser';
}
