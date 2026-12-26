import { useEffect, useState } from 'react';
import { Gauge, Headphones, KeyRound, Play, RefreshCw, ShieldCheck, Sparkles, Volume2 } from 'lucide-react';
import { useApp, useTask } from '../lib/context.ts';
import { SPEECH_SPEEDS } from '../lib/speech-text.ts';
import { useSpeech } from '../lib/speech.tsx';
import type { ReadAloudProvider } from '../lib/types.ts';
import { ActionRow, Row, Section } from './form.tsx';
import { Field, Switch } from './ui.tsx';

/** Opt-out switch (off by default) for direct OpenAI Realtime and ElevenLabs audio cost confirmations. */
export function CloudSpeechConfirmControl() {
  const { announce, fail } = useApp();
  const speech = useSpeech();
  const [saving, run] = useTask();
  const settings = speech.settings;
  if (!settings) return null;

  return (
    <Switch
      icon={ShieldCheck}
      label="Skip cloud audio confirmations"
      hint="Off by default. When on, clicking Listen or generating note audio with OpenAI Realtime or ElevenLabs starts immediately without a cost prompt. Agent tool requests still ask first."
      checked={settings.skipConfirmation}
      disabled={saving}
      onChange={next => {
        void run(async () => {
          try {
            await speech.updateSettings({ skipConfirmation: next });
            announce(next ? 'Cloud audio cost confirmations turned off.' : 'Cloud audio cost confirmations turned on.');
          } catch (error) {
            fail(error);
          }
        });
      }}
    />
  );
}

/** OpenAI TTS voice selector shared between Settings -> General -> Read aloud and Settings -> API Providers -> OpenAI. */
export function OpenAiVoiceControl({ idPrefix = 'speech-openai' }: { idPrefix?: string }) {
  const { announce, fail } = useApp();
  const speech = useSpeech();
  const [saving, run] = useTask();
  const settings = speech.settings;
  if (!settings) return null;

  return (
    <Row
      label="OpenAI voice"
      icon={Volume2}
      hint="Used for OpenAI Realtime (gpt-realtime-2.1-mini) read-aloud and note audio briefings ($0.60/1M text in, $20/1M audio out; at most ~$0.09 per clip via OpenAI API key)."
    >
      <select
        id={`${idPrefix}-voice`}
        aria-label="OpenAI voice"
        value={settings.openaiVoice}
        disabled={saving}
        onChange={event => {
          const voice = event.currentTarget.value;
          void run(async () => {
            try {
              await speech.updateSettings({ openaiVoice: voice });
              const label = settings.openaiVoices.find(entry => entry.id === voice)?.name ?? voice;
              announce(`OpenAI voice set to ${label}.`);
            } catch (error) {
              fail(error);
            }
          });
        }}
      >
        {settings.openaiVoices.map(voice => (
          <option key={voice.id} value={voice.id}>
            {voice.name}{voice.detail ? ` (${voice.detail})` : ''}
          </option>
        ))}
      </select>
    </Row>
  );
}

/**
 * ElevenLabs voice selector shared between Settings -> General -> Read aloud and Settings -> API Providers -> ElevenLabs.
 * Supports built-in presets, free on-demand loading of the user's ElevenLabs account voices, and custom voice IDs.
 */
export function ElevenLabsVoiceControl({ idPrefix = 'speech-elevenlabs' }: { idPrefix?: string }) {
  const { announce, fail } = useApp();
  const speech = useSpeech();
  const [saving, run] = useTask();
  const [customId, setCustomId] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const settings = speech.settings;

  useEffect(() => {
    if (settings) setCustomId(settings.elevenlabsVoice);
  }, [settings?.elevenlabsVoice]);

  if (!settings) return null;

  const voices = speech.elevenlabsVoices.length > 0 ? speech.elevenlabsVoices : settings.elevenlabsPresets;
  const currentInList = voices.some(entry => entry.id === settings.elevenlabsVoice);
  const models = speech.elevenlabsModels.length > 0 ? speech.elevenlabsModels : settings.elevenlabsModelPresets;
  const currentModelInList = models.some(entry => entry.id === settings.elevenlabsModel);
  const activeMultiplier = Number(settings.elevenlabsModelCostMultiplier.toFixed(2));
  const maxPerThousand = (0.30 * settings.elevenlabsModelCostMultiplier).toFixed(2);
  const hasKey = settings.providers.includes('elevenlabs');
  const loadingAccount = speech.loadingElevenLabsVoices || speech.loadingElevenLabsModels;
  const loadedFromAccount = speech.elevenlabsLoadedFromAccount || speech.elevenlabsModelsLoadedFromAccount;

  const saveVoice = (voiceId: string, voiceName?: string | null) => {
    void run(async () => {
      try {
        await speech.updateSettings({
          elevenlabsVoice: voiceId,
          ...(voiceName !== undefined ? { elevenlabsVoiceName: voiceName } : {}),
        });
        const matched = voices.find(entry => entry.id === voiceId);
        announce(`ElevenLabs voice set to ${voiceName ?? matched?.name ?? voiceId}.`);
      } catch (error) {
        fail(error);
      }
    });
  };

  const saveModel = (modelId: string, costMultiplier: number) => {
    void run(async () => {
      try {
        await speech.updateSettings({
          elevenlabsModel: modelId,
          elevenlabsModelCostMultiplier: costMultiplier,
        });
        const matched = models.find(entry => entry.id === modelId);
        announce(`ElevenLabs model set to ${matched?.name ?? modelId}.`);
      } catch (error) {
        fail(error);
      }
    });
  };

  const loadAccountCatalog = () => {
    void Promise.allSettled([speech.loadElevenLabsVoices(), speech.loadElevenLabsModels()]).then(([voicesResult, modelsResult]) => {
      if (voicesResult.status === 'fulfilled' && modelsResult.status === 'fulfilled') {
        const v = voicesResult.value.length;
        const m = modelsResult.value.length;
        announce(`Loaded ${v} ${v === 1 ? 'voice' : 'voices'} and ${m} TTS ${m === 1 ? 'model' : 'models'} from your ElevenLabs account.`);
      } else if (voicesResult.status === 'fulfilled') {
        const v = voicesResult.value.length;
        announce(`Loaded ${v} ${v === 1 ? 'voice' : 'voices'} from your ElevenLabs account.`);
      } else if (modelsResult.status === 'fulfilled') {
        const m = modelsResult.value.length;
        announce(`Loaded ${m} TTS ${m === 1 ? 'model' : 'models'} from your ElevenLabs account.`);
      } else {
        fail(voicesResult.reason ?? modelsResult.reason);
      }
    });
  };

  return (
    <>
      <Row
        label="ElevenLabs model"
        icon={Sparkles}
        hint={speech.elevenlabsModelsLoadedFromAccount
          ? `Showing ${models.length} text-to-speech models from your ElevenLabs account. Selected model uses ${activeMultiplier}× credits (up to ~$${maxPerThousand} per 1,000 characters).`
          : `Flash and Turbo models use 0.5× credits (half the cost of Multilingual v2 or v3). Selected model uses ${activeMultiplier}× credits (up to ~$${maxPerThousand} per 1,000 characters).`}
      >
        <select
          id={`${idPrefix}-model`}
          aria-label="ElevenLabs model"
          value={settings.elevenlabsModel}
          disabled={saving || loadingAccount}
          onChange={event => {
            const value = event.currentTarget.value;
            const matched = models.find(entry => entry.id === value);
            if (!matched) return;
            saveModel(matched.id, matched.costMultiplier);
          }}
        >
          {!currentModelInList && (
            <option value={settings.elevenlabsModel}>
              {settings.elevenlabsModel} ({activeMultiplier}× credits)
            </option>
          )}
          {models.map(model => {
            const mult = Number(model.costMultiplier.toFixed(2));
            return (
              <option key={model.id} value={model.id}>
                {model.name} ({mult}× credits)
              </option>
            );
          })}
        </select>
      </Row>

      <Row
        label="ElevenLabs voice"
        icon={Volume2}
        hint={speech.elevenlabsLoadedFromAccount
          ? `Showing ${voices.length} voices from your ElevenLabs account.`
          : `Used for ElevenLabs read-aloud and note audio briefings (up to ~$${maxPerThousand} per 1,000 characters with the selected model). Load voices and models from your account below to browse current options.`}
      >
        <select
          id={`${idPrefix}-voice`}
          aria-label="ElevenLabs voice"
          value={currentInList ? settings.elevenlabsVoice : '__custom__'}
          disabled={saving || loadingAccount}
          onChange={event => {
            const value = event.currentTarget.value;
            if (value === '__custom__') return;
            const matched = voices.find(entry => entry.id === value);
            saveVoice(value, matched?.name ?? null);
          }}
        >
          {!currentInList && (
            <option value="__custom__">
              {settings.elevenlabsVoiceName ? `${settings.elevenlabsVoiceName} (${settings.elevenlabsVoice})` : `Custom (${settings.elevenlabsVoice})`}
            </option>
          )}
          {voices.map(voice => (
            <option key={voice.id} value={voice.id}>
              {voice.name}
              {voice.category && voice.category !== 'premade' ? ` [${voice.category}]` : ''}
              {voice.detail ? ` (${voice.detail})` : ''}
            </option>
          ))}
        </select>
      </Row>

      {hasKey && (
        <ActionRow
          icon={RefreshCw}
          disabled={loadingAccount || saving}
          detail="Free"
          onClick={loadAccountCatalog}
        >
          {loadingAccount
            ? 'Loading voices & models from ElevenLabs…'
            : loadedFromAccount
              ? 'Refresh voices & models from ElevenLabs'
              : 'Load voices & models from your ElevenLabs account'}
        </ActionRow>
      )}

      <Row
        label="Custom ElevenLabs voice ID"
        stacked
        hint="Paste any 10 to 40 character voice ID from your ElevenLabs dashboard."
      >
        <div className="speech-custom-id">
          <Field id={`${idPrefix}-custom-id`} label="Voice ID">
            <input
              id={`${idPrefix}-custom-id`}
              value={customId}
              maxLength={40}
              spellCheck={false}
              autoComplete="off"
              placeholder="21m00Tcm4TlvDq8ikWAM"
              onChange={event => { setCustomId(event.currentTarget.value); setCustomError(null); }}
            />
          </Field>
          <button
            type="button"
            className="btn btn-small"
            disabled={saving || !customId.trim() || customId.trim() === settings.elevenlabsVoice}
            onClick={() => {
              const trimmed = customId.trim();
              if (!/^[A-Za-z0-9]{10,40}$/.test(trimmed)) {
                setCustomError('Enter 10 to 40 letters and numbers.');
                return;
              }
              const matched = voices.find(entry => entry.id === trimmed);
              saveVoice(trimmed, matched?.name ?? null);
            }}
          >
            Save voice ID
          </button>
        </div>
        {customError && <p className="error-text" role="alert">{customError}</p>}
      </Row>
    </>
  );
}

/** Full Read aloud section shown inside Settings -> General. */
export function ReadAloudSettings() {
  const { announce, fail, openSettings } = useApp();
  const speech = useSpeech();
  const [saving, run] = useTask();
  const settings = speech.settings;
  const configured = settings?.providers ?? [];
  const hasOpenAi = configured.includes('openai');
  const hasElevenLabs = configured.includes('elevenlabs');
  const elevenMult = settings?.elevenlabsModelCostMultiplier ?? 0.5;
  const elevenMaxPerK = (0.30 * elevenMult).toFixed(2);

  return (
    <Section
      title="Read aloud"
      footer="System voices are free and run on this computer. OpenAI Realtime (gpt-realtime-2.1-mini, $0.60/1M text in and $20/1M audio out via an OpenAI API key, separate from a ChatGPT or Codex subscription) and ElevenLabs (Flash v2.5 uses 0.5× credits at up to ~$0.15 per 1,000 chars; Multilingual v2 and v3 use 1× credits at up to ~$0.30) show the character count and maximum cost before spending by default; you can skip that prompt for direct clicks above."
    >
      <Row
        label="Default service"
        icon={Headphones}
        hint={settings?.pricing[settings.provider] ?? 'Free, using voices on this computer.'}
      >
        <select
          id="speech-default-provider"
          aria-label="Default read-aloud service"
          value={settings?.provider ?? 'system'}
          disabled={saving || !settings}
          onChange={event => {
            const provider = event.currentTarget.value as ReadAloudProvider;
            void run(async () => {
              try {
                await speech.updateSettings({ provider });
                const label = provider === 'system' ? 'System voice (Free)' : provider === 'openai' ? 'OpenAI' : 'ElevenLabs';
                announce(`Default read-aloud service set to ${label}.`);
              } catch (error) {
                fail(error);
              }
            });
          }}
        >
          <option value="system" disabled={!speech.systemAvailable}>
            System voice (Free){!speech.systemAvailable ? ' (unavailable)' : ''}
          </option>
          <option value="openai" disabled={!hasOpenAi}>
            OpenAI Realtime (up to ~$0.09 / clip){!hasOpenAi ? ' (add API key)' : ''}
          </option>
          <option value="elevenlabs" disabled={!hasElevenLabs}>
            ElevenLabs ({Number(elevenMult.toFixed(2))}×, up to ~${elevenMaxPerK} / 1,000 chars){!hasElevenLabs ? ' (add API key)' : ''}
          </option>
        </select>
      </Row>

      {speech.systemAvailable && (
        <Row
          label="System voice"
          icon={Volume2}
          hint={speech.resolvedSystemVoice
            ? `Uses voices installed on this computer. Active voice: ${speech.resolvedSystemVoice.name} (${speech.resolvedSystemVoice.lang}).`
            : 'Uses voices installed on this computer.'}
        >
          <div className="speech-voice-picker">
            <select
              id="speech-system-voice"
              aria-label="System voice"
              value={speech.systemVoiceUri}
              onChange={event => speech.setSystemVoiceUri(event.currentTarget.value)}
            >
              <option value="">
                Automatic{speech.automaticSystemVoice ? ` (${speech.automaticSystemVoice.name})` : ''}
              </option>
              {speech.systemVoices.map(voice => (
                <option key={voice.voiceURI} value={voice.voiceURI}>
                  {voice.name} ({voice.lang})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => speech.previewSystemVoice()}
            >
              <Play size={12} aria-hidden="true" /> Preview
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Refresh system voices"
              aria-label="Refresh system voices"
              onClick={() => {
                void speech.refreshSystemVoices().then(() => announce('Refreshed system voices.'));
              }}
            >
              <RefreshCw size={13} aria-hidden="true" />
            </button>
          </div>
        </Row>
      )}

      <Row label="Speed" icon={Gauge} hint="Applies to articles and agent answers read aloud.">
        <select
          id="speech-default-speed"
          aria-label="Read aloud speed"
          value={speech.speed}
          disabled={saving || !settings}
          onChange={event => speech.setSpeed(Number(event.currentTarget.value))}
        >
          {[...new Set([...SPEECH_SPEEDS, speech.speed])].sort((a, b) => a - b).map(rate => (
            <option key={rate} value={rate}>{rate}×</option>
          ))}
        </select>
      </Row>

      {(hasOpenAi || hasElevenLabs) && <CloudSpeechConfirmControl />}
      {hasOpenAi && <OpenAiVoiceControl idPrefix="general-openai" />}
      {hasElevenLabs && <ElevenLabsVoiceControl idPrefix="general-elevenlabs" />}

      {(!hasOpenAi || !hasElevenLabs) && (
        <ActionRow
          icon={KeyRound}
          detail="Optional"
          onClick={() => openSettings('providers', 'settings-providers')}
        >
          {hasOpenAi
            ? 'Add an ElevenLabs API key for ElevenLabs voices'
            : hasElevenLabs
              ? 'Add an OpenAI API key for OpenAI voices'
              : 'Add an OpenAI or ElevenLabs API key for cloud voices'}
        </ActionRow>
      )}
    </Section>
  );
}
