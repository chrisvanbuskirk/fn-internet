import { useMemo } from 'react';
import { encodeQr } from '../lib/qr.ts';

/** Crisp SVG QR code on a high-contrast white quiet zone so phone cameras scan reliably in light or dark mode. */
export function QrCode({ value, label = 'QR code', size = 200 }: { value: string; label?: string; size?: number }) {
  const path = useMemo(() => {
    const qr = encodeQr(value);
    const parts: string[] = [];
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r]![c]) parts.push(`M${c + 4},${r + 4}h1v1h-1z`);
      }
    }
    return { d: parts.join(''), total: qr.size + 8 };
  }, [value]);

  return (
    <div className="qr-frame" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${path.total} ${path.total}`} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges">
        <rect width={path.total} height={path.total} fill="#ffffff" />
        <path d={path.d} fill="#000000" />
      </svg>
    </div>
  );
}
