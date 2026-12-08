import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// The second pair is what the jobs were called when the app was Little Internet. One still installed is still serving a
// library, so it counts here until the installer is run again, which won't go on while it's there.
const JOBS = ['com.fn-internet.web', 'com.fn-internet.refresh', 'com.little-internet.web', 'com.little-internet.refresh'];
const real = (path: string) => { try { return realpathSync(path); } catch { return resolve(path); } };
/** The same folder however it's spelled, including in another case on a volume that ignores case. */
const sameFolder = (a: string, b: string) => {
  try {
    const [first, second] = [statSync(a), statSync(b)];
    return first.dev === second.dev && first.ino === second.ino;
  } catch { return real(a) === real(b); }
};
/** A job runs `<checkout>/dist/adapters/<program>.js`. */
const checkoutOf = (program: string) => dirname(dirname(dirname(real(program))));

/**
 * The installer's jobs say which checkout serves which library. A move made from any other one leaves a key the
 * serving version may not be able to read, or may not understand at all, so it's refused. This only knows what those
 * jobs say: a library the app serves has no such record, which is one reason a person also has to name the library.
 */
export function refuseIfServedElsewhere(library: string, program: string | undefined): void {
  if (process.platform !== 'darwin') return;
  for (const label of JOBS) {
    const file = join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
    if (!existsSync(file)) continue;
    let args: unknown;
    try { args = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 })).ProgramArguments; }
    catch { continue; }
    if (!Array.isArray(args)) continue;
    const named = args[args.indexOf('--data-dir') + 1];
    const script = args[1];
    if (!args.includes('--data-dir') || typeof named !== 'string' || typeof script !== 'string' || !sameFolder(named, library)) continue;
    if (program && sameFolder(checkoutOf(script), checkoutOf(program))) continue;
    throw new Error(`This library is served by the checkout at ${checkoutOf(script)}, through ${label}. Run this from there, so that what serves it is what moves it. If those jobs are gone for good, remove ${file} first.`);
  }
}
