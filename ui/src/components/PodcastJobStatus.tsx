import { jobStatusLabel, type PodcastJob } from '../lib/podcasts.ts';

/** Live status row with spinner and determinate or indeterminate progress bar for an active podcast job. */
export function PodcastJobStatus({ job, busy, onCancel, compact = false }: {
  job: PodcastJob;
  busy?: boolean;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const determinate = job.state === 'running' && typeof job.progress === 'number';
  const pct = determinate ? Math.max(0, Math.min(100, Math.round(job.progress!))) : null;
  const label = jobStatusLabel(job);
  return <div className={`job-status${compact ? ' job-status-compact' : ''}`} role="status" aria-live="polite">
    <div className="job-status-row">
      <span className="job-status-text">
        <span className="job-spinner" aria-hidden="true" />
        <span>{label}</span>
        {pct !== null && <span className="job-pct">{pct}%</span>}
      </span>
      {onCancel && <button type="button" className="btn btn-small" disabled={busy} onClick={onCancel}>Cancel job</button>}
    </div>
    <div
      className="job-progress-track"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct ?? undefined}
    >
      <div className={pct !== null ? 'job-progress-fill' : 'job-progress-indeterminate'} style={pct !== null ? { width: `${pct}%` } : undefined} />
    </div>
  </div>;
}
