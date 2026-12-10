import { PauseCircle } from 'lucide-react';
import { jobStatusLabel, type PodcastJob } from '../lib/podcasts.ts';

/** Live status row with spinner and determinate/indeterminate progress bar, or calm paused state when automatic refresh is off. */
export function PodcastJobStatus({ job, busy, onCancel, onStartNow, compact = false }: {
  job: PodcastJob;
  busy?: boolean;
  onCancel?: () => void;
  onStartNow?: () => void;
  compact?: boolean;
}) {
  const paused = Boolean(job.paused);
  const determinate = !paused && job.state === 'running' && typeof job.progress === 'number';
  const pct = determinate ? Math.max(0, Math.min(100, Math.round(job.progress!))) : null;
  const label = jobStatusLabel(job);
  return <div className={`job-status${compact ? ' job-status-compact' : ''}${paused ? ' is-paused' : ''}`} role="status" aria-live="polite">
    <div className="job-status-row">
      <span className="job-status-text">
        {paused ? <PauseCircle size={14} className="job-paused-icon" aria-hidden="true" /> : <span className="job-spinner" aria-hidden="true" />}
        <span>{label}</span>
        {pct !== null && <span className="job-pct">{pct}%</span>}
      </span>
      <span className="job-status-actions">
        {paused && onStartNow && <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={onStartNow}>{job.kind === 'download' ? 'Download now' : 'Run now'}</button>}
        {onCancel && <button type="button" className="btn btn-small" disabled={busy} onClick={onCancel}>Cancel</button>}
      </span>
    </div>
    {!paused && <div
      className="job-progress-track"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct ?? undefined}
    >
      <div className={pct !== null ? 'job-progress-fill' : 'job-progress-indeterminate'} style={pct !== null ? { width: `${pct}%` } : undefined} />
    </div>}
  </div>;
}
