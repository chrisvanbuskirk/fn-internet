import { useState } from 'react';
import { Gauge, Headphones, KeyRound, Play, RefreshCw, ShieldCheck, Sparkles, Volume2 } from 'lucide-react';
import { useApp, useTask } from '../lib/context.ts';
import { speedOptions, useSpeech } from '../lib/speech.tsx';
import type { ReadAloudProvider } from '../lib/types.ts';
import { ActionRow, DisclosureRow, Row, Section } from './form.tsx';
import { Field, Switch } from './ui.tsx';

/** Opt-out switch (off by default) for direct OpenAI Realtime and ElevenLabs audio cost confirmations. One value for both. */
function CloudSpeechConfirmControl() {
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

function OpenAiVoiceControl() {
  const { announce } = useApp();
  const speech = useSpeech();
  const [saving, run] = useTask();
  const settings = speech.settings;
  if (!settings) return null;

  return (
    <Row
      label="OpenAI voice"
      icon={Volume2}
      hint="At most ~$0.09 a clip, with gpt-realtime-2.1-mini."
    >
      <select
        id="speech-openai-voice"
        aria-label="OpenAI voice"
        value={settings.openaiVoice}
        disabled={saving}
        onChange={event => {
          const voice = event.currentTarget.value;
          void run(async () => {
            await speech.updateSettings({ openaiVoice: voice });
            const label = settings.openaiVoices.find(entry => entry.id === voice)?.name ?? voice;
            announce(`OpenAI voice set to ${label}.`);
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

/** ElevenLabs model and voice: built-in presets, voices and models loaded for free from the person's account, or any other voice by its ID. */
function ElevenLabsVoiceControl() {
  const { announce, fail } = useApp();
  const speech = useSpeech();
  const [saving, run] = useTask();
  /** What's typed into another voice's ID, or null while that isn't being asked for. */
  const [customId, setCustomId] = useState<string | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const settings = speech.settings;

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
      await speech.updateSettings({
        elevenlabsVoice: voiceId,
        ...(voiceName !== undefined ? { elevenlabsVoiceName: voiceName } : {}),
      });
      const matched = voices.find(entry => entry.id === voiceId);
      setCustomId(null);
      announce(`ElevenLabs voice set to ${voiceName ?? matched?.name ?? voiceId}.`);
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
          ? `${models.length} text-to-speech models from your ElevenLabs account. This one costs up to ~$${maxPerThousand} per 1,000 characters.`
          : `Flash and Turbo cost half as much as Multilingual v2 or v3. This one costs up to ~$${maxPerThousand} per 1,000 characters.`}
      >
        <select
          id="speech-elevenlabs-model"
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
          ? `${voices.length} voices from your ElevenLabs account.`
          : 'ElevenLabs’s own voices. Load your account’s below.'}
      >
        <select
          id="speech-elevenlabs-voice"
          aria-label="ElevenLabs voice"
          value={customId !== null ? '__other__' : currentInList ? settings.elevenlabsVoice : '__custom__'}
          disabled={saving || loadingAccount}
          onChange={event => {
            const value = event.currentTarget.value;
            setCustomError(null);
            if (value === '__other__') { setCustomId(''); return; }
            setCustomId(null);
            if (value === '__custom__' || value === settings.elevenlabsVoice) return;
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
          <option value="__other__">Another voice, by its ID…</option>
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

      {customId !== null && (
        <form className="form-sub" onSubmit={event => {
          event.preventDefault();
          const trimmed = customId.trim();
          if (!/^[A-Za-z0-9]{10,40}$/.test(trimmed)) { setCustomError('Enter 10 to 40 letters and numbers.'); return; }
          saveVoice(trimmed, voices.find(entry => entry.id === trimmed)?.name ?? null);
        }}>
          <Field id="speech-elevenlabs-custom-id" label="Voice ID" hint="Paste it from your ElevenLabs dashboard.">
            <input id="speech-elevenlabs-custom-id" value={customId} maxLength={40} autoFocus spellCheck={false} autoComplete="off" placeholder="21m00Tcm4TlvDq8ikWAM" onChange={event => { setCustomId(event.currentTarget.value); setCustomError(null); }} />
          </Field>
          {customError && <p className="error-text" role="alert">{customError}</p>}
          <div className="form-buttons">
            <button type="button" className="btn" disabled={saving} onClick={() => { setCustomId(null); setCustomError(null); }}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving || !customId.trim()}>Save</button>
          </div>
        </form>
      )}
    </>
  );
}

/**
 * Full Read aloud section shown inside Settings -> General. Under an answer it keeps to the service, voice, and speed:
 * skipping cost prompts and adding a key stay in Settings, where the person goes on purpose.
 */
export function ReadAloudSettings({ inChat = false }: { inChat?: boolean } = {}) {
  const { announce, openSettings } = useApp();
  const speech = useSpeech();
  const [saving, run] = useTask();
  const settings = speech.settings;
  const configured = settings?.providers ?? [];
  const hasOpenAi = configured.includes('openai');
  const hasElevenLabs = configured.includes('elevenlabs');
  const elevenMult = settings?.elevenlabsModelCostMultiplier ?? 0.5;
  const elevenMaxPerK = (0.30 * elevenMult).toFixed(2);
  const chosen = settings?.provider ?? 'system';
  // One article, or a note's audio, can still use a service that isn't the default, so its voice stays a click away.
  const others = ([['openai', 'OpenAI'], ['elevenlabs', 'ElevenLabs']] as const).filter(([id]) => configured.includes(id) && id !== chosen);

  return (
    <Section
      title={inChat ? undefined : 'Read aloud'}
      footer={inChat
        ? 'System voices are free and run on this computer. OpenAI and ElevenLabs use your API key, and show the most a clip can cost before each one, unless you skipped that in Settings. Choosing one here spends nothing.'
        : 'System voices are free and run on this computer. OpenAI and ElevenLabs use your API key, and show the character count and the most a clip can cost before each one, unless you skip that for your own clicks. Their voices read notes’ audio briefings too.'}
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
              await speech.updateSettings({ provider });
              const label = provider === 'system' ? 'System voice (Free)' : provider === 'openai' ? 'OpenAI' : 'ElevenLabs';
              announce(`Default read-aloud service set to ${label}.`);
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
          {speedOptions(speech.speed).map(rate => (
            <option key={rate} value={rate}>{rate}×</option>
          ))}
        </select>
      </Row>

      {chosen === 'openai' && hasOpenAi && <OpenAiVoiceControl />}
      {chosen === 'elevenlabs' && hasElevenLabs && <ElevenLabsVoiceControl />}
      {!inChat && (hasOpenAi || hasElevenLabs) && <CloudSpeechConfirmControl />}
      {!inChat && others.length > 0 && (
        <DisclosureRow id="settings-cloud-voices" icon={Volume2} summary={<span className="form-link-text"><span className="form-link-title">{others.map(([, name]) => name).join(' and ')} voices</span><span className="hint">For one article, or a note’s audio, when you pick {others.length > 1 ? 'one of them' : 'it'} there.</span></span>}>
          {others.map(([id]) => id === 'openai' ? <OpenAiVoiceControl key={id} /> : <ElevenLabsVoiceControl key={id} />)}
        </DisclosureRow>
      )}

      {!inChat && (!hasOpenAi || !hasElevenLabs) && (
        <ActionRow
          id={others.length === 0 ? 'settings-cloud-voices' : undefined}
          icon={KeyRound}
          detail="Optional"
          onClick={() => openSettings('providers', hasOpenAi ? 'settings-provider-elevenlabs' : hasElevenLabs ? 'settings-provider-openai' : undefined)}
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
