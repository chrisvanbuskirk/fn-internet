import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Copy, MessageSquare, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useApp } from '../lib/context.ts';
import { imageAskRequest, stepLightboxIndex, stepLightboxZoom, type ImageAskRequest, type LightboxImage } from '../lib/image-viewer.ts';

async function copyImageToClipboard(src: string): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Clipboard image copy is not available here.');
  }
  const response = await fetch(src, { credentials: 'omit' });
  if (!response.ok) throw new Error('Could not load the image.');
  const rawBlob = await response.blob();
  if (rawBlob.type === 'image/png') {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': rawBlob })]);
    return;
  }
  const bitmapUrl = URL.createObjectURL(rawBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode the image.'));
      el.src = bitmapUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not prepare the image.');
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not encode image.'))), 'image/png');
    });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

/**
 * Full-window image viewer lightbox for inspecting single or multi-image posts and article artwork.
 * Supports keyboard navigation, zoom & pan, selectable ALT text, image/alt copy, and Ask agent handoff.
 */
export function ImageViewer({
  images,
  initialIndex = 0,
  title,
  onClose,
  onAskImage,
  onOpenOriginal,
}: {
  images: readonly LightboxImage[];
  initialIndex?: number;
  title?: string | undefined;
  onClose(): void;
  onAskImage?: ((request: ImageAskRequest) => void) | undefined;
  onOpenOriginal?: (() => void) | undefined;
}) {
  const { announce, fail } = useApp();
  const [index, setIndex] = useState(() => stepLightboxIndex(initialIndex, 0, images.length));
  const [zoom, setZoom] = useState(1);
  const [copiedImage, setCopiedImage] = useState(false);
  const [copiedAlt, setCopiedAlt] = useState(false);
  const [dragging, setDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragOrigin = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number; moved: boolean } | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setIndex(stepLightboxIndex(initialIndex, 0, images.length));
    setZoom(1);
  }, [initialIndex, images]);

  useEffect(() => {
    setZoom(1);
    setCopiedImage(false);
    setCopiedAlt(false);
    if (stageRef.current) {
      stageRef.current.scrollLeft = 0;
      stageRef.current.scrollTop = 0;
    }
  }, [index]);

  // Focus goes back to the picture it was opened from, unless something else, such as the Ask field, has taken it.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    closeButtonRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus();
    };
  }, [opener]);

  const step = useCallback((delta: number) => {
    setIndex(current => stepLightboxIndex(current, delta, images.length));
  }, [images.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        step(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        step(1);
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        event.stopPropagation();
        setZoom(current => stepLightboxZoom(current, 1));
        return;
      }
      if (event.key === '-') {
        event.preventDefault();
        event.stopPropagation();
        setZoom(current => stepLightboxZoom(current, -1));
        return;
      }
      if (event.key === '0') {
        event.preventDefault();
        event.stopPropagation();
        setZoom(1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, step]);

  const current = images[index];
  if (!current) return null;

  const isMulti = images.length > 1;
  const isMediaPreview = current.kind === 'video' || current.kind === 'gif';
  const headingParts = [
    isMulti ? `${index + 1} of ${images.length}` : null,
    current.context || (!isMulti ? title : null),
  ].filter(Boolean);

  const handleCopyImage = () => {
    void copyImageToClipboard(current.src).then(() => {
      setCopiedImage(true);
      announce('Image copied.');
      window.setTimeout(() => setCopiedImage(false), 1800);
    }, error => fail(error));
  };

  const handleCopyAlt = () => {
    if (!current.alt) return;
    void navigator.clipboard?.writeText(current.alt).then(() => {
      setCopiedAlt(true);
      announce('Alt text copied.');
      window.setTimeout(() => setCopiedAlt(false), 1800);
    }, () => fail(new Error('Could not copy alt text.')));
  };

  const handleAsk = () => {
    if (!onAskImage) return;
    const request = imageAskRequest(current, index, images.length, title);
    onClose();
    onAskImage(request);
  };

  const toggleZoom = () => {
    setZoom(currentZoom => (currentZoom > 1.05 ? 1 : 2));
  };

  return createPortal(
    <div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={headingParts.join(' · ') || 'Image viewer'}
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="lightbox-bar">
        <div className="lightbox-title">
          {headingParts.length > 0 && <span>{headingParts.join(' · ')}</span>}
          {isMediaPreview && <span className="lightbox-pill">{current.kind === 'gif' ? 'GIF preview' : 'Video preview'}</span>}
        </div>
        <div className="lightbox-actions">
          <button
            type="button"
            className="lightbox-btn"
            disabled={zoom <= 1}
            title="Zoom out (-)"
            aria-label="Zoom out"
            onClick={() => setZoom(currentZoom => stepLightboxZoom(currentZoom, -1))}
          >
            <ZoomOut size={15} />
          </button>
          <button
            type="button"
            className="lightbox-btn lightbox-zoom-label"
            title={zoom > 1 ? 'Reset zoom (0)' : 'Zoom in (+)'}
            aria-label={`Zoom ${Math.round(zoom * 100)}%`}
            onClick={() => setZoom(currentZoom => (currentZoom > 1 ? 1 : 2))}
          >
            {zoom > 1 ? <RotateCcw size={12} /> : null}
            <span>{Math.round(zoom * 100)}%</span>
          </button>
          <button
            type="button"
            className="lightbox-btn"
            disabled={zoom >= 4}
            title="Zoom in (+)"
            aria-label="Zoom in"
            onClick={() => setZoom(currentZoom => stepLightboxZoom(currentZoom, 1))}
          >
            <ZoomIn size={15} />
          </button>
          <span className="lightbox-sep" aria-hidden="true" />
          <button
            type="button"
            className="lightbox-btn"
            title={copiedImage ? 'Image copied' : 'Copy image'}
            onClick={handleCopyImage}
          >
            {copiedImage ? <Check size={14} /> : <Copy size={14} />}
            <span>{copiedImage ? 'Copied' : 'Copy'}</span>
          </button>
          {current.alt && (
            <button
              type="button"
              className="lightbox-btn"
              title="Copy alt text"
              onClick={handleCopyAlt}
            >
              {copiedAlt ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedAlt ? 'Copied alt' : 'Copy alt'}</span>
            </button>
          )}
          {isMediaPreview && onOpenOriginal && (
            <button
              type="button"
              className="lightbox-btn"
              title="Open original post"
              onClick={() => { onClose(); onOpenOriginal(); }}
            >
              <ArrowUpRight size={14} />
              <span>Open post</span>
            </button>
          )}
          {onAskImage && (
            <button
              type="button"
              className="lightbox-btn lightbox-btn-primary"
              title={current.slot ? 'Attach this image and ask the agent' : 'Ask the agent about this image'}
              onClick={handleAsk}
            >
              <MessageSquare size={14} />
              <span>Ask agent</span>
            </button>
          )}
          <button
            ref={closeButtonRef}
            type="button"
            className="lightbox-btn lightbox-close"
            title="Close (Esc)"
            aria-label="Close image viewer"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className={`lightbox-stage${zoom > 1 ? ' is-zoomed' : ''}${dragging ? ' is-dragging' : ''}`}
        onClick={event => {
          if (event.target === event.currentTarget) onClose();
        }}
        onMouseDown={event => {
          if (zoom <= 1 || !stageRef.current || event.button !== 0) return;
          dragOrigin.current = {
            x: event.clientX,
            y: event.clientY,
            scrollLeft: stageRef.current.scrollLeft,
            scrollTop: stageRef.current.scrollTop,
            moved: false,
          };
          setDragging(true);
        }}
        onMouseMove={event => {
          const origin = dragOrigin.current;
          if (!origin || !stageRef.current) return;
          const dx = event.clientX - origin.x;
          const dy = event.clientY - origin.y;
          if (Math.abs(dx) > 4 || Math.abs(dy) > 4) origin.moved = true;
          stageRef.current.scrollLeft = origin.scrollLeft - dx;
          stageRef.current.scrollTop = origin.scrollTop - dy;
        }}
        onMouseUp={() => { setDragging(false); }}
        onMouseLeave={() => { setDragging(false); dragOrigin.current = null; }}
      >
        {isMulti && (
          <button
            type="button"
            className="lightbox-nav lightbox-prev"
            disabled={index <= 0}
            aria-label="Previous image"
            title="Previous image (←)"
            onClick={event => { event.stopPropagation(); step(-1); }}
          >
            <ChevronLeft size={22} />
          </button>
        )}

        <img
          src={current.src}
          alt={current.alt ?? ''}
          crossOrigin="anonymous"
          referrerPolicy="no-referrer"
          draggable={false}
          className="lightbox-img"
          style={zoom > 1 ? { width: `${Math.round(zoom * 100)}%`, maxWidth: 'none', maxHeight: 'none' } : undefined}
          onClick={event => {
            event.stopPropagation();
            if (dragOrigin.current?.moved) {
              dragOrigin.current = null;
              return;
            }
            dragOrigin.current = null;
            toggleZoom();
          }}
        />

        {isMulti && (
          <button
            type="button"
            className="lightbox-nav lightbox-next"
            disabled={index >= images.length - 1}
            aria-label="Next image"
            title="Next image (→)"
            onClick={event => { event.stopPropagation(); step(1); }}
          >
            <ChevronRight size={22} />
          </button>
        )}
      </div>

      {(current.alt || isMulti) && (
        <div className="lightbox-footer">
          {current.alt && (
            <p className="lightbox-alt">
              <span className="lightbox-alt-badge">ALT</span>
              <span>{current.alt}</span>
            </p>
          )}
          {isMulti && (
            <div className="lightbox-thumbs" role="tablist" aria-label="Post images">
              {images.map((entry, idx) => (
                <button
                  key={`${entry.src}-${idx}`}
                  type="button"
                  role="tab"
                  aria-selected={idx === index}
                  aria-label={`Image ${idx + 1} of ${images.length}`}
                  className={`lightbox-thumb${idx === index ? ' is-current' : ''}`}
                  onClick={() => setIndex(idx)}
                >
                  <img src={entry.src} alt="" crossOrigin="anonymous" referrerPolicy="no-referrer" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
