// Generates extension/icons/{16,32,48,128}.png — a flat rounded square with an
// "IQ" glyph — in pure Node: no canvas, no image libraries, no network.
// PNG chunks are hand-built (IHDR/IDAT/IEND, colour type 6 = RGBA8) and the
// pixel data is deflated with node:zlib, which is the only thing PNG needs.
//   node tools/gen-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ICON_DIR = path.join(ROOT, 'extension', 'icons');
const SIZES = [16, 32, 48, 128];

/** Plate colour (opaque) and glyph colour, as 0-255 RGB triples. */
const PLATE = [24, 92, 176];
const GLYPH = [255, 255, 255];

/** Supersampling factor per axis; 4 => 16 samples/pixel, enough AA at 16px. */
const SS = 4;

// ---------------------------------------------------------------------------
// Geometry — every shape is expressed in unit coordinates (0..1) so a single
// description renders at any size. Coverage is computed by point sampling.
// ---------------------------------------------------------------------------

/**
 * Rounded-square test in unit space.
 * @param {number} x
 * @param {number} y
 * @param {number} r corner radius in unit space
 * @returns {boolean}
 */
function inRoundedSquare(x, y, r) {
  const dx = Math.max(r - x, x - (1 - r), 0);
  const dy = Math.max(r - y, y - (1 - r), 0);
  return dx * dx + dy * dy <= r * r;
}

/**
 * Axis-aligned rectangle test.
 * @param {number} x @param {number} y
 * @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1
 * @returns {boolean}
 */
function inRect(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/**
 * Thick-segment (capsule) test — used for the Q tail and the I stem serifs.
 * @param {number} px @param {number} py
 * @param {number} ax @param {number} ay @param {number} bx @param {number} by
 * @param {number} halfWidth
 * @returns {boolean}
 */
function inCapsule(px, py, ax, ay, bx, by, halfWidth) {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy <= halfWidth * halfWidth;
}

/**
 * Annulus (ring) test.
 * @param {number} px @param {number} py
 * @param {number} cx @param {number} cy
 * @param {number} rOuter @param {number} rInner
 * @returns {boolean}
 */
function inRing(px, py, cx, cy, rOuter, rInner) {
  const d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
  return d2 <= rOuter * rOuter && d2 >= rInner * rInner;
}

/**
 * Is this unit-space point part of the "IQ" glyph?
 * @param {number} x @param {number} y
 * @returns {boolean}
 */
function inGlyph(x, y) {
  // "I": stem plus top/bottom serifs, so it still reads as a letter at 16px.
  const stem = inRect(x, y, 0.205, 0.300, 0.290, 0.700);
  const serifTop = inRect(x, y, 0.150, 0.300, 0.345, 0.372);
  const serifBottom = inRect(x, y, 0.150, 0.628, 0.345, 0.700);
  if (stem || serifTop || serifBottom) return true;

  // "Q": ring + tail.
  if (inRing(x, y, 0.585, 0.500, 0.205, 0.108)) return true;
  if (inCapsule(x, y, 0.640, 0.610, 0.745, 0.730, 0.048)) return true;
  return false;
}

/**
 * Render one icon to raw RGBA bytes.
 * @param {number} size edge length in pixels
 * @returns {Buffer} size*size*4 bytes, row-major RGBA
 */
function renderRGBA(size) {
  const out = Buffer.alloc(size * size * 4);
  const radius = 0.22;
  const samples = SS * SS;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let plateHits = 0;
      let glyphHits = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / size;
          const y = (py + (sy + 0.5) / SS) / size;
          if (!inRoundedSquare(x, y, radius)) continue;
          plateHits++;
          if (inGlyph(x, y)) glyphHits++;
        }
      }
      const i = (py * size + px) * 4;
      if (plateHits === 0) continue; // fully transparent outside the plate
      const alpha = plateHits / samples;
      // Glyph coverage is relative to the plate coverage it sits on.
      const g = glyphHits / plateHits;
      out[i + 0] = Math.round(PLATE[0] * (1 - g) + GLYPH[0] * g);
      out[i + 1] = Math.round(PLATE[1] * (1 - g) + GLYPH[1] * g);
      out[i + 2] = Math.round(PLATE[2] * (1 - g) + GLYPH[2] * g);
      out[i + 3] = Math.round(alpha * 255);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// PNG container
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/**
 * CRC-32 as PNG specifies it.
 * @param {Buffer} buf
 * @returns {number} unsigned 32-bit
 */
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/**
 * Build one length-prefixed, CRC-suffixed PNG chunk.
 * @param {string} type four ASCII chars
 * @param {Buffer} data
 * @returns {Buffer}
 */
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * Encode RGBA pixels as an 8-bit RGBA PNG.
 * @param {Buffer} rgba size*size*4 bytes
 * @param {number} size
 * @returns {Buffer} complete PNG file
 */
export function encodePNG(rgba, size) {
  const stride = size * 4;
  // Filter type 0 (None) per scanline: smallest code, and these icons are flat
  // enough that deflate already gets them under a kilobyte.
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour + alpha
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Render and write every icon size.
 * @param {string} [dir] output directory (default extension/icons)
 * @returns {string[]} written file paths
 */
export function generateIcons(dir = ICON_DIR) {
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const size of SIZES) {
    const file = path.join(dir, `${size}.png`);
    writeFileSync(file, encodePNG(renderRGBA(size), size));
    written.push(file);
  }
  return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const file of generateIcons()) {
    console.log('icon', path.relative(ROOT, file));
  }
}
