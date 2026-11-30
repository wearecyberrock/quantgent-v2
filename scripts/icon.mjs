// Draws the app icon (build/icon.png, 1024x1024) with no dependencies, so no image files live in git.
import fs from 'node:fs';
import zlib from 'node:zlib';
const N = 1024, px = Buffer.alloc(N * N * 4);
const set = (x, y, [r, g, b, a = 255]) => { if (x < 0 || y < 0 || x >= N || y >= N) return; const i = (y * N + x) * 4; px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a; };
const inRound = (x, y, x0, y0, x1, y1, r) => { const cx = Math.max(x0 + r, Math.min(x, x1 - r)), cy = Math.max(y0 + r, Math.min(y, y1 - r)); return (x - cx) ** 2 + (y - cy) ** 2 <= r * r; };
const fill = (x0, y0, x1, y1, col, r = 0) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (!r || inRound(x + 0.5, y + 0.5, x0, y0, x1, y1, r)) set(x, y, col); };
const BG = [27, 26, 24], UP = [63, 191, 127], DOWN = [239, 106, 95], ACCENT = [224, 138, 98];
fill(64, 64, 960, 960, BG, 200);
// three candles: wick + body
const candle = (cx, wickTop, wickBot, bodyTop, bodyBot, col) => { fill(cx - 9, wickTop, cx + 9, wickBot, col, 9); fill(cx - 62, bodyTop, cx + 62, bodyBot, col, 22); };
candle(312, 330, 760, 430, 680, UP);
candle(512, 250, 640, 300, 520, DOWN);
candle(712, 210, 700, 300, 610, UP);
// a support line under the candles
fill(200, 790, 824, 812, ACCENT, 11);
// PNG encode
const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4); }
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
fs.mkdirSync(new URL('../build/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../build/icon.png', import.meta.url), png);
console.log('build/icon.png', png.length, 'bytes');
