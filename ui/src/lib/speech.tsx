import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, apiAudioBlob } from './api.ts';
import { useApp } from './context.ts';
import { native } from './native.ts';
import { usePodcastPlayback } from './podcast-playback.tsx';
import { chooseBestSystemVoice, chunksForArticle, chunksForChat, sortSystemVoices, type SystemVoiceCandidate } from './speech-text.ts';
import type { CloudSpeechProvider, ReadAloudProvider, SpeechPreview, SpeechSettingsView, SpeechVoiceOption, SpeechVoicesResult } from './types.ts';

const SYSTEM_VOICE_STORAGE_KEY = 'fn-speech-system-voice';
const MAX_CACHED_CLIPS = 6;
const SPEECH_SETTINGS_EVENT = 'fn:speech-settings-changed';

export function speechSettingsChanged(): void {
  window.dispatchEvent(new Event(SPEECH_SETTINGS_EVENT));
}

export interface SpeechTarget {
  /** Stable identifier for the article or chat message being read aloud. */
  id: string;
  kind: 'article' | 'chat';
  title: string;
  subtitle: string;
  text: string;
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
  /** Elapsed time & duration in seconds for cloud MP3 playback mode. */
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

  const [session, setSession] = useState<SpeechSession | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<SpeechPendingConfirm | null>(null);
  const [previewingTargetId, setPreviewingTargetId] = useState<string | null>(null);
  const [speed, setSpeedState] = useState(1);
  const [volume, setVolumeState] = useState(1);

  const audioRef = useRef<HTMLAudioElement>(null);
  const chunksRef = useRef<string[]>([]);
  const chunkIndexRef = useRef(0);
  const generationRef = useRef(0);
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

  // Bounded session cache of generated cloud MP3 clips by SHA-256 digest so replaying costs $0.
  const clipCacheRef = useRef<Map<string, string>>(new Map());

  const loadSettings = useCallback(async () => {
    if (server.state !== 'running') return;
    try {
      const next = await api<SpeechSettingsView>('/speech/settings');
      setSettings(next);
      setSpeedState(next.speed);
      setElevenlabsVoices(current => (current.length > 0 ? current : next.elevenlabsPresets));
    } catch { /* Non-fatal if server is restarting. */ }
  }, [server.state]);

  useEffect(() => {
    void loadSettings();
    const onChanged = () => void loadSettings();
    window.addEventListener(SPEECH_SETTINGS_EVENT, onChanged);
    return () => window.removeEventListener(SPEECH_SETTINGS_EVENT, onChanged);
  }, [epoch, loadSettings]);

  const refreshSystemVoices = useCallback(async () => {
    const locale = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
    try {
      const nativeResult = await native.speechVoices();
      if (nativeResult.available) {
        nativeSpeechRef.current = true;
        setNativeSpeechAvailable(true);
        setSystemVoices(sortSystemVoices(nativeResult.voices, locale));
        return;
      }
    } catch { /* Fall back to Web Speech API outside macOS shell. */ }
    if (!webSpeechAvailable) return;
    const loaded = window.speechSynthesis.getVoices();
    if (loaded.length > 0) {
      webVoicesRef.current = loaded;
      setSystemVoices(sortSystemVoices(loaded, locale));
    }
  }, [webSpeechAvailable]);

  // Load installed OS voices (preferring native macOS AVFoundation so downloaded Premium/Enhanced voices appear).
  useEffect(() => {
    void refreshSystemVoices();
    const onFocus = () => void refreshSystemVoices();
    window.addEventListener('focus', onFocus);
    let timer: number | undefined;
    let onVoicesChanged: (() => void) | undefined;
    if (webSpeechAvailable) {
      const synth = window.speechSynthesis;
      onVoicesChanged = () => {
        if (nativeSpeechRef.current) return;
        const loaded = synth.getVoices();
        if (loaded.length > 0) {
          webVoicesRef.current = loaded;
          setSystemVoices(sortSystemVoices(loaded, navigator.language || 'en-US'));
        }
      };
      synth.addEventListener?.('voiceschanged', onVoicesChanged);
      timer = window.setTimeout(onVoicesChanged, 250);
    }
    return () => {
      window.removeEventListener('focus', onFocus);
      if (timer !== undefined) window.clearTimeout(timer);
      if (onVoicesChanged && webSpeechAvailable) {
        window.speechSynthesis.removeEventListener?.('voiceschanged', onVoicesChanged);
      }
    };
  }, [refreshSystemVoices, webSpeechAvailable]);

  const stop = useCallback(() => {
    generationRef.current += 1;
    if (nativeSpeechRef.current) {
      void native.speechStop().catch(() => {});
    } else if (webSpeechAvailable) {
      try { window.speechSynthesis.cancel(); } catch { /* Ignore engine error. */ }
    }
    const player = audioRef.current;
    if (player) {
      player.pause();
      player.removeAttribute('src');
      player.load();
    }
    chunksRef.current = [];
    chunkIndexRef.current = 0;
    setSession(null);
  }, [webSpeechAvailable]);

  // Stop read-aloud if the user starts a podcast episode.
  useEffect(() => {
    const onPodcastStarted = () => {
      if (sessionRef.current) stop();
    };
    window.addEventListener('fn:podcast-started', onPodcastStarted);
    return () => window.removeEventListener('fn:podcast-started', onPodcastStarted);
  }, [stop]);

  // Revoke any in-memory MP3 blob URLs and stop speech on unmount.
  useEffect(() => () => {
    generationRef.current += 1;
    if (nativeSpeechRef.current) {
      void native.speechStop().catch(() => {});
    } else if (webSpeechAvailable) {
      try { window.speechSynthesis.cancel(); } catch { /* Ignore. */ }
    }
    for (const url of clipCacheRef.current.values()) URL.revokeObjectURL(url);
    clipCacheRef.current.clear();
  }, [webSpeechAvailable]);

  const updateSettings = useCallback(async (patch: {
    provider?: ReadAloudProvider;
    openaiVoice?: string;
    elevenlabsVoice?: string;
    elevenlabsVoiceName?: string | null;
    speed?: number;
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

  const setSystemVoiceUri = useCallback((uri: string) => {
    setSystemVoiceUriState(uri);
    writeStoredSystemVoice(uri);
  }, []);

  const loadElevenLabsVoices = useCallback(async (): Promise<SpeechVoiceOption[]> => {
    setLoadingElevenLabsVoices(true);
    try {
      const result = await api<SpeechVoicesResult>('/speech/voices', { method: 'POST', body: { provider: 'elevenlabs' } });
      setElevenlabsVoices(result.voices);
      setElevenlabsLoadedFromAccount(result.fetchedFromAccount);
      return result.voices;
    } finally {
      setLoadingElevenLabsVoices(false);
    }
  }, []);

  const speakChunk = useCallback((index: number, gen: number, overrideRate?: number) => {
    if ((!nativeSpeechRef.current && !webSpeechAvailable) || gen !== generationRef.current) return;
    const chunks = chunksRef.current;
    if (index < 0 || index >= chunks.length) {
      setSession(null);
      return;
    }
    chunkIndexRef.current = index;
    setSession(prev => prev ? { ...prev, playing: true, chunkIndex: index } : null);
    const locale = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';
    const voice = chooseBestSystemVoice(systemVoicesRef.current, systemVoiceUriRef.current, locale);
    const rate = overrideRate ?? speedRef.current;
    const volume = volumeRef.current;

    if (nativeSpeechRef.current) {
      void native.speechSpeak({
        id: gen,
        text: chunks[index]!,
        voiceUri: voice?.voiceURI ?? null,
        rate,
        volume,
      }).catch(() => {
        if (gen !== generationRef.current) return;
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
    utterance.volume = volume;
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
  }, [fail, webSpeechAvailable]);

  // Advance native macOS speech chunks when AVSpeechSynthesizer reports completion.
  useEffect(() => native.onNativeSpeechEvent(event => {
    if (event.id !== generationRef.current) return;
    if (event.kind === 'end') {
      const current = sessionRef.current;
      if (!current || current.mode !== 'system' || !current.playing) return;
      const nextIndex = chunkIndexRef.current + 1;
      if (nextIndex < chunksRef.current.length) {
        const nextGen = ++generationRef.current;
        speakChunk(nextIndex, nextGen);
      } else {
        setSession(null);
      }
    } else if (event.kind === 'error') {
      setSession(prev => prev ? { ...prev, playing: false } : null);
      fail(new Error('Your system speech voice stopped unexpectedly.'));
    }
  }), [fail, speakChunk]);

  const startSystemSpeech = useCallback((target: SpeechTarget) => {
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
      if ((error as Error).name !== 'AbortError') fail(error);
    });
  }, [fail, podcast, stop]);

  const requestListen = useCallback(async (target: SpeechTarget, chosenProvider?: ReadAloudProvider) => {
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
    setPreviewingTargetId(target.id);
    try {
      const voice = provider === 'openai' ? currentSettings.openaiVoice : currentSettings.elevenlabsVoice;
      const preview = await api<SpeechPreview>('/speech/preview', {
        method: 'POST',
        body: {
          provider,
          ...(target.kind === 'article' ? { title: target.title } : {}),
          text: target.text,
          voice,
        },
      });
      const cachedUrl = clipCacheRef.current.get(preview.digest);
      if (cachedUrl) {
        playCloudAudio(target, preview, cachedUrl);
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
      fail(error);
    } finally {
      setPreviewingTargetId(null);
    }
  }, [fail, playCloudAudio, startSystemSpeech]);

  const confirmCloudListen = useCallback(async () => {
    const current = pendingConfirm;
    if (!current || current.loading) return;
    setPendingConfirm({ ...current, loading: true, error: null });
    try {
      const blob = await apiAudioBlob('/speech/synthesize', {
        body: {
          provider: current.preview.provider,
          ...(current.target.kind === 'article' ? { title: current.target.title } : {}),
          text: current.target.text,
          voice: current.preview.voice,
          digest: current.preview.digest,
        },
      });
      const url = URL.createObjectURL(blob);
      const cache = clipCacheRef.current;
      if (cache.has(current.preview.digest)) {
        URL.revokeObjectURL(cache.get(current.preview.digest)!);
        cache.delete(current.preview.digest);
      }
      cache.set(current.preview.digest, url);
      while (cache.size > MAX_CACHED_CLIPS) {
        const oldestKey = cache.keys().next().value;
        if (!oldestKey) break;
        const oldestUrl = cache.get(oldestKey);
        if (oldestUrl) URL.revokeObjectURL(oldestUrl);
        cache.delete(oldestKey);
      }
      playCloudAudio(current.target, current.preview, url);
    } catch (error) {
      setPendingConfirm(prev => prev ? { ...prev, loading: false, error: error instanceof Error ? error.message : 'Speech synthesis failed.' } : null);
    }
  }, [pendingConfirm, playCloudAudio]);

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
        if (nativeSpeechRef.current) {
          void native.speechStop().catch(() => {});
        } else if (webSpeechAvailable) {
          try { window.speechSynthesis.cancel(); } catch { /* Ignore. */ }
        }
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
  }, [fail, podcast, speakChunk, systemAvailable]);

  const stepChunk = useCallback((delta: -1 | 1) => {
    const current = sessionRef.current;
    if (!current || current.mode !== 'system') return;
    const nextIndex = Math.max(0, Math.min(chunksRef.current.length - 1, chunkIndexRef.current + delta));
    chunkIndexRef.current = nextIndex;
    if (current.playing) {
      const gen = ++generationRef.current;
      speakChunk(nextIndex, gen);
    } else {
      setSession(prev => prev ? { ...prev, chunkIndex: nextIndex } : null);
    }
  }, [speakChunk]);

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
    void updateSettings({ speed: nextSpeed }).catch(() => {});
  }, [speakChunk, updateSettings]);

  const setVolume = useCallback((nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, nextVolume));
    setVolumeState(clamped);
    volumeRef.current = clamped;
    if (audioRef.current) audioRef.current.volume = clamped;
  }, []);

  const previewSystemVoice = useCallback((uri?: string) => {
    if (!systemAvailable) {
      fail(new Error('System speech voices are not available in this window.'));
      return;
    }
    stop();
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
  }, [announce, fail, stop, systemAvailable]);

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
      setSession(prev => prev ? { ...prev, playing: false, time: prev.duration } : null);
    },
    onError: () => {
      if (sessionRef.current && sessionRef.current.mode !== 'system') {
        setSession(prev => prev ? { ...prev, playing: false } : null);
        fail(new Error('The read-aloud audio could not be played.'));
      }
    },
  };

  const resolvedSystemVoice = useMemo(
    () => chooseBestSystemVoice(systemVoices, systemVoiceUri, typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US'),
    [systemVoices, systemVoiceUri],
  );

  return {
    audioRef,
    audioEvents,
    systemAvailable,
    settings,
    loadSettings,
    updateSettings,
    systemVoices,
    refreshSystemVoices,
    systemVoiceUri,
    setSystemVoiceUri,
    resolvedSystemVoice,
    elevenlabsVoices,
    elevenlabsLoadedFromAccount,
    loadingElevenLabsVoices,
    loadElevenLabsVoices,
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
