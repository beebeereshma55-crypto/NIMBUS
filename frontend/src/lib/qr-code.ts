/**
 * Pure TypeScript ISO/IEC 18004 QR Code (Byte mode, ECC Level M, Versions 1–8) matrix generator.
 * Produces real, scannable QR codes for student join links without external packages.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

interface VersionSpec {
  readonly version: number;
  readonly totalDataCodewords: number;
  readonly ecPerBlock: number;
  readonly blocks: readonly { readonly count: number; readonly dataCodewords: number }[];
  readonly alignment: readonly number[];
}

// Level M specifications for Versions 1 through 8 (supports up to 152 UTF-8 bytes)
const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, totalDataCodewords: 16, ecPerBlock: 10, blocks: [{ count: 1, dataCodewords: 16 }], alignment: [] },
  { version: 2, totalDataCodewords: 28, ecPerBlock: 16, blocks: [{ count: 1, dataCodewords: 28 }], alignment: [6, 18] },
  { version: 3, totalDataCodewords: 44, ecPerBlock: 26, blocks: [{ count: 1, dataCodewords: 44 }], alignment: [6, 22] },
  { version: 4, totalDataCodewords: 64, ecPerBlock: 18, blocks: [{ count: 2, dataCodewords: 32 }], alignment: [6, 26] },
  { version: 5, totalDataCodewords: 86, ecPerBlock: 24, blocks: [{ count: 2, dataCodewords: 43 }], alignment: [6, 30] },
  { version: 6, totalDataCodewords: 108, ecPerBlock: 16, blocks: [{ count: 4, dataCodewords: 27 }], alignment: [6, 34] },
  { version: 7, totalDataCodewords: 124, ecPerBlock: 18, blocks: [{ count: 4, dataCodewords: 31 }], alignment: [6, 22, 38] },
  { version: 8, totalDataCodewords: 154, ecPerBlock: 22, blocks: [{ count: 2, dataCodewords: 38 }, { count: 2, dataCodewords: 39 }], alignment: [6, 24, 42] },
];

function computeFormatBits(mask: number): number {
  // ECC Level M = 00
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPECS.find((v) => v.totalDataCodewords >= bytes.length + 2);
  if (!spec) {
    throw new Error('URL is too long for QR code encoding (max 152 bytes).');
  }

  // Build bit buffer (Byte mode 0100 + 8-bit length + bytes + terminator + pad bytes)
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const totalBits = spec.totalDataCodewords * 8;
  for (let i = 0; i < 4 && bits.length < totalBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCodewords = new Uint8Array(spec.totalDataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    dataCodewords[byteIdx++] = val;
  }
  let padToggle = 0;
  while (byteIdx < spec.totalDataCodewords) {
    dataCodewords[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  // Split into RS blocks & interleave
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let cursor = 0;
  for (const grp of spec.blocks) {
    for (let b = 0; b < grp.count; b++) {
      const slice = dataCodewords.subarray(cursor, cursor + grp.dataCodewords);
      cursor += grp.dataCodewords;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) interleaved.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      interleaved.push(block[i]);
    }
  }

  const size = spec.version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFunction = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark;
    reserved[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunction(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const r of spec.alignment) {
    for (const c of spec.alignment) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunction(r + dr, c + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) setFunction(8, i, false);
    if (!reserved[i][8]) setFunction(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFunction(8, size - 1 - i, false);
    setFunction(size - 1 - i, 8, false);
  }
  setFunction(size - 8, 8, true);

  // Version info for Version >= 7
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunction(a, b, dark);
      setFunction(b, a, dark);
    }
  }

  // Place data bits in zigzag columns
  let bitPos = 0;
  const totalInterleavedBits = interleaved.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (reserved[r][c]) continue;
        let dark = false;
        if (bitPos < totalInterleavedBits) {
          dark = ((interleaved[bitPos >> 3] >> (7 - (bitPos & 7))) & 1) === 1;
        }
        modules[r][c] = dark;
        bitPos++;
      }
    }
  }

  // Apply mask 0 ((r + c) % 2 === 0) and write format bits
  const maskId = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && (r + c) % 2 === 0) {
        modules[r][c] = !modules[r][c];
      }
    }
  }

  const formatBits = computeFormatBits(maskId);
  for (let i = 0; i <= 5; i++) modules[8][i] = ((formatBits >> i) & 1) === 1;
  modules[8][7] = ((formatBits >> 6) & 1) === 1;
  modules[8][8] = ((formatBits >> 7) & 1) === 1;
  modules[7][8] = ((formatBits >> 8) & 1) === 1;
  for (let i = 9; i < 15; i++) modules[14 - i][8] = ((formatBits >> i) & 1) === 1;
  for (let i = 0; i < 8; i++) modules[size - 1 - i][8] = ((formatBits >> i) & 1) === 1;
  for (let i = 8; i < 15; i++) modules[8][size - 15 + i] = ((formatBits >> i) & 1) === 1;

  return modules;
}
