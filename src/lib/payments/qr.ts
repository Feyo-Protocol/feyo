/** Byte-mode QR encoder, versions 1–20, error correction L (ISO/IEC 18004).
 * Pure, offline and dependency-free; no user data is sent to a QR service.
 */
// Error-correction codewords per block, indexed by QR version (level L).
const ecc = [0,7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28];
const blocks = [0,1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8];

function rawBits(v: number) {
  let bits = (16 * v + 128) * v + 64;
  if (v >= 2) {
    const n = Math.floor(v / 7) + 2;
    bits -= (25 * n - 10) * n - 55;
  }
  if (v >= 7) bits -= 36;
  return bits;
}
function gfMultiply(a: number, b: number) {
  let result = 0;
  for (let i = 7; i >= 0; i--) {
    result = (result << 1) ^ ((result >>> 7) * 0x11d);
    result ^= ((b >>> i) & 1) * a;
  }
  return result;
}
function rsRemainder(data: number[], degree: number) {
  let poly = [1];
  let alpha = 1;
  for (let i = 0; i < degree; i++) {
    const next = Array(poly.length + 1).fill(0) as number[];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMultiply(poly[j], alpha);
    }
    poly = next;
    alpha = gfMultiply(alpha, 2);
  }
  const remainder = Array(degree).fill(0) as number[];
  for (const value of data) {
    const head = value ^ remainder.shift()!;
    remainder.push(0);
    for (let j = 0; j < degree; j++) remainder[j] ^= gfMultiply(poly[j + 1], head);
  }
  return remainder;
}
function interleave(bytes: number[], version: number) {
  const count = blocks[version], parity = ecc[version];
  const total = Math.floor(rawBits(version) / 8);
  const shortCount = count - total % count;
  const shortLen = Math.floor(total / count);
  const chunks: number[][] = [];
  let offset = 0;
  for (let b = 0; b < count; b++) {
    const length = shortLen - parity + (b >= shortCount ? 1 : 0);
    const data = bytes.slice(offset, offset + length);
    offset += length;
    chunks.push([...data, ...(b < shortCount ? [0] : []), ...rsRemainder(data, parity)]);
  }
  if (offset !== bytes.length) throw Error("QR data layout mismatch");
  const output: number[] = [];
  for (let i = 0; i < shortLen + 1; i++) for (let b = 0; b < count; b++) {
    if (i !== shortLen - parity || b >= shortCount) output.push(chunks[b][i]);
  }
  return output;
}

/** Returns a square boolean QR grid. Caller must add four white quiet-zone modules. */
export function encodeQr(text: string): boolean[][] {
  const payload = new TextEncoder().encode(text);
  if (!payload.length || payload.length > 858) throw Error("QR input must be 1–858 UTF-8 bytes");
  let version = 1;
  for (; version <= 20; version++) {
    const capacity = Math.floor(rawBits(version) / 8) - blocks[version] * ecc[version];
    if (4 + (version <= 9 ? 8 : 16) + payload.length * 8 <= capacity * 8) break;
  }
  if (version > 20) throw Error("QR payload exceeds capacity");
  const capacity = Math.floor(rawBits(version) / 8) - blocks[version] * ecc[version];
  const bits: number[] = [];
  function append(value: number, count: number) {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  }
  append(4, 4);
  append(payload.length, version <= 9 ? 8 : 16);
  for (const b of payload) append(b, 8);
  for (let i = 0, limit = Math.min(4, capacity * 8 - bits.length); i < limit; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8)
    data.push(bits.slice(i, i + 8).reduce((v, bit) => v * 2 + bit, 0));
  const filled = data.length;
  for (let i = filled; i < capacity; i++) data.push((i - filled) % 2 === 0 ? 0xec : 0x11);
  const codewords = interleave(data, version);
  const side = version * 4 + 17;
  const matrix = Array.from({ length: side }, () => Array<boolean>(side).fill(false));
  const reserved = Array.from({ length: side }, () => Array<boolean>(side).fill(false));
  function set(x: number, y: number, value: boolean) {
    if (x < 0 || y < 0 || x >= side || y >= side) return;
    reserved[y][x] = true; matrix[y][x] = value;
  }
  function finder(cx: number, cy: number) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const radius = Math.max(Math.abs(dx), Math.abs(dy));
      set(cx + dx, cy + dy, radius !== 2 && radius !== 4);
    }
  }
  for (let i = 0; i < side; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  finder(3, 3); finder(side - 4, 3); finder(3, side - 4);
  if (version >= 2) {
    const coordinates = [[], [], [6,18], [6,22], [6,26], [6,30], [6,34],
      [6,22,38], [6,24,42], [6,26,46], [6,28,50], [6,30,54],
      [6,32,58], [6,34,62], [6,26,46,66], [6,26,48,70],
      [6,26,50,74], [6,30,54,78], [6,30,56,82], [6,30,58,86], [6,34,62,90]][version];
    for (const x of coordinates) for (const y of coordinates) {
      if ((x === 6 && (y === 6 || y === side - 7)) || (x === side - 7 && y === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
        set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  for (let i = 0; i < 9; i++) if (i !== 6) { set(8, i, false); set(i, 8, false); }
  for (let i = 0; i < 8; i++) { set(side - 1 - i, 8, false); set(8, side - 1 - i, false); }
  set(8, side - 8, true);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const value = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const x = side - 11 + i % 3, y = Math.floor(i / 3);
      const dark = Boolean((value >>> i) & 1);
      set(x, y, dark); set(y, x, dark);
    }
  }
  let offset = 0;
  for (let right = side - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < side; vertical++) {
      const y = ((right + 1) & 2) === 0 ? side - 1 - vertical : vertical;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (reserved[y][x]) continue;
        const bit = offset < codewords.length * 8
          ? (codewords[Math.floor(offset / 8)] >>> (7 - offset % 8)) & 1 : 0;
        matrix[y][x] = Boolean(bit ^ ((x + y + 1) % 2));
        offset++;
      }
    }
  }
  let rem = 8; // ECC L format bits = 01, mask = 000
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const format = ((8 << 10) | rem) ^ 0x5412;
  const bit = (n: number) => Boolean((format >>> n) & 1);
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(side - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, side - 15 + i, bit(i));
  set(8, side - 8, true);
  return matrix;
}
