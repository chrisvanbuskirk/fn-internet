/**
 * Pure lightbox gallery helpers for desktop image inspection and contextual agent prompts.
 * Kept free of DOM and `api.ts` imports so unit tests can exercise it directly under Node.
 */

import type { AgentImageSlot } from '../../../src/core/types.ts';

export interface LightboxImage {
  src: string;
  alt?: string | undefined;
  kind?: 'image' | 'video' | 'gif' | 'audio' | undefined;
  width?: number | undefined;
  height?: number | undefined;
  context?: string | undefined;
  /** Stored library item slot that can be attached inline to an explicit agent question. */
  slot?: AgentImageSlot | undefined;
}

export interface ImageAskAttachment {
  slot: AgentImageSlot;
  src: string;
  label: string;
  alt?: string | undefined;
}

export interface ImageAskRequest {
  prompt: string;
  attachment?: ImageAskAttachment | undefined;
}

export const LIGHTBOX_ZOOM_STEPS = [1, 1.5, 2, 3, 4] as const;

export function clampLightboxZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(4, Math.max(1, Math.round(scale * 100) / 100));
}

export function stepLightboxZoom(current: number, direction: -1 | 1): number {
  const clamped = clampLightboxZoom(current);
  if (direction > 0) {
    return LIGHTBOX_ZOOM_STEPS.find(step => step > clamped + 0.01) ?? LIGHTBOX_ZOOM_STEPS[LIGHTBOX_ZOOM_STEPS.length - 1]!;
  }
  for (let i = LIGHTBOX_ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (LIGHTBOX_ZOOM_STEPS[i]! < clamped - 0.01) return LIGHTBOX_ZOOM_STEPS[i]!;
  }
  return LIGHTBOX_ZOOM_STEPS[0]!;
}

export function stepLightboxIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(total - 1, Math.max(0, current + delta));
}

/**
 * Builds a clean, plain-text prompt prefill for AskField referencing the inspected image and any alt text.
 */
export function imageAskPrompt(image: LightboxImage, index: number, total: number, itemTitle?: string): string {
  const cleanAlt = image.alt?.replace(/\s+/g, ' ').trim();
  const clippedAlt = cleanAlt && cleanAlt.length > 240 ? `${cleanAlt.slice(0, 237).trimEnd()}…` : cleanAlt;
  const label = total > 1 ? `image ${index + 1} of ${total}` : 'this image';
  const context = image.context?.replace(/\s+/g, ' ').trim();
  if (clippedAlt) {
    return `About ${label} (“${clippedAlt}”): `;
  }
  if (context) {
    return `About ${label} (${context}): `;
  }
  const cleanTitle = itemTitle?.replace(/\s+/g, ' ').trim();
  if (cleanTitle && total === 1) {
    return `About the image in “${cleanTitle}”: `;
  }
  return `About ${label}: `;
}

/**
 * Builds an explicit Ask handoff payload from the inspected lightbox image.
 * When the image maps to a stored slot on the open library item, attaches that slot directly so the
 * server can forward the proxied pixels inline; otherwise falls back to a text-only prompt prefill.
 */
export function imageAskRequest(image: LightboxImage, index: number, total: number, itemTitle?: string): ImageAskRequest {
  if (image.slot) {
    const label = total > 1 ? `Image ${index + 1} of ${total}` : 'Attached image';
    return {
      prompt: '',
      attachment: {
        slot: image.slot,
        src: image.src,
        label,
        ...(image.alt ? { alt: image.alt } : {}),
      },
    };
  }
  return { prompt: imageAskPrompt(image, index, total, itemTitle) };
}

export interface MediaLike {
  kind?: 'image' | 'video' | 'gif' | 'audio' | undefined;
  preview?: string | undefined;
  alt?: string | undefined;
  width?: number | undefined;
  height?: number | undefined;
}

/**
 * Collects previewable media entries from a post (or quoted post) into a lightbox gallery
 * and maps each original slot index to its index inside the gallery.
 */
export function collectPostLightboxImages(
  media: readonly MediaLike[],
  resolveSrc: (slot: string) => string,
  slotPrefix: 'media' | 'quote-media',
  brokenIndices: readonly number[] = [],
  context?: string,
  attachable = false,
): { items: LightboxImage[]; indexMap: Map<number, number> } {
  const broken = new Set(brokenIndices);
  const items: LightboxImage[] = [];
  const indexMap = new Map<number, number>();
  media.forEach((entry, index) => {
    if (!entry.preview || broken.has(index)) return;
    const slotName = `${slotPrefix}-${index}`;
    indexMap.set(index, items.length);
    items.push({
      src: resolveSrc(slotName),
      alt: entry.alt,
      kind: entry.kind,
      width: entry.width,
      height: entry.height,
      context,
      ...(attachable && index >= 0 && index < 20 ? { slot: slotName as AgentImageSlot } : {}),
    });
  });
  return { items, indexMap };
}
