'use client';

import { useMemo } from 'react';
import { encode } from 'uqr';

/**
 * A QR code drawn as one SVG path (uqr, pinned exactly; B2_DESIGN section 3). The code holds the
 * recovery code itself, never a URL. Always dark on white with a quiet zone, in either theme, so
 * any camera reads it.
 */
export function QrCode({ value, size = 168, label }: { value: string; size?: number; label: string }) {
  const { d, n } = useMemo(() => {
    const qr = encode(value, { ecc: 'M', border: 0 });
    let path = '';
    qr.data.forEach((row, y) => {
      let x = 0;
      while (x < row.length) {
        if (!row[x]) { x++; continue; }
        const start = x;
        while (x < row.length && row[x]) x++;
        path += `M${start} ${y}h${x - start}v1h-${x - start}z`;
      }
    });
    return { d: path, n: qr.size };
  }, [value]);

  const quiet = 3;
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`${-quiet} ${-quiet} ${n + quiet * 2} ${n + quiet * 2}`}
      shapeRendering="crispEdges"
      className="block rounded-md"
      style={{ background: '#ffffff' }}
    >
      <path d={d} fill="#111111" />
    </svg>
  );
}
