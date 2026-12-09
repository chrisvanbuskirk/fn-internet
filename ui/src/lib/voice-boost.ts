/** One media source per audio element. With boost off, audio uses the original level and bypasses the compressor. */
export class VoiceBoost {
  private context: AudioContext | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private gain: GainNode | null = null;
  private enabled = false;
  private revision = 0;

  async apply(audio: HTMLAudioElement, enabled: boolean) {
    const revision = ++this.revision;
    if (!enabled && !this.source) return;
    const context = this.context ??= new AudioContext();
    if (context.state !== 'running' && context.state !== 'closed') await context.resume();
    if (revision !== this.revision || context.state !== 'running') return;
    if (!this.source) {
      const gain = context.createGain(), compressor = context.createDynamicsCompressor();
      gain.gain.value = 2;
      compressor.threshold.value = -18; compressor.ratio.value = 4; compressor.knee.value = 12;
      compressor.attack.value = 0.005; compressor.release.value = 0.2;
      gain.connect(compressor).connect(context.destination);
      this.gain = gain;
      this.source = context.createMediaElementSource(audio);
      this.source.connect(context.destination);
    }
    if (enabled !== this.enabled) {
      this.source.disconnect();
      this.source.connect(enabled ? this.gain! : context.destination);
      this.enabled = enabled;
    }
  }

  close() {
    ++this.revision;
    this.source?.disconnect();
    if (this.context) void this.context.close().catch(() => {});
    this.context = null;
    this.source = null;
    this.gain = null;
    this.enabled = false;
  }
}
