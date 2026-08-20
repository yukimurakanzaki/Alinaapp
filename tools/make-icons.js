/* Generates the home screen icons - a dot with three arcs coming off it,
 * which is as close to "a sound" as a square picture gets. Run with:
 *   node tools/make-icons.js
 */
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

function px(size) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = size * 0.36, cy = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      /* warm ground, a little lighter towards the top left */
      const t = (x / size) * 0.5 + (y / size) * 0.5;
      let r = 250 - t * 24, g = 214 - t * 40, b = 165 - t * 45;

      const dx = x - cx, dy = y - cy;
      const d = Math.sqrt(dx * dx + dy * dy) / size;
      const ang = Math.atan2(dy, dx);

      let ink = 0;
      if (d < 0.085) ink = 1;                                  /* the dot */
      const arcs = [0.17, 0.245, 0.32];
      const width = size >= 256 ? 0.021 : 0.026;
      for (let a = 0; a < arcs.length; a++) {
        if (Math.abs(d - arcs[a]) < width && Math.abs(ang) < 0.85) ink = 1;
      }
      if (ink) { r = 60; g = 42; b = 32; }

      buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
    }
  }
  return buf;
}

function png(size) {
  const raw = px(size);
  const stride = size * 4;
  const withFilter = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    withFilter[y * (stride + 1)] = 0;
    raw.copy(withFilter, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(withFilter, { level: 9 });

  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

let table = null;
function crc32(buf) {
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

const out = path.join(__dirname, '..', 'icons');
fs.mkdirSync(out, { recursive: true });
[180, 512].forEach(function (s) {
  fs.writeFileSync(path.join(out, 'icon-' + s + '.png'), png(s));
  console.log('icons/icon-' + s + '.png');
});
