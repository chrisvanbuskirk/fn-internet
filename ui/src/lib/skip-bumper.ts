/**
 * Soft, two-note Web Audio chime played when podcast playback skips a sponsor or ad break.
 * Synthesized locally with zero assets, scaled to player volume, silent when muted, and debounced.
 */
export class SkipBumper {
  private context: AudioContext | null = null;
  private lastPlayed = 0;

  play(volume: number) {
    if (!Number.isFinite(volume) || volume <= 0) return;
    const nowMs = Date.now();
    if (nowMs - this.lastPlayed < 600) return;
    this.lastPlayed = nowMs;
    try {
      const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.context ??= new AudioCtx();
      const ctx = this.context;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      const start = ctx.currentTime + 0.005;
      const peak = Math.min(1, Math.max(0, volume)) * 0.065;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1600, start);
      filter.connect(ctx.destination);

      const note = (freq: number, offset: number, length: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start + offset);
        gain.gain.setValueAtTime(0.0001, start + offset);
        gain.gain.exponentialRampToValueAtTime(peak, start + offset + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + length);
        osc.connect(gain);
        gain.connect(filter);
        osc.start(start + offset);
        osc.stop(start + offset + length + 0.01);
      };

      // Warm ascending fifth (D5 -> A5) — subtle cue that an ad break was skipped.
      note(587.33, 0, 0.1);
      note(880, 0.065, 0.145);
    } catch { /* Never interrupt audio playback over an optional cue. */ }
  }

  close() {
    const ctx = this.context;
    this.context = null;
    if (ctx) void ctx.close().catch(() => {});
  }
}
