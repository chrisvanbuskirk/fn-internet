import { resolve } from 'node:path';
import { failureLine } from '../core/failures.js';
import { appFiles, crashesBefore, filesBeside, heldByAnother, logWriter, MOST_CRASHES, readSettings, readStatus, settingsArguments, writeStatus, type AppFiles, type ServiceStatus } from './app-files.js';
import { openOwnerSocket, type OwnerSocket, type OwnerSocketOptions } from './owner-socket.js';

declare const __SERVER_VERSION__: string | undefined;

export interface BackgroundOptions {
  /** Whose settings, by the app's identifier. */
  'app-id'?: string | undefined;
  /** Or the settings file itself, for a development copy. The rest is kept beside it. */
  settings?: string | undefined;
  'log-file'?: string | undefined;
}

/**
 * A server that runs by itself. The app isn't there to tell it anything or to hear from it, so it reads what the app
 * saved, keeps the app's log, and leaves word of how it's doing. The app joins it through a socket when it opens.
 */
export class BackgroundServer {
  readonly files: AppFiles;
  readonly log: (text: string) => void;
  /** What the app would have started this with. Anything this was given itself goes after them, so that wins. */
  readonly args: string[];
  private status: ServiceStatus | undefined;
  private socket: OwnerSocket | undefined;

  constructor(options: BackgroundOptions, env: NodeJS.ProcessEnv = process.env) {
    this.files = options.settings === undefined
      ? { ...appFiles(options['app-id']), ...(options['log-file'] ? { log: resolve(options['log-file']) } : {}) }
      : filesBeside(options.settings, options['log-file']);
    this.log = logWriter(this.files.log);
    const settings = settingsArguments(readSettings(this.files.settings));
    if (settings.damaged) this.note("The app's settings couldn't be read, so this server runs with the ones a new app has.");
    this.args = [...(typeof __SERVER_VERSION__ === 'string' ? ['--app-version', __SERVER_VERSION__] : []), ...settings.args];
    // The two the app takes as well, for testing a release build.
    if (/^\d{1,5}$/.test(env.FN_INTERNET_PORT ?? '')) this.args.push('--port', env.FN_INTERNET_PORT!);
    const hours = this.args.indexOf('--refresh-hours');
    if (env.FN_INTERNET_NO_REFRESH !== undefined && hours >= 0) this.args.splice(hours, 2);
  }

  note(text: string): void { this.log(`${new Date().toISOString()} ${text}\n`); }

  /** The system starts it again after every crash, so one that only crashes has to be the one to give up. */
  starting(about: Pick<ServiceStatus, 'port' | 'version' | 'dataDir'>): void {
    const crashes = crashesBefore(readStatus(this.files.status));
    this.became('starting', { ...about, ...(crashes ? { crashes } : {}) });
    if (crashes >= MOST_CRASHES) throw new Error(`The server stopped ${MOST_CRASHES} times in a row right after it started, so it isn't trying again by itself.`);
  }

  running(): void {
    this.became('running');
    this.note(`The server is running by itself, on port ${this.status!.port}.`);
  }

  /** Lets the app join. Without it this still collects and still serves phones, so not being able to is only logged. */
  async open(hello: OwnerSocketOptions['hello'], onStop: () => void): Promise<OwnerSocket | undefined> {
    try { this.socket = await openOwnerSocket({ path: this.files.socket, hello, onStop }); }
    catch (error) { this.note(failureLine("Opening the app's socket", error)); }
    return this.socket;
  }

  stopped(): void {
    this.became('stopped');
    this.note('The server was asked to stop, and has.');
    this.socket?.close();
  }

  /** One that never got the library leaves the word of the server that has it alone. */
  failed(error: { code: string; message?: string | undefined }): void {
    if (this.status || !heldByAnother(readStatus(this.files.status))) this.became('failed', { error });
    this.socket?.close();
  }

  private became(state: ServiceStatus['state'], details: Partial<Pick<ServiceStatus, 'port' | 'version' | 'dataDir' | 'error' | 'crashes'>> = {}): void {
    this.status = { port: 0, dataDir: '', ...this.status, ...details, state, pid: process.pid, since: new Date().toISOString() };
    writeStatus(this.files.status, this.status);
  }
}
