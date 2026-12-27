import { useEffect, useState } from 'react';
import { Headphones, Pause, Play, RefreshCw, SlidersHorizontal, Volume2 } from 'lucide-react';
import { useApp } from '../lib/context.ts';
import { useSpeech, type SpeechTarget } from '../lib/speech.tsx';
import type { ReadAloudProvider } from '../lib/types.ts';

/**
 * Inline cost-confirmation card shown right under the button that requested cloud speech (OpenAI or ElevenLabs).
 * Always discloses character count, truncation, and maximum cost before sending any paid request.
 */
export function SpeechConfirmCard({ targetId, compact = false }: { targetId: string; compact?: boolean }) {
  const speech = useSpeech();
  const pending = speech.pendingConfirm;
  if (!pending || pending.target.id !== targetId) return null;

  const { preview, voiceLabel, loading, error } = pending;
  const company = preview.provider === 'openai' ? 'OpenAI' : 'ElevenLabs';
  const elevenModelLabel = preview.provider === 'elevenlabs' && preview.model
    ? (speech.elevenlabsModels.find(entry => entry.id === preview.model)?.name
      ?? speech.settings?.elevenlabsModelPresets.find(entry => entry.id === preview.model)?.name
      ?? preview.model)
    : null;
  const billingNote = preview.provider === 'openai'
    ? 'Billed to your OpenAI API key (separate from a ChatGPT or Codex subscription).'
    : 'Billed to your ElevenLabs API key.';

  return (
    <div className={`speech-confirm${compact ? ' is-compact' : ''}`} role="region" aria-label={`Confirm ${company} read-aloud cost`}>
      <p className="speech-confirm-head">
        <strong>Read aloud with {company}</strong>
        <span>{voiceLabel}{elevenModelLabel ? ` · ${elevenModelLabel}` : ''} · {preview.chars.toLocaleString('en-US')} characters</span>
      </p>
      <p className="speech-confirm-cost">
        Estimated cost: <strong>{preview.cost}</strong>. {billingNote}
      </p>
      {preview.truncated && (
        <p className="hint">
          Only the first {preview.maxChars.toLocaleString('en-US')} characters will be sent ({company} limit).
        </p>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="actions">
        <button
          type="button"
          className="btn btn-small btn-primary"
          disabled={loading}
          onClick={() => void speech.confirmCloudListen()}
        >
          {loading ? <><RefreshCw size={12} className="spinning" aria-hidden="true" /> Generating audio…</> : 'Confirm & listen'}
        </button>
        {speech.systemAvailable && (
          <button
            type="button"
            className="btn btn-small"
            disabled={loading}
            onClick={() => speech.startSystemSpeech(pending.target)}
          >
            Use free OS voice
          </button>
        )}
        <button
          type="button"
          className="btn btn-small"
          disabled={loading}
          onClick={speech.cancelConfirm}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * Compact Read Aloud bar placed near the top of an article in the reader pane.
 * Uses free OS speech by default, or offers a quick switcher whenever OpenAI or ElevenLabs keys are configured.
 */
export function ArticleListenControl({ itemId, title, sourceName, text }: {
  itemId: string;
  title: string;
  sourceName: string;
  text: string;
}) {
  const { openSettings } = useApp();
  const speech = useSpeech();
  const targetId = `article:${itemId}`;
  const configuredCloud = speech.settings?.providers ?? [];
  const rawDefault: ReadAloudProvider = speech.settings?.provider ?? 'system';
  const defaultProvider: ReadAloudProvider = rawDefault !== 'system' && !configuredCloud.includes(rawDefault)
    ? (speech.systemAvailable ? 'system' : (configuredCloud[0] ?? 'system'))
    : rawDefault;
  const [chosenProvider, setChosenProvider] = useState<ReadAloudProvider>(defaultProvider);

  useEffect(() => {
    setChosenProvider(defaultProvider);
  }, [defaultProvider, itemId]);

  const trimmed = text.trim();
  if (!trimmed && !title.trim()) return null;
  if (!speech.systemAvailable && configuredCloud.length === 0) return null;

  const isThisSession = speech.session?.target.id === targetId && speech.session.mode === chosenProvider;
  const isPlaying = isThisSession && speech.session?.playing === true;
  const isPreviewing = speech.previewingTargetId === targetId;
  const isGenerating = speech.pendingConfirm?.target.id === targetId && speech.pendingConfirm.loading;

  const target: SpeechTarget = {
    id: targetId,
    kind: 'article',
    title,
    subtitle: sourceName,
    text: trimmed || title,
  };

  const handlePrimary = () => {
    if (isThisSession) {
      speech.togglePlayPause();
      return;
    }
    void speech.requestListen(target, chosenProvider);
  };

  const elevenModelName = speech.settings?.elevenlabsModel
    ? (speech.elevenlabsModels.find(m => m.id === speech.settings?.elevenlabsModel)?.name
      ?? speech.settings.elevenlabsModelPresets.find(m => m.id === speech.settings?.elevenlabsModel)?.name
      ?? speech.settings.elevenlabsModel)
    : null;
  const activeVoiceSummary = chosenProvider === 'system'
    ? (speech.resolvedSystemVoice ? `${speech.resolvedSystemVoice.name} · Free` : 'Free OS voice')
    : chosenProvider === 'openai'
      ? `OpenAI · ${speech.settings?.openaiVoices.find(v => v.id === speech.settings?.openaiVoice)?.name ?? speech.settings?.openaiVoice ?? 'Marin'}`
      : `ElevenLabs · ${speech.elevenlabsVoices.find(v => v.id === speech.settings?.elevenlabsVoice)?.name ?? speech.settings?.elevenlabsVoiceName ?? 'Custom voice'}${elevenModelName ? ` · ${elevenModelName}` : ''}`;

  return (
    <div className="article-listen-wrap">
      <div className="article-listen">
        <button
          type="button"
          className={`btn btn-small${isThisSession ? ' is-on' : ''}`}
          disabled={isPreviewing || isGenerating}
          onClick={handlePrimary}
        >
          {isPreviewing || isGenerating
            ? <RefreshCw size={13} className="spinning" aria-hidden="true" />
            : isPlaying
              ? <Pause size={13} aria-hidden="true" />
              : isThisSession
                ? <Play size={13} aria-hidden="true" />
                : <Headphones size={13} aria-hidden="true" />}
          <span>{isPlaying ? 'Pause' : isThisSession ? 'Resume' : 'Listen'}</span>
        </button>

        {configuredCloud.length > 0 && (
          <select
            className="article-listen-provider"
            aria-label="Read aloud service"
            value={chosenProvider}
            disabled={isPreviewing || isGenerating}
            onChange={event => {
              const next = event.currentTarget.value as ReadAloudProvider;
              setChosenProvider(next);
              if (speech.pendingConfirm?.target.id === targetId) {
                speech.cancelConfirm();
              }
            }}
          >
            {speech.systemAvailable && <option value="system">System voice (Free)</option>}
            {configuredCloud.includes('openai') && <option value="openai">OpenAI (API key)</option>}
            {configuredCloud.includes('elevenlabs') && <option value="elevenlabs">ElevenLabs (API key)</option>}
          </select>
        )}

        <span className="article-listen-meta">{activeVoiceSummary}</span>

        <button
          type="button"
          className="icon-btn article-listen-settings"
          title="Voice and read-aloud settings"
          aria-label="Voice and read-aloud settings"
          onClick={() => openSettings('general', 'settings-read-aloud')}
        >
          <SlidersHorizontal size={13} />
        </button>
      </div>
      <SpeechConfirmCard targetId={targetId} />
    </div>
  );
}

/** Compact Listen button rendered in AnswerActions under completed agent replies. */
export function ChatListenButton({ targetId, title, text }: { targetId: string; title: string; text: string }) {
  const speech = useSpeech();
  const configuredCloud = speech.settings?.providers ?? [];
  if (!text.trim()) return null;
  if (!speech.systemAvailable && configuredCloud.length === 0) return null;

  const isThisSession = speech.session?.target.id === targetId;
  const isPlaying = isThisSession && speech.session?.playing === true;
  const isBusy = speech.previewingTargetId === targetId
    || (speech.pendingConfirm?.target.id === targetId && speech.pendingConfirm.loading);

  const label = isPlaying ? 'Pause reading aloud' : isThisSession ? 'Resume reading aloud' : 'Read answer aloud';

  const onClick = () => {
    if (isThisSession) {
      speech.togglePlayPause();
      return;
    }
    void speech.requestListen({
      id: targetId,
      kind: 'chat',
      title: title || 'Agent answer',
      subtitle: 'Agent answer',
      text,
    });
  };

  return (
    <button
      type="button"
      className={`message-action${isThisSession ? ' is-on' : ''}`}
      disabled={isBusy}
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      {isBusy
        ? <RefreshCw size={13} className="spinning" />
        : isPlaying
          ? <Pause size={13} />
          : isThisSession
            ? <Play size={13} />
            : <Volume2 size={13} />}
    </button>
  );
}
