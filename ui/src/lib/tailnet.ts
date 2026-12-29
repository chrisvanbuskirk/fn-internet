/** The port the app's server runs on unless someone moves it: `DEFAULT_PORT` in the shell's `settings.rs`. */
const USUAL_PORT = 4317;

/**
 * What Remote access says when Tailscale already sends the HTTPS port somewhere else. It names the place when the shell
 * could read one, because it's often another copy of this app, such as the installed one seen from a development window.
 */
export function tailnetConflict(httpsPort: number, target?: string | null, kind?: 'https' | 'http' | 'tcp' | null): string {
  if (!target) return `Something else in Tailscale already uses port ${httpsPort}. Nothing was changed. To see what, run tailscale serve status.`;
  const place = target.replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (kind === 'tcp') {
    return `Tailscale already forwards TCP port ${httpsPort} to ${place}. Nothing was changed. To inspect or remove it, run tailscale serve status.`;
  }
  if (kind === 'http') {
    return `Tailscale already sends HTTP port ${httpsPort} to ${place}. Nothing was changed. To inspect or remove it, run tailscale serve status.`;
  }
  const port = /^(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/.exec(place)?.[1];
  const taken = `Tailscale already sends HTTPS port ${httpsPort} to ${place}. Nothing was changed.`;
  if (!port) return taken;
  const copy = Number(port) === USUAL_PORT ? "That's where fn internet usually runs, so another copy may be sharing. Stop sharing there first." : "If that's another copy of fn internet, stop sharing there first.";
  return `${taken} ${copy} If that copy is gone, tailscale serve --https=${httpsPort} off frees the port.`;
}
