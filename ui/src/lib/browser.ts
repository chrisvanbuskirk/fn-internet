import { native } from './native.ts';

/** Opens a page in the Browser view. The shell decides what may open, so a refusal leaves this view where it is. */
export async function openPage(address: string): Promise<void> {
  await native.browserOpen(address);
  location.hash = 'browser';
}
