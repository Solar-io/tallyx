/** The bundled QR reader (for browsers without BarcodeDetector) reads the codes the app draws. */
import { describe, it, expect } from 'vitest';
import { encode } from 'uqr';
import jsQR from '@/vendor/devsync/jsqr.js';
import { createPairingCode } from '@/lib/devsync/pairing';

describe('jsQR', () => {
  it('reads a pairing code drawn as the app draws it', async () => {
    const code = await createPairingCode(new Uint8Array(32).fill(7), 'https://relay.noet.online');
    const qr = encode(code, { ecc: 'M', border: 3 });
    const scale = 6;
    const side = qr.size * scale;
    const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        if (qr.data[Math.floor(y / scale)]![Math.floor(x / scale)]) pixels.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
      }
    }
    expect(jsQR(pixels, side, side)?.data).toBe(code);
  });
});
