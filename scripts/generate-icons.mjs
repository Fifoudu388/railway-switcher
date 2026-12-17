// Generates the extension icons (16, 48 and 128 px) as PNG files without any
// external dependency: a purple rounded square with two white swap arrows.

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ICON_DIR = join(ROOT, "icons");
const SIZES = [16, 48, 128];
const SUPERSAMPLE = 4;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, x0, y0, x1, y1, radius) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + radius), x1 - radius);
  const cy = Math.min(Math.max(y, y0 + radius), y1 - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}

function insideRect(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

function edge(ax, ay, bx, by, px, py) {
  return (px - ax) * (by - ay) - (py - ay) * (bx - ax);
}

function insideTriangle(x, y, a, b, c) {
  const d1 = edge(a[0], a[1], b[0], b[1], x, y);
  const d2 = edge(b[0], b[1], c[0], c[1], x, y);
  const d3 = edge(c[0], c[1], a[0], a[1], x, y);
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNegative && hasPositive);
}

// Normalised geometry (0..1) of the two swap arrows.
const TOP_SHAFT = [0.24, 0.34, 0.56, 0.42];
const TOP_HEAD = [
  [0.52, 0.23],
  [0.78, 0.38],
  [0.52, 0.53],
];
const BOTTOM_SHAFT = [0.44, 0.58, 0.76, 0.66];
const BOTTOM_HEAD = [
  [0.48, 0.47],
  [0.22, 0.62],
  [0.48, 0.77],
];

function insideArrow(x, y) {
  return (
    insideRect(x, y, ...TOP_SHAFT) ||
    insideTriangle(x, y, ...TOP_HEAD) ||
    insideRect(x, y, ...BOTTOM_SHAFT) ||
    insideTriangle(x, y, ...BOTTOM_HEAD)
  );
}

function mixColor(t) {
  // Gradient from #6d28d9 (top left) to #a855f7 (bottom right).
  const from = [0x6d, 0x28, 0xd9];
  const to = [0xa8, 0x55, 0xf7];
  return from.map((channel, index) => Math.round(channel + (to[index] - channel) * t));
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = SUPERSAMPLE * SUPERSAMPLE;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let bgCoverage = 0;
      let whiteCoverage = 0;
      let red = 0;
      let green = 0;
      let blue = 0;

      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const x = (px + (sx + 0.5) / SUPERSAMPLE) / size;
          const y = (py + (sy + 0.5) / SUPERSAMPLE) / size;
          if (!insideRoundedRect(x, y, 0.02, 0.02, 0.98, 0.98, 0.24)) continue;
          bgCoverage += 1;
          if (insideArrow(x, y)) {
            whiteCoverage += 1;
            red += 255;
            green += 255;
            blue += 255;
          } else {
            const color = mixColor(Math.min(1, Math.max(0, (x + y) / 2)));
            red += color[0];
            green += color[1];
            blue += color[2];
          }
        }
      }

      const offset = (py * size + px) * 4;
      if (bgCoverage === 0) continue;
      rgba[offset] = Math.round(red / bgCoverage);
      rgba[offset + 1] = Math.round(green / bgCoverage);
      rgba[offset + 2] = Math.round(blue / bgCoverage);
      rgba[offset + 3] = Math.round((bgCoverage / samples) * 255);
    }
  }

  return encodePng(size, size, rgba);
}

mkdirSync(ICON_DIR, { recursive: true });
for (const size of SIZES) {
  const file = join(ICON_DIR, `icon${size}.png`);
  writeFileSync(file, renderIcon(size));
  console.log(`icon written: ${file}`);
}
