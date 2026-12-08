/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M, Versions 1–10).
 * Supports up to 213 UTF-8 bytes — plenty for `fninternet://pair?origin=...&ticket=...` pairing links.
 */

// [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCoords]
type VersionSpec = readonly [number, number, number, number, number, number, number, readonly number[]];

const VERSIONS_M: readonly VersionSpec[] = [
  [1, 26, 10, 1, 16, 0, 0, []],
  [2, 44, 16, 1, 28, 0, 0, [6, 18]],
  [3, 70, 26, 1, 44, 0, 0, [6, 22]],
  [4, 100, 18, 2, 32, 0, 0, [6, 26]],
  [5, 134, 24, 2, 43, 0, 0, [6, 30]],
  [6, 172, 16, 4, 27, 0, 0, [6, 34]],
  [7, 196, 18, 4, 31, 0, 0, [6, 22, 38]],
  [8, 242, 22, 2, 38, 2, 39, [6, 24, 42]],
  [9, 292, 22, 3, 36, 2, 37, [6, 26, 46]],
  [10, 346, 26, 4, 43, 1, 44, [6, 28, 50]],
];

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1).
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
  }
  return rem;
}

function bchFormat(data5: number): number {
  let bits = data5 << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) if ((bits >> i) & 1) bits ^= poly << (i - 10);
  return ((data5 << 10) | bits) ^ 0x5412;
}

function bchVersion(version: number): number {
  let bits = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) if ((bits >> i) & 1) bits ^= poly << (i - 12);
  return (version << 12) | bits;
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const [version, , ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = spec;
  const totalData = g1Blocks * g1Data + g2Blocks * g2Data;
  const countBits = version <= 9 ? 8 : 16;
  const bitBuf: number[] = [];
  const push = (value: number, len: number) => { for (let i = len - 1; i >= 0; i--) bitBuf.push((value >> i) & 1); };
  push(0b0100, 4); // Byte mode
  push(bytes.length, countBits);
  for (const b of bytes) push(b, 8);
  const maxBits = totalData * 8;
  const term = Math.min(4, maxBits - bitBuf.length);
  for (let i = 0; i < term; i++) bitBuf.push(0);
  while (bitBuf.length % 8 !== 0) bitBuf.push(0);
  const data = new Uint8Array(totalData);
  let pos = 0;
  for (let i = 0; i < bitBuf.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bitBuf[i + j]!;
    data[pos++] = byte;
  }
  const pads = [0xec, 0x11];
  let p = 0;
  while (pos < totalData) data[pos++] = pads[p++ & 1]!;

  const blocks: { data: Uint8Array; ec: Uint8Array }[] = [];
  let offset = 0;
  for (let i = 0; i < g1Blocks; i++) {
    const slice = data.subarray(offset, offset + g1Data);
    offset += g1Data;
    blocks.push({ data: slice, ec: rsRemainder(slice, ecPerBlock) });
  }
  for (let i = 0; i < g2Blocks; i++) {
    const slice = data.subarray(offset, offset + g2Data);
    offset += g2Data;
    blocks.push({ data: slice, ec: rsRemainder(slice, ecPerBlock) });
  }

  const out: number[] = [];
  const maxDataLen = Math.max(g1Data, g2Data);
  for (let i = 0; i < maxDataLen; i++) for (const block of blocks) if (i < block.data.length) out.push(block.data[i]!);
  for (let i = 0; i < ecPerBlock; i++) for (const block of blocks) out.push(block.ec[i]!);
  return Uint8Array.from(out);
}

const MASKS: readonly ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function penalty(modules: boolean[][]): number {
  const n = modules.length;
  let score = 0;
  // Rule 1: runs of 5+ same-color modules
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r]![c] === modules[r]![c - 1]) {
        if (++run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (modules[r]![c] === modules[r - 1]![c]) {
        if (++run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r]![c];
      if (v === modules[r]![c + 1] && v === modules[r + 1]![c] && v === modules[r + 1]![c + 1]) score += 3;
    }
  }
  // Rule 4: dark/light balance
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (modules[r]![c]) dark++;
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export interface QrMatrix { version: number; size: number; modules: boolean[][] }

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSIONS_M.find(entry => {
    const [version, , , g1Blocks, g1Data, g2Blocks, g2Data] = entry;
    const totalData = g1Blocks * g1Data + g2Blocks * g2Data;
    const headerBits = 4 + (version <= 9 ? 8 : 16);
    return Math.ceil((headerBits + bytes.length * 8) / 8) <= totalData;
  });
  if (!spec) throw new Error('QR payload exceeds version 10 capacity.');

  const [version, , , , , , , align] = spec;
  const size = version * 4 + 17;
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const base: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    reserved[r]![c] = true;
    base[r]![c] = dark;
  };

  // Finder patterns + separators
  const finder = (row: number, col: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(row + dr, col + dc, inside && (border || core));
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns (skip only the three corners overlapping finder patterns)
  const lastAlign = align[align.length - 1];
  for (const r of align) {
    for (const c of align) {
      if ((r === 6 && c === 6) || (r === 6 && c === lastAlign) || (r === lastAlign && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Dark module + reserve format areas
  setFunc(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (!reserved[8]![i]) setFunc(8, i, false);
    if (!reserved[i]![8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
    if (i < 7) setFunc(size - 1 - i, 8, false);
  }

  // Version info (v >= 7)
  if (version >= 7) {
    const vBits = bchVersion(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  // Place data bits in standard zig-zag order
  const codewords = encodeCodewords(bytes, spec);
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (reserved[r]![c]) continue;
        const byteIdx = bitIdx >> 3;
        const bit = byteIdx < codewords.length ? ((codewords[byteIdx]! >> (7 - (bitIdx & 7))) & 1) === 1 : false;
        base[r]![c] = bit;
        bitIdx++;
      }
    }
    upward = !upward;
  }

  // Choose optimal mask (EC Level M format indicator = 00)
  let bestModules = base;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const fn = MASKS[mask]!;
    const grid = base.map((row, r) => row.map((dark, c) => reserved[r]![c] ? dark : fn(r, c) ? !dark : dark));
    const fmt = bchFormat((0b00 << 3) | mask);
    for (let i = 0; i < 15; i++) {
      const dark = ((fmt >> i) & 1) === 1;
      // Vertical beside top-left & bottom-left
      if (i < 6) grid[i]![8] = dark;
      else if (i < 8) grid[i + 1]![8] = dark;
      else grid[size - 15 + i]![8] = dark;
      // Horizontal beside top-right & top-left
      if (i < 8) grid[8]![size - 1 - i] = dark;
      else if (i < 9) grid[8]![15 - i] = dark;
      else grid[8]![14 - i] = dark;
    }
    const score = penalty(grid);
    if (score < bestScore) { bestScore = score; bestModules = grid; }
  }
  return { version, size, modules: bestModules };
}
