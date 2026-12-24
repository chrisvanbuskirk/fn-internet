import { useEffect } from 'react';
import { Headphones, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, SlidersHorizontal, Volume2, VolumeX, X } from 'lucide-react';
import { useApp } from '../lib/context.ts';
import { audioTime } from '../lib/podcasts.ts';
import { SPEECH_SPEEDS } from '../lib/speech-text.ts';
import { useSpeech } from '../lib/speech.tsx';

/**
 * Bottom read-aloud player bar across the window whenever an article or agent answer is being read aloud.
 * Uses the same calm `.playback-bar` surface as PodcastBar, adapting transport controls for OS speech vs cloud MP3.
 */
export function SpeechBar() {
  const { openSettings, settingsOpen, connectionsOpen, sourceSettingsOpen, onboardingOpen } = useApp();
  const speech = useSpeech();
  const { session } = speech;
  const modalOpen = settingsOpen || connectionsOpen || sourceSettingsOpen || onboardingOpen;

  useEffect(() => {
    if (!session || modalOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.key !== ' ') return;
      const target = event.target as HTMLElement | null;
      if (target && (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A', 'SUMMARY'].includes(target.tagName) || target.isContentEditable || target.closest('[role="dialog"], [role="menu"]'))) return;
      event.preventDefault();
      speech.togglePlayPause();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen, session, speech]);

  if (!session) return null;

  const isSystem = session.mode === 'system';
  const subtitleParts = [session.providerLabel, session.voiceLabel, session.truncated ? 'Excerpt' : null].filter(Boolean);
  const subtitle = subtitleParts.join(' · ');
  const progressPct = isSystem
    ? (session.chunkCount > 0 ? Math.min(100, Math.max(0, ((session.chunkIndex + 1) / session.chunkCount) * 100)) : 0)
    : (session.duration > 0 ? Math.min(100, Math.max(0, (session.time / session.duration) * 100)) : 0);
  const left = Math.max(0, session.duration - session.time);

  return (
    <section className="playback-bar speech-bar" aria-label="Read aloud playback">
      <div className="playing-now">
        <span className="playing-art speech-art" aria-hidden="true">
          <Headphones size={20} />
        </span>
        <div className="playing-title">
          <strong title={session.target.title}>{session.target.title}</strong>
          <small title={subtitle}>{subtitle}</small>
        </div>
      </div>

      <div className="playback-middle">
        <div className="transport">
          <span />
          <span className="transport-buttons">
            {isSystem ? (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Previous section"
                  title="Previous section"
                  disabled={session.chunkIndex <= 0}
                  onClick={() => speech.stepChunk(-1)}
                >
                  <SkipBack size={16} />
                </button>
                <button
                  type="button"
                  className="play-toggle"
                  aria-label={session.playing ? 'Pause reading aloud' : 'Resume reading aloud'}
                  onClick={speech.togglePlayPause}
                >
                  {session.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Next section"
                  title="Next section"
                  disabled={session.chunkIndex >= session.chunkCount - 1}
                  onClick={() => speech.stepChunk(1)}
                >
                  <SkipForward size={16} />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Back 15 seconds"
                  title="Back 15 seconds"
                  onClick={() => speech.seek(session.time - 15)}
                >
                  <RotateCcw size={17} /><small>15</small>
                </button>
                <button
                  type="button"
                  className="play-toggle"
                  aria-label={session.playing ? 'Pause reading aloud' : 'Resume reading aloud'}
                  onClick={speech.togglePlayPause}
                >
                  {session.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Ahead 30 seconds"
                  title="Ahead 30 seconds"
                  onClick={() => speech.seek(session.time + 30)}
                >
                  <RotateCw size={17} /><small>30</small>
                </button>
              </>
            )}
          </span>
          <span />
        </div>

        {isSystem ? (
          <div className="playback-scrub speech-progress">
            <time>Part {session.chunkIndex + 1}</time>
            <span className="scrub-track speech-progress-track" aria-hidden="true">
              <span className="scrub-rail">
                <i className="scrub-fill" style={{ width: `${progressPct}%` }} />
              </span>
            </span>
            <time>of {session.chunkCount}</time>
          </div>
        ) : (
          <div className="playback-scrub">
            <time>{audioTime(session.time)}</time>
            <span className="scrub-track">
              <span className="scrub-rail" aria-hidden="true">
                {session.duration > 0 && <i className="scrub-fill" style={{ width: `${progressPct}%` }} />}
              </span>
              <input
                type="range"
                min={0}
                max={session.duration || 1}
                step="any"
                value={session.time}
                aria-label="Read aloud position"
                aria-valuetext={`${audioTime(session.time)} of ${audioTime(session.duration)}`}
                onChange={event => speech.seek(event.currentTarget.valueAsNumber)}
              />
            </span>
            <time aria-label={`${audioTime(left)} left`}>-{audioTime(left)}</time>
          </div>
        )}
      </div>

      <div className="playback-end">
        <select
          className="playback-speed"
          aria-label="Read aloud speed"
          title="Read aloud speed"
          value={speech.speed}
          onChange={event => speech.setSpeed(Number(event.currentTarget.value))}
        >
          {[...new Set([...SPEECH_SPEEDS, speech.speed])].sort((a, b) => a - b).map(rate => (
            <option key={rate} value={rate}>{rate}×</option>
          ))}
        </select>
        {!isSystem && (
          <details className="playback-volume">
            <summary className="icon-btn" aria-label="Volume" title="Volume">
              {speech.volume ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </summary>
            <label>
              Volume
              <input
                type="range"
                aria-label="Read aloud volume"
                min={0}
                max={1}
                step={0.05}
                value={speech.volume}
                onChange={event => speech.setVolume(event.currentTarget.valueAsNumber)}
              />
            </label>
          </details>
        )}
        <button
          type="button"
          className="icon-btn"
          title="Voice and read-aloud settings"
          aria-label="Voice and read-aloud settings"
          onClick={() => openSettings('general', 'settings-read-aloud')}
        >
          <SlidersHorizontal size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Stop reading aloud"
          aria-label="Stop reading aloud"
          onClick={speech.stop}
        >
          <X size={16} />
        </button>
      </div>
    </section>
  );
}
