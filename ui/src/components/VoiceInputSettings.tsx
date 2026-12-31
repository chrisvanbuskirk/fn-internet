import { useEffect, useState } from 'react';
import { Cpu, Download, Languages } from 'lucide-react';
import { agentApi } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { sizeText } from '../lib/format.ts';
import { native } from '../lib/native.ts';
import type { HostSettings, TranscriptionTools, VoiceInputChoice, VoiceStatus } from '../lib/types.ts';
import { refreshVoiceStatus } from '../lib/voice-input.tsx';
import { ActionRow, DisclosureRow, Row, Section, StatusRow } from './form.tsx';

/** Whisper knows about a hundred languages. These are the ones offered by name; Automatic hears the rest. */
const LANGUAGES: [code: string, name: string][] = [
  ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'],
  ['nl', 'Dutch'], ['sv', 'Swedish'], ['no', 'Norwegian'], ['da', 'Danish'], ['fi', 'Finnish'], ['pl', 'Polish'],
  ['uk', 'Ukrainian'], ['ru', 'Russian'], ['tr', 'Turkish'], ['ar', 'Arabic'], ['he', 'Hebrew'], ['hi', 'Hindi'],
  ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['vi', 'Vietnamese'], ['id', 'Indonesian'],
];

const MODEL_NAMES: Record<string, string> = {
  'ggml-base.bin': 'Base',
  'ggml-small.bin': 'Small',
  'ggml-large-v3-turbo-q5_0.bin': 'Large v3 Turbo (Q5)',
};
const modelName = (file: string) => MODEL_NAMES[file] ?? file;

const MICROPHONE: Record<VoiceStatus['microphone'], { state: 'on' | 'off' | 'problem'; text: string } | null> = {
  granted: { state: 'on', text: 'Allowed.' },
  undetermined: { state: 'off', text: 'macOS asks the first time you press the mic.' },
  denied: { state: 'problem', text: 'Turned off. Turn fn internet on in System Settings, Privacy & Security, Microphone.' },
  restricted: { state: 'problem', text: 'This Mac doesn’t allow apps to use the microphone.' },
  unknown: null,
};

/**
 * Voice input's row in General: which downloaded Whisper model turns speech into text, and in which language. The
 * models are the podcast transcripts' own, in the same folder, downloaded and checked the same way, so one download
 * serves both. Saving changes only the shell's choice and never restarts the server.
 */
export function VoiceInputSettings({ settings, onSettings }: { settings: HostSettings; onSettings(next: HostSettings): void }) {
  const { announce, fail, epoch, server } = useApp();
  const [busy, run] = useTask();
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [tools, setTools] = useState<TranscriptionTools | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const choice: VoiceInputChoice = settings.voiceInput ?? { model: null, language: null };

  useEffect(() => { void refreshVoiceStatus().then(setStatus); }, [settings.voiceInput]);
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<TranscriptionTools>('/podcast-tools').then(next => { if (active) setTools(next); }).catch(error => { if (active) fail(error); });
    return () => { active = false; };
  }, [fail, epoch, server.state]);

  const save = (next: VoiceInputChoice, said: string) => run(async () => {
    onSettings(await native.updateSettings({ voiceInput: next }));
    setStatus(await refreshVoiceStatus());
    announce(said);
  });
  const download = (id: string) => run(async () => {
    setDownloading(id);
    try {
      await agentApi('/podcast-tools/models/download', { method: 'POST', body: { id } });
      setTools(await api<TranscriptionTools>('/podcast-tools'));
      setStatus(await refreshVoiceStatus());
      announce('Model verified and ready for voice input.');
    } finally { setDownloading(null); }
  });

  const models = status?.models ?? [];
  const chosenMissing = Boolean(choice.model && !models.some(model => model.name === choice.model));
  const microphone = status ? MICROPHONE[status.microphone] : null;
  const recommended = status?.gpu ? 'Large v3 Turbo' : 'Base';
  return (
    <Section
      id="settings-voice-input"
      title="Voice input"
      footer="The mic beside a message box turns what you say into text with Whisper, on this computer. Nothing you say leaves it, and nothing is sent until you press Send. The models are the same ones podcast transcripts use."
    >
      <StatusRow
        state={!status ? 'off' : status.available ? 'on' : chosenMissing || !status.processor ? 'problem' : 'off'}
        hint={!status ? 'Checking…' : !status.processor ? 'This computer’s processor is older than Whisper needs, so voice input isn’t available.' : status.model
          ? `Using ${modelName(status.model)}${status.gpu ? ', on this Mac’s graphics chip' : ''}.`
          : chosenMissing ? 'The chosen model is missing. Choose another, or download it again.' : 'Download a model below to turn the mic on.'}
      >
        On this computer (free)
      </StatusRow>
      {microphone && <StatusRow state={microphone.state} hint={microphone.text}>Microphone</StatusRow>}
      <Row label="Model" icon={Cpu} hint={`Automatic uses ${recommended} when it’s downloaded${status?.gpu ? ', which is quick on Apple silicon' : ', the quickest without a graphics chip'}.`}>
        <select
          id="voice-input-model"
          aria-label="Voice input model"
          value={choice.model ?? ''}
          disabled={busy || !status}
          onChange={event => {
            const model = event.currentTarget.value || null;
            void save({ ...choice, model }, model ? `Voice input uses ${modelName(model)}.` : 'Voice input picks its model.');
          }}
        >
          <option value="">Automatic</option>
          {models.map(model => <option key={model.name} value={model.name}>{modelName(model.name)} · {sizeText(model.bytes)}</option>)}
          {chosenMissing && choice.model && <option value={choice.model}>{modelName(choice.model)} (missing)</option>}
        </select>
      </Row>
      <Row label="Language" icon={Languages} hint="Automatic hears which language you speak. Choosing yours is a little quicker and surer.">
        <select
          id="voice-input-language"
          aria-label="Voice input language"
          value={choice.language ?? ''}
          disabled={busy || !status}
          onChange={event => {
            const language = event.currentTarget.value || null;
            const name = LANGUAGES.find(([code]) => code === language)?.[1];
            void save({ ...choice, language }, name ? `Voice input listens for ${name}.` : 'Voice input hears which language you speak.');
          }}
        >
          <option value="">Automatic</option>
          {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          {choice.language && !LANGUAGES.some(([code]) => code === choice.language) && <option value={choice.language}>{choice.language}</option>}
        </select>
      </Row>
      {tools?.catalog && (
        <DisclosureRow summary="Download a Whisper model" icon={Download} open={status ? !status.available : false}>
          <p className="hint">From Hugging Face, checked by its size and SHA-256 before it’s used. Base is quickest and fine for short messages. Large v3 Turbo makes fewer mistakes and is quick on Apple silicon, but on other computers it’s many times slower than Base.</p>
          {tools.catalog.map(model => {
            const installed = models.some(file => file.name === model.name && file.bytes === model.bytes);
            return (
              <ActionRow key={model.id} disabled={busy || installed} onClick={() => void download(model.id)}
                detail={installed ? 'Downloaded' : downloading === model.id ? 'Downloading…' : sizeText(model.bytes)}>
                {model.label}
              </ActionRow>
            );
          })}
          {downloading && <p role="status" className="hint">Downloading and checking the model…</p>}
          {status && <p className="hint">Models are kept in <code>{status.modelsFolder}</code>.</p>}
        </DisclosureRow>
      )}
    </Section>
  );
}
