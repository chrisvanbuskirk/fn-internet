import { SERVER_RUNS_ON, serverRuns } from '../lib/server-runs.ts';
import type { HostState } from './SettingControls.tsx';
import { Row, Section } from './form.tsx';

const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent);

/** What goes on and what stops, which changes as the switches beside it do. */
export function ServerRuns({ host }: { host: HostState }) {
  if (!host.settings) return null;
  const runs = serverRuns({ background: host.background?.state === 'on', keepRunning: host.settings.keepRunning, autostart: host.autostart, mac: IS_MAC });
  return (
    <Section title="What happens when you…">
      {runs.map(run => <Row key={run.id} label={run.when} hint={run.then}><span className={`server-run is-${run.goes}`}>{SERVER_RUNS_ON[run.goes]}</span></Row>)}
    </Section>
  );
}
