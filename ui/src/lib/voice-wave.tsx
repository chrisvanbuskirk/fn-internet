/**
 * The line of bars in the message box while voice input listens: one bar for each level the shell sends, twenty a
 * second, newest on the right, moving left as the voice goes on. Drawn on a canvas in its own animation frames, so the
 * box around it doesn't render again for each level. While Whisper works, the bars stay and a light passes along them.
 */
import { useEffect, useRef } from 'react';
import { HEARD } from './voice-text.ts';

/** The levels so far, 0 to 1, and when the last one came. Filled by the hook, read here each frame. */
export interface Wave { levels: number[]; at: number }

/** How many levels are kept: more than the widest box shows. */
export const WAVE_KEEP = 400;
/** The shell sends a level this often. */
const EVERY_MS = 50;
const BAR = 3;
const STEP = 5;

export function VoiceWave({ wave, phase }: { wave: { current: Wave }; phase: 'starting' | 'listening' | 'working' }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const began = performance.now();
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const scale = window.devicePixelRatio || 1;
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
      if (element.width !== Math.round(width * scale) || element.height !== Math.round(height * scale)) {
        element.width = Math.round(width * scale);
        element.height = Math.round(height * scale);
      }
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      context.strokeStyle = getComputedStyle(element).color;
      context.lineWidth = BAR;
      context.lineCap = 'round';
      const now = performance.now();
      const current = phaseRef.current;
      const { levels, at } = wave.current;
      // Between levels the bars slide by part of a step, so they move smoothly rather than in jumps.
      const slide = current === 'listening' && !still && at ? Math.min(1, Math.max(0, (Date.now() - at) / EVERY_MS)) : 0;
      const middle = height / 2;
      const tallest = height - BAR - 1;
      const slots = Math.ceil(width / STEP) + 2;
      // While Whisper works, a light passes along the bars, left to right, every 1.4 seconds.
      const sweep = current === 'working' && !still ? (((now - began) % 1400) / 1400) * (width + 120) - 60 : null;
      for (let slot = 0; slot < slots; slot++) {
        const x = width - BAR / 2 - 1 - (slot + slide) * STEP;
        if (x < -BAR) break;
        const level = levels[levels.length - 1 - slot];
        const has = level !== undefined;
        // At least a dot, since a line of no length isn't drawn everywhere, even with round ends.
        const tall = Math.max(1, has ? level * tallest : 0);
        let alpha = !has || current === 'starting' ? 0.3 : level >= HEARD ? 1 : 0.45;
        if (current === 'working') alpha = sweep === null ? 0.4 : 0.3 + 0.6 * Math.exp(-(((x - sweep) / 46) ** 2));
        context.globalAlpha = alpha;
        context.beginPath();
        context.moveTo(x, middle - tall / 2);
        context.lineTo(x, middle + tall / 2);
        context.stroke();
      }
      context.globalAlpha = 1;
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [wave]);

  return <canvas ref={canvas} className="voice-wave" aria-hidden="true" />;
}
