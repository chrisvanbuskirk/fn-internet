import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { agentApi, agentAudioBlob } from './agent.ts';
import { api } from './api.ts';
import { useApp } from './context.ts';
import { native } from './native.ts';
import { usePodcastPlayback } from './podcast-playback.tsx';
import { chooseBestSystemVoice, chunksForArticle, chunksForChat, sortSystemVoices, SPEECH_SPEEDS, type SystemVoiceCandidate } from './speech-text.ts';
import type { CloudSpeechProvider, ReadAloudProvider, SpeechModelOption, SpeechModelsResult, SpeechPreview, SpeechSettingsView, SpeechVoiceOption, SpeechVoicesResult } from './types.ts';

const SYSTEM_VOICE_STORAGE_KEY = 'fn-speech-system-voice';
const MAX_CACHED_CLIPS = 6;
const MAX_SPEECH_PAYLOAD_CHARS = 40_000;
const NATIVE_START_WATCHDOG_MS = 4_000;
const PAGE_LISTEN_MAC_ONLY = 'Listening in reading mode uses the Mac’s own voices, so it is only in the Mac app.';
const SPEECH_SETTINGS_EVENT = 'fn:speech-settings-changed';

export function speechSettingsChanged(): void {
  window.dispatchEvent(new Event(SPEECH_SETTINGS_EVENT));
}

/** Preset read-aloud speeds plus the current custom speed when outside the presets, sorted ascending. */
export function speedOptions(currentSpeed: number): number[] {
  return [...new Set<number>([...SPEECH_SPEEDS, currentSpeed])].sort((a, b) => a - b);
}

export interface SpeechTarget {
  /** Stable identifier for the article or chat message being read aloud. */
  id: string;
  /**
   * `page` is the article reading mode shows. Its words never come to the window: the shell holds them and the Mac's own
   * voice reads them, so `text` is empty and only the free system voice on a Mac can read it.
   */
  kind: 'article' | 'chat' | 'page';
  title: string;
  subtitle: string;
  text: string;
  /** For `page`: the page load whose reading mode article this is, as the shell numbers it. */
  load?: number;
}

export interface SpeechPendingConfirm {
  target: SpeechTarget;
  preview: SpeechPreview;
  voiceLabel: string;
  loading: boolean;
  error: string | null;
}

export interface SpeechSession {
  target: SpeechTarget;
  mode: ReadAloudProvider;
  providerLabel: string;
  voiceLabel: string;
  playing: boolean;
  /** Chunk index & count for free OS speech mode. */
  chunkIndex: number;
  chunkCount: number;
  /** Elapsed time & duration in seconds for cloud audio playback mode. */
  time: number;
  duration: number;
  truncated: boolean;
}

function readStoredSystemVoice(): string {
  try { return localStorage.getItem(SYSTEM_VOICE_STORAGE_KEY) ?? ''; }
  catch { return ''; }
}

function writeStoredSystemVoice(uri: string): void {
  try {
    if (uri) localStorage.setItem(SYSTEM_VOICE_STORAGE_KEY, uri);
    else localStorage.removeItem(SYSTEM_VOICE_STORAGE_KEY);
  } catch { /* Private mode or quota. */ }
}

function hasSpeechSynthesis(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

function trimSpeechInput(text: string): string {
  if (text.length <= MAX_SPEECH_PAYLOAD_CHARS) return text;
  let end = MAX_SPEECH_PAYLOAD_CHARS;
  const prev = text.charCodeAt(end - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function voiceLabelFor(settings: SpeechSettingsView | null, elevenVoices: readonly SpeechVoiceOption[], provider: CloudSpeechProvider, voiceId: string): string {
  if (provider === 'openai') {
    const match = settings?.openaiVoices.find(entry => entry.id === voiceId);
    return match ? match.name : voiceId;
  }
  const match = elevenVoices.find(entry => entry.id === voiceId)
    ?? settings?.elevenlabsPresets.find(entry => entry.id === voiceId);
  if (match) return match.name;
  if (settings && settings.elevenlabsVoice === voiceId && settings.elevenlabsVoiceName) {
    return settings.elevenlabsVoiceName;
  }
  return voiceId;
}

function useSpeechController() {
  const { announce, epoch, fail, server } = useApp();
  const podcast = usePodcastPlayback();
  const webSpeechAvailable = hasSpeechSynthesis();

  const [settings, setSettings] = useState<SpeechSettingsView | null>(null);
  const [nativeSpeechAvailable, setNativeSpeechAvailable] = useState(false);
  const [systemVoices, setSystemVoices] = useState<SystemVoiceCandidate[]>([]);
  const [systemVoiceUri, setSystemVoiceUriState] = useState<string>(readStoredSystemVoice);
  const [elevenlabsVoices, setElevenlabsVoices] = useState<SpeechVoiceOption[]>([]);
  const [elevenlabsLoadedFromAccount, setElevenlabsLoadedFromAccount] = useState(false);
  const [loadingElevenLabsVoices, setLoadingElevenLabsVoices] = useState(false);
  const [elevenlabsModels, setElevenlabsModels] = useState<SpeechModelOption[]>([]);
  const [elevenlabsModelsLoadedFromAccount, setElevenlabsModelsLoadedFromAccount] = useState(false);
  const [loadingElevenLabsModels, setLoadingElevenLabsModels] = useState(false);

  const [session, setSession] = useState<SpeechSession | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<SpeechPendingConfirm | null>(null);
  const [previewingTargetId, setPreviewingTargetId] = useState<string | null>(null);
  const [speed, setSpeedState] = useState(1);
  const [volume, setVolumeState] = useState(1);

  const audioRef = useRef<HTMLAudioElement>(null);
  const chunksRef = useRef<string[]>([]);
  const chunkIndexRef = useRef(0);
  // Reading mode's article, while it's what is read aloud. The shell holds its words; this knows only how many parts.
  const pageRef = useRef<{ load: number; parts: number } | null>(null);
  const generationRef = useRef(0);
  const settingsSeqRef = useRef(0);
  const previewReqRef = useRef(0);
  const watchdogRef = useRef<number | undefined>(undefined);
  const sessionRef = useRef<SpeechSession | null>(null);
  sessionRef.current = session;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const settingsRef = useRef<SpeechSettingsView | null>(null);
  settingsRef.current = settings;
  const nativeSpeechRef = useRef(nativeSpeechAvailable);
  nativeSpeechRef.current = nativeSpeechAvailable;
  const systemVoicesRef = useRef<SystemVoiceCandidate[]>([]);
  systemVoicesRef.current = systemVoices;
  const webVoicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const systemVoiceUriRef = useRef(systemVoiceUri);
  systemVoiceUriRef.current = systemVoiceUri;
  const elevenVoicesRef = useRef<SpeechVoiceOption[]>([]);
  elevenVoicesRef.current = elevenlabsVoices;

  const systemAvailable = nativeSpeechAvailable || webSpeechAvailable;

  // Bounded session cache of generated cloud audio clips by SHA-256 digest so replaying costs $0.
  const clipCacheRef = useRef<Map<string, string>>(new Map());

  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current !== undefined) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = undefined;
    }
  }, []);

  const stopEngines = useCallback(() => {
    clearWatchdog();
    if (nativeSpeechRef.current) {
      void native.speechStop().catch(() => {});
    }
    if (webSpeechAvailable) {
      try { window.speechSynthesis.cancel(); } catch { /* Ignore engine error. */ }
    }
  }, [clearWatchdog, webSpeechAvailable]);

  const loadSettings = useCallback(async () => {
    if (server.state !== 'running') return;
    const seq = ++settingsSeqRef.current;
    try {
      const next = await api<SpeechSettingsView>('/speech/settings');
      if (seq !== settingsSeqRef.current) return;
      setSettings(next);
      setSpeedState(next.speed);
      if (!next.providers.includes('elevenlabs')) {
        setElevenlabsLoadedFromAccount(false);
        setElevenlabsVoices(next.elevenlabsPresets);
        setElevenlabsModelsLoadedFromAccount(false);
        setElevenlabsModels(next.elevenlabsModelPresets);
      } else {
        setElevenlabsVoices(current => (current.length > 0 ? current : next.elevenlabsPresets));
        setElevenlabsModels(current => (current.length > 0 ? current : next.elevenlabsModelPresets));
      }
    } catch { /* Non-fatal if server is restarting. */ }
  }, [server.state]);

  useEffect(() => {
    void loadSettings();
    const onChanged = () => void loadSettings();
    window.addEventListener(SPEECH_SETTINGS_EVENT, onChanged);
    return () => window.removeEventListener(SPEECH_SETTINGS_EVENT, onChanged);
  }, [epoch, loadSettings]);

  const reconcileStoredVoice = useCallback((loaded: readonly SystemVoiceCandidate[]) => {
    const stored = systemVoiceUriRef.current;
    if (!stored || !loaded.length) return;
    if (loaded.some(voice => voice.voiceURI === stored)) return;
    // Migrate legacy display-label values saved before the voiceURI serialization fix.
    const byLabel = loaded.find(voice => `${voice.name} (${voice.lang})` === stored);
    const nextUri = byLabel ? byLabel.voiceURI : '';
    if (byLabel || /\([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\)$/.test(stored)) {
      systemVoiceUriRef.current = nextUri;
      setSystemVoiceUriState(nextUri);
      writeStoredSystemVoice(nextUri);
    }
  }, []);

  const loadWebVoices = useCallback(() => {
    if (nativeSpeechRef.current || !webSpeechAvailable) return;
    const loaded = window.speechSynthesis.getVoices();
    if (!loaded.length) return;
    const locale = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
    webVoicesRef.current = loaded;
    const localOnly = loaded.filter(voice => voice.localService);
    const sorted = sortSystemVoices(localOnly.length > 0 ? localOnly : loaded, locale);
    systemVoicesRef.current = sorted;
    setSystemVoices(sorted);
    reconcileStoredVoice(sorted);
  }, [reconcileStoredVoice, webSpeechAvailable]);

  const refreshSystemVoices = useCallback(async () => {
    const locale = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
    try {
      const nativeResult = await native.speechVoices();
      if (nativeResult.available) {
        nativeSpeechRef.current = true;
        setNativeSpeechAvailable(true);
        const sorted = sortSystemVoices(nativeResult.voices, locale);
        systemVoicesRef.current = sorted;
        setSystemVoices(sorted);
        reconcileStoredVoice(sorted);
        return;
      }
    } catch { /* Fall back to Web Speech API outside macOS shell. */ }
    loadWebVoices();
  }, [loadWebVoices, reconcileStoredVoice]);

  // Load installed OS voices (preferring native macOS AVFoundation so downloaded Premium/Enhanced voices appear).
  useEffect(() => {
    void refreshSystemVoices();
    const onFocus = () => void refreshSystemVoices();
    window.addEventListener('focus', onFocus);
    let timer: number | undefined;
    if (webSpeechAvailable) {
      const synth = window.speechSynthesis;
      synth.addEventListener?.('voiceschanged', loadWebVoices);
      timer = window.setTimeout(loadWebVoices, 250);
    }
    return () => {
      window.removeEventListener('focus', onFocus);
      if (timer !== undefined) window.clearTimeout(timer);
      if (webSpeechAvailable) {
        window.speechSynthesis.removeEventListener?.('voiceschanged', loadWebVoices);
      }
    };
  }, [loadWebVoices, refreshSystemVoices, webSpeechAvailable]);

  const resetAudio = useCallback(() => {
    const player = audioRef.current;
    if (!player) return;
    player.pause();
    player.removeAttribute('src');
    player.load();
  }, []);

  const stop = useCallback(() => {
    generationRef.current += 1;
    stopEngines();
    resetAudio();
    chunksRef.current = [];
    chunkIndexRef.current = 0;
    pageRef.current = null;
    setSession(null);
  }, [resetAudio, stopEngines]);

  /** How many parts the text being read aloud has, wherever its words are kept. */
  const partCount = useCallback(() => pageRef.current ? pageRef.current.parts : chunksRef.current.length, []);

  // Stop read-aloud if the user starts a podcast episode.
  useEffect(() => {
    const onPodcastStarted = () => {
      if (sessionRef.current) stop();
    };
    window.addEventListener('fn:podcast-started', onPodcastStarted);
    return () => window.removeEventListener('fn:podcast-started', onPodcastStarted);
  }, [stop]);

  // Revoke any in-memory cloud audio blob URLs and stop speech on unmount.
  useEffect(() => () => {
    generationRef.current += 1;
    stopEngines();
    for (const url of clipCacheRef.current.values()) URL.revokeObjectURL(url);
    clipCacheRef.current.clear();
  }, [stopEngines]);

  const updateSettings = useCallback(async (patch: {
    provider?: ReadAloudProvider;
    openaiVoice?: string;
    elevenlabsVoice?: string;
    elevenlabsVoiceName?: string | null;
    elevenlabsModel?: string;
    elevenlabsModelCostMultiplier?: number;
    speed?: number;
    skipConfirmation?: boolean;
  }): Promise<SpeechSettingsView> => {
    const next = await api<SpeechSettingsView>('/speech/settings', { method: 'PATCH', body: patch });
    setSettings(next);
    if (patch.speed !== undefined) {
      setSpeedState(next.speed);
      if (audioRef.current) audioRef.current.playbackRate = next.speed;
    }
    speechSettingsChanged();
    return next;
  }, []);

  const loadElevenLabsVoices = useCallback(async (): Promise<SpeechVoiceOption[]> => {
    setLoadingElevenLabsVoices(true);
    try {
      const result = await agentApi<SpeechVoicesResult>('/speech/voices', { method: 'POST', body: { provider: 'elevenlabs' } });
      setElevenlabsVoices(result.voices);
      setElevenlabsLoadedFromAccount(result.fetchedFromAccount);
      return result.voices;
    } finally {
      setLoadingElevenLabsVoices(false);
    }
  }, []);

  const loadElevenLabsModels = useCallback(async (): Promise<SpeechModelOption[]> => {
    setLoadingElevenLabsModels(true);
    try {
      const result = await agentApi<SpeechModelsResult>('/speech/models', { method: 'POST', body: { provider: 'elevenlabs' } });
      setElevenlabsModels(result.models);
      setElevenlabsModelsLoadedFromAccount(result.fetchedFromAccount);
      return result.models;
    } finally {
      setLoadingElevenLabsModels(false);
    }
  }, []);

  const speakChunk = useCallback((index: number, gen: number, overrideRate?: number, overrideVolume?: number) => {
    if ((!nativeSpeechRef.current && !webSpeechAvailable) || gen !== generationRef.current) return;
    const chunks = chunksRef.current;
    const page = pageRef.current;
    // Reading mode's article has an unknown number of parts until the shell answers for the first.
    const known = page ? (page.parts > 0 || index > 0) : true;
    if (index < 0 || (known && index >= partCount())) {
      clearWatchdog();
      pageRef.current = null;
      setSession(null);
      return;
    }
    chunkIndexRef.current = index;
    const locale = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
    const voice = chooseBestSystemVoice(systemVoicesRef.current, systemVoiceUriRef.current, locale);
    const rate = overrideRate ?? speedRef.current;
    const vol = overrideVolume ?? volumeRef.current;
    setSession(prev => prev ? { ...prev, playing: true, chunkIndex: index, voiceLabel: voice ? voice.name : 'Default voice' } : null);

    if (page) {
      if (!nativeSpeechRef.current) return;
      clearWatchdog();
      watchdogRef.current = window.setTimeout(() => {
        if (gen !== generationRef.current) return;
        watchdogRef.current = undefined;
        void native.speechStop().catch(() => {});
        setSession(prev => prev ? { ...prev, playing: false } : null);
        fail(new Error('Your system speech voice did not start. Try refreshing system voices or choosing another voice in Settings.'));
      }, NATIVE_START_WATCHDOG_MS);
      void native.browserReaderListen({ id: gen, load: page.load, part: index, voiceUri: voice?.voiceURI ?? null, rate, volume: vol })
        .then(answer => {
          if (gen !== generationRef.current || pageRef.current !== page) return;
          page.parts = answer.parts;
          setSession(prev => prev ? { ...prev, chunkCount: answer.parts } : null);
        })
        .catch((error: unknown) => {
          if (gen !== generationRef.current) return;
          clearWatchdog();
          pageRef.current = null;
          setSession(null);
          fail(new Error(typeof error === 'string' ? error : error instanceof Error ? error.message : 'Your system speech voice stopped unexpectedly.'));
        });
      return;
    }

    if (nativeSpeechRef.current) {
      clearWatchdog();
      watchdogRef.current = window.setTimeout(() => {
        if (gen !== generationRef.current) return;
        watchdogRef.current = undefined;
        void native.speechStop().catch(() => {});
        setSession(prev => prev ? { ...prev, playing: false } : null);
        fail(new Error('Your system speech voice did not start. Try refreshing system voices or choosing another voice in Settings.'));
      }, NATIVE_START_WATCHDOG_MS);
      void native.speechSpeak({
        id: gen,
        text: chunks[index]!,
        voiceUri: voice?.voiceURI ?? null,
        rate,
        volume: vol,
      }).catch(() => {
        if (gen !== generationRef.current) return;
        clearWatchdog();
        setSession(prev => prev ? { ...prev, playing: false } : null);
        fail(new Error('Your system speech voice stopped unexpectedly.'));
      });
      return;
    }

    const synth = window.speechSynthesis;
    try { synth.cancel(); } catch { /* Ignore. */ }
    const utterance = new SpeechSynthesisUtterance(chunks[index]!);
    const webVoice = voice ? webVoicesRef.current.find(candidate => candidate.voiceURI === voice.voiceURI) ?? null : null;
    if (webVoice) {
      utterance.voice = webVoice;
      utterance.lang = webVoice.lang;
    }
    utterance.rate = rate;
    utterance.volume = vol;
    utterance.onend = () => {
      if (gen !== generationRef.current) return;
      const nextIndex = index + 1;
      if (nextIndex < chunksRef.current.length) {
        speakChunk(nextIndex, gen);
      } else {
        setSession(null);
      }
    };
    utterance.onerror = event => {
      if (gen !== generationRef.current) return;
      if (event.error === 'canceled' || event.error === 'interrupted') return;
      setSession(prev => prev ? { ...prev, playing: false } : null);
      fail(new Error('Your system speech voice stopped unexpectedly.'));
    };
    synth.speak(utterance);
  }, [clearWatchdog, fail, partCount, webSpeechAvailable]);

  const setSystemVoiceUri = useCallback((uri: string) => {
    systemVoiceUriRef.current = uri;
    setSystemVoiceUriState(uri);
    writeStoredSystemVoice(uri);
    const current = sessionRef.current;
    if (current?.mode === 'system') {
      const locale = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
      const voice = chooseBestSystemVoice(systemVoicesRef.current, uri, locale);
      setSession(prev => prev ? { ...prev, voiceLabel: voice ? voice.name : 'Default voice' } : null);
      if (current.playing) {
        const gen = ++generationRef.current;
        speakChunk(chunkIndexRef.current, gen);
      }
    }
  }, [speakChunk]);

  // Advance native macOS speech chunks when AVSpeechSynthesizer reports lifecycle events.
  useEffect(() => native.onNativeSpeechEvent(event => {
    if (event.id !== generationRef.current) return;
    clearWatchdog();
    if (event.kind === 'start') {
      return;
    }
    if (event.kind === 'end') {
      const current = sessionRef.current;
      if (!current || current.mode !== 'system' || !current.playing) return;
      const nextIndex = chunkIndexRef.current + 1;
      if (nextIndex < partCount()) {
        const nextGen = ++generationRef.current;
        speakChunk(nextIndex, nextGen);
      } else {
        pageRef.current = null;
        setSession(null);
      }
    } else if (event.kind === 'cancel') {
      setSession(prev => prev && prev.mode === 'system' ? { ...prev, playing: false } : prev);
    } else if (event.kind === 'error') {
      setSession(prev => prev ? { ...prev, playing: false } : null);
      fail(new Error('The selected system speech voice could not play. Try refreshing voices or picking another voice in Settings.'));
    }
  }), [clearWatchdog, fail, partCount, speakChunk]);

  const startSystemSpeech = useCallback((target: SpeechTarget) => {
    if (target.kind === 'page') {
      if (!nativeSpeechRef.current || target.load === undefined) {
        fail(new Error(PAGE_LISTEN_MAC_ONLY));
        return;
      }
      stop();
      setPendingConfirm(null);
      podcast.pause();
      const pageVoice = chooseBestSystemVoice(systemVoicesRef.current, systemVoiceUriRef.current, navigator.language || 'en-US');
      pageRef.current = { load: target.load, parts: 0 };
      const pageGen = ++generationRef.current;
      setSession({
        target,
        mode: 'system',
        providerLabel: 'System voice (Free)',
        voiceLabel: pageVoice ? pageVoice.name : 'Default voice',
        playing: true,
        chunkIndex: 0,
        chunkCount: 0,
        time: 0,
        duration: 0,
        truncated: false,
      });
      speakChunk(0, pageGen);
      return;
    }
    if (!systemAvailable) {
      fail(new Error('System speech voices are not available in this window. Configure OpenAI or ElevenLabs in Settings to read aloud.'));
      return;
    }
    const chunks = target.kind === 'article'
      ? chunksForArticle(target.title, target.text)
      : chunksForChat(target.text);
    if (!chunks.length) {
      fail(new Error('There is no readable text to read aloud.'));
      return;
    }
    stop();
    setPendingConfirm(null);
    podcast.pause();
    const voice = chooseBestSystemVoice(systemVoicesRef.current, systemVoiceUriRef.current, navigator.language || 'en-US');
    chunksRef.current = chunks;
    chunkIndexRef.current = 0;
    const gen = ++generationRef.current;
    setSession({
      target,
      mode: 'system',
      providerLabel: 'System voice (Free)',
      voiceLabel: voice ? voice.name : 'Default voice',
      playing: true,
      chunkIndex: 0,
      chunkCount: chunks.length,
      time: 0,
      duration: 0,
      truncated: false,
    });
    speakChunk(0, gen);
  }, [fail, podcast, speakChunk, stop, systemAvailable]);

  const playCloudAudio = useCallback((target: SpeechTarget, preview: SpeechPreview, blobUrl: string) => {
    stop();
    setPendingConfirm(null);
    podcast.pause();
    const player = audioRef.current;
    if (!player) return;
    const gen = ++generationRef.current;
    const label = voiceLabelFor(settingsRef.current, elevenVoicesRef.current, preview.provider, preview.voice);
    setSession({
      target,
      mode: preview.provider,
      providerLabel: preview.provider === 'openai' ? 'OpenAI' : 'ElevenLabs',
      voiceLabel: label,
      playing: true,
      chunkIndex: 0,
      chunkCount: 0,
      time: 0,
      duration: 0,
      truncated: preview.truncated,
    });
    player.src = blobUrl;
    player.playbackRate = speedRef.current;
    player.volume = volumeRef.current;
    void player.play().catch(error => {
      if (gen !== generationRef.current || (error as Error).name === 'AbortError') return;
      if (clipCacheRef.current.get(preview.digest) === blobUrl) {
        URL.revokeObjectURL(blobUrl);
        clipCacheRef.current.delete(preview.digest);
      }
      resetAudio();
      setSession(null);
      fail(error);
    });
  }, [fail, podcast, resetAudio, stop]);

  const cacheClipUrl = useCallback((digest: string, blob: Blob): string => {
    const url = URL.createObjectURL(blob);
    const cache = clipCacheRef.current;
    if (cache.has(digest)) {
      URL.revokeObjectURL(cache.get(digest)!);
      cache.delete(digest);
    }
    cache.set(digest, url);
    while (cache.size > MAX_CACHED_CLIPS) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      const oldestUrl = cache.get(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
      cache.delete(oldestKey);
    }
    return url;
  }, []);

  const requestListen = useCallback(async (target: SpeechTarget, chosenProvider?: ReadAloudProvider) => {
    // Reading mode's article is only ever read by the Mac's own voice, which never sends its words anywhere.
    if (target.kind === 'page') {
      startSystemSpeech(target);
      return;
    }
    const currentSettings = settingsRef.current;
    const provider: ReadAloudProvider = chosenProvider ?? currentSettings?.provider ?? 'system';
    if (provider === 'system') {
      startSystemSpeech(target);
      return;
    }
    if (!currentSettings?.providers.includes(provider)) {
      const name = provider === 'openai' ? 'OpenAI' : 'ElevenLabs';
      if (!chosenProvider && systemAvailable) {
        announce(`No ${name} API key is saved; using free system voice.`);
        startSystemSpeech(target);
        return;
      }
      fail(new Error(`Add your ${name} API key in Settings → API Providers to use ${name} read-aloud, or switch to the free System voice.`));
      return;
    }
    const reqId = ++previewReqRef.current;
    const playbackGen = generationRef.current;
    setPreviewingTargetId(target.id);
    try {
      const voice = provider === 'openai' ? currentSettings.openaiVoice : currentSettings.elevenlabsVoice;
      const preview = await agentApi<SpeechPreview>('/speech/preview', {
        method: 'POST',
        body: {
          provider,
          ...(target.kind === 'article' ? { title: target.title } : {}),
          text: trimSpeechInput(target.text),
          voice,
          ...(provider === 'elevenlabs' ? { model: currentSettings.elevenlabsModel } : {}),
        },
      });
      if (reqId !== previewReqRef.current || playbackGen !== generationRef.current) return;
      const cachedUrl = clipCacheRef.current.get(preview.digest);
      if (cachedUrl) {
        playCloudAudio(target, preview, cachedUrl);
        return;
      }
      if (currentSettings.skipConfirmation) {
        setPendingConfirm(null);
        const blob = await agentAudioBlob('/speech/synthesize', {
          body: {
            provider: preview.provider,
            ...(target.kind === 'article' ? { title: target.title } : {}),
            text: trimSpeechInput(target.text),
            voice: preview.voice,
            ...(preview.model ? { model: preview.model } : {}),
            digest: preview.digest,
          },
        });
        const url = cacheClipUrl(preview.digest, blob);
        // If the user started something else or stopped playback while synthesis ran, cache the paid clip without hijacking playback.
        if (playbackGen !== generationRef.current) return;
        playCloudAudio(target, preview, url);
        return;
      }
      setPendingConfirm({
        target,
        preview,
        voiceLabel: voiceLabelFor(currentSettings, elevenVoicesRef.current, preview.provider, preview.voice),
        loading: false,
        error: null,
      });
    } catch (error) {
      if (reqId === previewReqRef.current) fail(error);
    } finally {
      if (reqId === previewReqRef.current) setPreviewingTargetId(null);
    }
  }, [announce, cacheClipUrl, fail, playCloudAudio, startSystemSpeech, systemAvailable]);

  const confirmCloudListen = useCallback(async () => {
    const current = pendingConfirm;
    if (!current || current.loading) return;
    const playbackGen = generationRef.current;
    const confirmDigest = current.preview.digest;
    setPendingConfirm({ ...current, loading: true, error: null });
    try {
      const blob = await agentAudioBlob('/speech/synthesize', {
        body: {
          provider: current.preview.provider,
          ...(current.target.kind === 'article' ? { title: current.target.title } : {}),
          text: trimSpeechInput(current.target.text),
          voice: current.preview.voice,
          ...(current.preview.model ? { model: current.preview.model } : {}),
          digest: confirmDigest,
        },
      });
      const url = cacheClipUrl(confirmDigest, blob);
      // If the user started something else or stopped playback while synthesis ran, cache the paid clip without hijacking playback.
      if (playbackGen !== generationRef.current) {
        setPendingConfirm(prev => prev && prev.preview.digest === confirmDigest ? null : prev);
        return;
      }
      playCloudAudio(current.target, current.preview, url);
    } catch (error) {
      setPendingConfirm(prev => (
        prev && prev.preview.digest === confirmDigest
          ? { ...prev, loading: false, error: error instanceof Error ? error.message : 'Speech synthesis failed.' }
          : prev
      ));
    }
  }, [cacheClipUrl, pendingConfirm, playCloudAudio]);

  const cancelConfirm = useCallback(() => {
    setPendingConfirm(null);
  }, []);

  const togglePlayPause = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return;
    if (current.mode === 'system') {
      if (!systemAvailable) return;
      if (current.playing) {
        generationRef.current += 1;
        stopEngines();
        setSession(prev => prev ? { ...prev, playing: false } : null);
      } else {
        podcast.pause();
        const gen = ++generationRef.current;
        speakChunk(chunkIndexRef.current, gen);
      }
      return;
    }
    const player = audioRef.current;
    if (!player) return;
    if (player.paused) {
      podcast.pause();
      void player.play().catch(fail);
    } else {
      player.pause();
    }
  }, [fail, podcast, speakChunk, stopEngines, systemAvailable]);

  const stepChunk = useCallback((delta: -1 | 1) => {
    const current = sessionRef.current;
    if (!current || current.mode !== 'system') return;
    const nextIndex = Math.max(0, Math.min(partCount() - 1, chunkIndexRef.current + delta));
    chunkIndexRef.current = nextIndex;
    if (current.playing) {
      const gen = ++generationRef.current;
      speakChunk(nextIndex, gen);
    } else {
      setSession(prev => prev ? { ...prev, chunkIndex: nextIndex } : null);
    }
  }, [partCount, speakChunk]);

  const seek = useCallback((seconds: number) => {
    const player = audioRef.current;
    if (!player || !Number.isFinite(player.duration)) return;
    const clamped = Math.max(0, Math.min(seconds, player.duration));
    player.currentTime = clamped;
    setSession(prev => prev ? { ...prev, time: clamped } : null);
  }, []);

  const setSpeed = useCallback((nextSpeed: number) => {
    setSpeedState(nextSpeed);
    speedRef.current = nextSpeed;
    const current = sessionRef.current;
    if (current?.mode === 'system' && current.playing) {
      const gen = ++generationRef.current;
      speakChunk(chunkIndexRef.current, gen, nextSpeed);
    } else if (audioRef.current) {
      audioRef.current.playbackRate = nextSpeed;
    }
    void updateSettings({ speed: nextSpeed }).catch(fail);
  }, [fail, speakChunk, updateSettings]);

  const setVolume = useCallback((nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, nextVolume));
    setVolumeState(clamped);
    volumeRef.current = clamped;
    if (audioRef.current) audioRef.current.volume = clamped;
    const current = sessionRef.current;
    if (current?.mode === 'system' && current.playing) {
      const gen = ++generationRef.current;
      speakChunk(chunkIndexRef.current, gen, undefined, clamped);
    }
  }, [speakChunk]);

  const previewSystemVoice = useCallback((uri?: string) => {
    if (!systemAvailable) {
      fail(new Error('System speech voices are not available in this window.'));
      return;
    }
    stop();
    podcast.pause();
    const locale = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
    const voice = chooseBestSystemVoice(systemVoicesRef.current, uri ?? systemVoiceUriRef.current, locale);
    const sample = 'This is how fn internet will read articles and answers aloud.';
    if (nativeSpeechRef.current) {
      const gen = ++generationRef.current;
      void native.speechSpeak({
        id: gen,
        text: sample,
        voiceUri: voice?.voiceURI ?? null,
        rate: speedRef.current,
        volume: volumeRef.current,
      }).catch(fail);
      announce(`Previewing ${voice?.name ?? 'system voice'}.`);
      return;
    }
    const synth = window.speechSynthesis;
    try { synth.cancel(); } catch { /* Ignore. */ }
    const utterance = new SpeechSynthesisUtterance(sample);
    const webVoice = voice ? webVoicesRef.current.find(candidate => candidate.voiceURI === voice.voiceURI) ?? null : null;
    if (webVoice) {
      utterance.voice = webVoice;
      utterance.lang = webVoice.lang;
    }
    utterance.rate = speedRef.current;
    utterance.volume = volumeRef.current;
    synth.speak(utterance);
    announce(`Previewing ${voice?.name ?? 'system voice'}.`);
  }, [announce, fail, podcast, stop, systemAvailable]);

  const audioEvents = {
    onLoadedMetadata: () => {
      const player = audioRef.current;
      if (!player) return;
      player.playbackRate = speedRef.current;
      player.volume = volumeRef.current;
      setSession(prev => prev ? { ...prev, duration: Number.isFinite(player.duration) ? player.duration : 0 } : null);
    },
    onPlay: () => {
      setSession(prev => prev ? { ...prev, playing: true } : null);
    },
    onPause: () => {
      setSession(prev => prev ? { ...prev, playing: false } : null);
    },
    onTimeUpdate: () => {
      const player = audioRef.current;
      if (!player) return;
      setSession(prev => prev ? { ...prev, time: player.currentTime, duration: Number.isFinite(player.duration) ? player.duration : prev.duration } : null);
    },
    onEnded: () => {
      resetAudio();
      setSession(null);
    },
    onError: () => {
      if (sessionRef.current && sessionRef.current.mode !== 'system') {
        resetAudio();
        setSession(null);
        fail(new Error('The read-aloud audio could not be played.'));
      }
    },
  };

  const locale = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
  const automaticSystemVoice = useMemo(
    () => chooseBestSystemVoice(systemVoices, '', locale),
    [systemVoices, locale],
  );
  const resolvedSystemVoice = useMemo(
    () => chooseBestSystemVoice(systemVoices, systemVoiceUri, locale),
    [systemVoices, systemVoiceUri, locale],
  );

  return {
    audioRef,
    audioEvents,
    systemAvailable,
    nativeSpeechAvailable,
    settings,
    updateSettings,
    systemVoices,
    refreshSystemVoices,
    systemVoiceUri,
    setSystemVoiceUri,
    automaticSystemVoice,
    resolvedSystemVoice,
    elevenlabsVoices,
    elevenlabsLoadedFromAccount,
    loadingElevenLabsVoices,
    loadElevenLabsVoices,
    elevenlabsModels,
    elevenlabsModelsLoadedFromAccount,
    loadingElevenLabsModels,
    loadElevenLabsModels,
    session,
    pendingConfirm,
    previewingTargetId,
    speed,
    setSpeed,
    volume,
    setVolume,
    requestListen,
    startSystemSpeech,
    confirmCloudListen,
    cancelConfirm,
    togglePlayPause,
    stepChunk,
    seek,
    stop,
    previewSystemVoice,
  };
}

const SpeechContext = createContext<ReturnType<typeof useSpeechController> | null>(null);

export function SpeechProvider({ children }: { children: ReactNode }) {
  const value = useSpeechController();
  return (
    <SpeechContext.Provider value={value}>
      <audio ref={value.audioRef} preload="metadata" {...value.audioEvents} />
      {children}
    </SpeechContext.Provider>
  );
}

export function useSpeech() {
  const ctx = useContext(SpeechContext);
  if (!ctx) throw new Error('useSpeech must be used inside SpeechProvider.');
  return ctx;
}
