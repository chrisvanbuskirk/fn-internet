/** What the server does next: goes on, comes back by itself, or stops until the person does something. */
export type ServerRunsOn = 'on' | 'back' | 'stops';

export interface ServerRun {
  id: 'window' | 'quit' | 'login';
  /** What the person does, to follow "What happens when you…". */
  when: string;
  then: string;
  goes: ServerRunsOn;
}

export const SERVER_RUNS_ON: Readonly<Record<ServerRunsOn, string>> = { on: 'Keeps going', back: 'Comes back', stops: 'Stops' };

/**
 * What happens to the server when the person closes the window, quits, or logs out, with the switches as they are now. Settings and setup both say it from here.
 */
export function serverRuns({ background, keepRunning, autostart, mac }: {
  /** The system runs the server, so it doesn't need the app. */
  background: boolean;
  keepRunning: boolean;
  autostart: boolean;
  mac: boolean;
}): ServerRun[] {
  const tray = mac ? 'menu bar' : 'system tray';
  return [
    {
      id: 'window',
      when: 'Close the window',
      ...(keepRunning
        ? { then: `fn internet stays in the ${tray} and goes on collecting.`, goes: 'on' as const }
        : background
          ? { then: 'The app quits. The server goes on collecting.', goes: 'on' as const }
          : { then: 'The app quits, and the server stops with it.', goes: 'stops' as const }),
    },
    {
      id: 'quit',
      when: 'Quit fn internet',
      ...(background
        ? { then: 'Only the app closes. The server goes on collecting, and your phone can still read your library.', goes: 'on' as const }
        : { then: "The server stops too. Nothing new comes in, and your phone can't read your library, until you open fn internet again.", goes: 'stops' as const }),
    },
    {
      id: 'login',
      when: 'Log out or restart',
      ...(background
        ? { then: 'The server starts again when you log in, without the app.', goes: 'back' as const }
        : autostart
          ? { then: `fn internet opens in the ${tray} when you log in, and the server starts with it.`, goes: 'back' as const }
          : { then: 'The server stays stopped until you open fn internet.', goes: 'stops' as const }),
    },
  ];
}
