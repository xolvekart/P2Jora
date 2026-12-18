// Real QR generation, server-side (frontend stays tiny — no QR code ships
// to the browser, the UI just shows an <img>).
// Encoder: qrcode-generator by Kazuhiko Arase, MIT license, vendored in
// qr-lib.cjs (license header kept in that file). No other dependencies.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const qrcode = require('./qr-lib.cjs');
qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];

// Returns an SVG string for `text`. Picks the smallest QR version that fits
// at error-correction level M.
export function qrSvg(text, { size = 264, margin = 16 } = {}) {
  let qr = null;
  for (let type = 1; type <= 20; type++) {
    try {
      const candidate = qrcode(type, 'M');
      candidate.addData(text, 'Byte');
      candidate.make();
      qr = candidate;
      break;
    } catch { /* too small for this text, try next version */ }
  }
  if (!qr) throw new Error('text too long for QR');
  const count = qr.getModuleCount();
  const cell = (size - margin * 2) / count;
  let path = '';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        const x = (margin + c * cell).toFixed(2);
        const y = (margin + r * cell).toFixed(2);
        path += `M${x} ${y}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" ` +
    `viewBox="0 0 ${size} ${size}" role="img" aria-label="Room QR code">` +
    `<rect width="${size}" height="${size}" fill="#ffffff"/>` +
    `<path d="${path}" fill="#0b2238"/></svg>`;
}
