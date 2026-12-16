/**
 * Pure-TS QR Code encoder + SVG renderer (zero external npm packages).
 *
 * ISO/IEC 18004 compliant: Byte mode (`0100`), Error Correction Level L,
 * Versions 1-6 (max 134 UTF-8 bytes). GF(256) Reed-Solomon with primitive
 * polynomial 0x11D, BCH(15,5) format info XOR 0x5412, full 8-mask penalty
 * evaluation (N1+N2+N3+N4).
 */

// ---------------------------------------------------------------------------
// GF(256) arithmetic — primitive polynomial 0x11D (x^8 + x^4 + x^3 + x^2 + 1)
// ---------------------------------------------------------------------------

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(function initGfTables(): void {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

/**
 * Reed-Solomon generator polynomial: product of (x - α^i) for i = 0..degree-1.
 * Returned in descending-power order: [1, g1, ..., g_degree] (monic, length degree+1).
 */
function rsGeneratorPoly(degree: number): Uint8Array {
  let poly: number[] = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return Uint8Array.from(poly);
}

/** Reed-Solomon remainder of data·x^ecLen modulo the generator polynomial. */
function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let j = 0; j < data.length; j++) {
    const factor = data[j] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let i = 1; i <= ecLen; i++) {
      rem[i - 1] ^= gfMul(gen[i], factor);
    }
  }
  return rem;
}

// ---------------------------------------------------------------------------
// Version table — ECC Level L, Versions 1..6
// [totalDataCodewords, ecCodewordsPerBlock, numBlocks]
// V6-L: 2 blocks x (68 data + 18 ec), interleaved.
// ---------------------------------------------------------------------------

const VERSIONS_L: ReadonlyArray<readonly [number, number, number]> = [
  [19, 7, 1], // V1-L
  [34, 10, 1], // V2-L
  [55, 15, 1], // V3-L
  [80, 20, 1], // V4-L
  [108, 26, 1], // V5-L
  [136, 18, 2], // V6-L
];

const MAX_BYTES = 134; // V6-L byte-mode capacity

// ---------------------------------------------------------------------------
// Matrix encoding
// ---------------------------------------------------------------------------

function getBit(value: number, bit: number): boolean {
  return ((value >>> bit) & 1) === 1;
}

/** BCH(15,5) format info for ECC-L (`01`) and the given mask, XOR 0x5412. */
function computeFormatBits(mask: number): number {
  const data = (0b01 << 3) | mask; // ECC-L indicator bits `01` + 3 mask bits
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

/** Mask condition per ISO/IEC 18004 Table 10 (i = row, j = column). */
function maskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row * col) % 3) + ((row + col) % 2)) % 2 === 0;
    default:
      return false;
  }
}

/** Penalty score N1+N2+N3+N4 over a candidate matrix (lower is better). */
function penaltyScore(m: boolean[][]): number {
  const size = m.length;
  let score = 0;

  // N1: runs of 5+ same-color modules in rows and columns -> 3 + (run - 5)
  for (let i = 0; i < size; i++) {
    let run = 1;
    for (let j = 1; j < size; j++) {
      if (m[i][j] === m[i][j - 1]) {
        run++;
      } else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    if (run >= 5) score += run - 2;
    run = 1;
    for (let j = 1; j < size; j++) {
      if (m[j][i] === m[j - 1][i]) {
        run++;
      } else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    if (run >= 5) score += run - 2;
  }

  // N2: 2x2 blocks of same color -> 3 points each
  for (let i = 0; i < size - 1; i++) {
    for (let j = 0; j < size - 1; j++) {
      const v = m[i][j];
      if (v === m[i][j + 1] && v === m[i + 1][j] && v === m[i + 1][j + 1]) {
        score += 3;
      }
    }
  }

  // N3: 1:1:3:3:1 finder-like patterns (10111010000 / 00001011101) -> 40 each
  const P1 = [true, false, true, true, true, false, true, false, false, false, false];
  const P2 = [false, false, false, false, true, false, true, true, true, false, true];
  for (let i = 0; i < size; i++) {
    for (let j = 0; j + 11 <= size; j++) {
      let a = true;
      let b = true;
      for (let k = 0; k < 11; k++) {
        if (m[i][j + k] !== P1[k]) a = false;
        if (m[i][j + k] !== P2[k]) b = false;
        if (!a && !b) break;
      }
      if (a) score += 40;
      if (b) score += 40;
      a = true;
      b = true;
      for (let k = 0; k < 11; k++) {
        if (m[j + k][i] !== P1[k]) a = false;
        if (m[j + k][i] !== P2[k]) b = false;
        if (!a && !b) break;
      }
      if (a) score += 40;
      if (b) score += 40;
    }
  }

  // N4: dark module proportion deviation from 50% -> 10 * floor(|pct - 50| / 5)
  let dark = 0;
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) if (m[i][j]) dark++;
  }
  const percent = (dark * 100) / (size * size);
  score += 10 * Math.floor(Math.abs(percent - 50) / 5);

  return score;
}

/**
 * Encode text into a final masked QR matrix (true = dark module).
 * Byte mode, ECC Level L, smallest version 1..6 that fits.
 * Throws a clean Error if the UTF-8 byte length exceeds 134 bytes.
 */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX_BYTES) {
    throw new Error(
      `QR payload too large: ${bytes.length} bytes (max ${MAX_BYTES} for V1-V6 level L)`
    );
  }

  // Pick the smallest version that fits (byte mode: 4-bit mode + 8-bit count header).
  let versionIdx = -1;
  for (let v = 0; v < VERSIONS_L.length; v++) {
    const capacity = Math.floor((VERSIONS_L[v][0] * 8 - 12) / 8);
    if (bytes.length <= capacity) {
      versionIdx = v;
      break;
    }
  }
  if (versionIdx < 0) {
    throw new Error(`QR payload too large: ${bytes.length} bytes`);
  }

  const [totalData, ecPerBlock, numBlocks] = VERSIONS_L[versionIdx];
  const version = versionIdx + 1;
  const size = version * 4 + 17;

  // --- Build the data bit stream: mode + count + payload + terminator + padding
  const bits: number[] = [];
  const push = (value: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // Byte mode indicator
  push(bytes.length, 8); // Character count indicator (versions 1-9)
  for (const b of bytes) push(b, 8);
  const totalBits = totalData * 8;
  push(0, Math.min(4, totalBits - bits.length)); // Terminator
  while (bits.length % 8 !== 0) bits.push(0); // Byte-align
  let padIdx = 0;
  while (bits.length < totalBits) {
    push(padIdx % 2 === 0 ? 0xec : 0x11, 8); // Pad codewords
    padIdx++;
  }
  const dataCodewords = new Uint8Array(totalData);
  for (let i = 0; i < totalData; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataCodewords[i] = b;
  }

  // --- Split into ECC blocks, compute Reed-Solomon remainders, interleave
  const shortLen = Math.floor(totalData / numBlocks);
  const numShort = numBlocks - (totalData % numBlocks);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let off = 0;
  for (let b = 0; b < numBlocks; b++) {
    const len = b < numShort ? shortLen : shortLen + 1;
    const block = dataCodewords.subarray(off, off + len);
    off += len;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecPerBlock));
  }
  const finalBytes: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < dataBlocks[b].length) finalBytes.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) finalBytes.push(ecBlocks[b][i]);
  }

  // --- Draw function patterns: finders + separators, timing, alignment, dark module
  const modules: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false)
  );
  const reserved: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false)
  );
  const setFn = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark;
    reserved[r][c] = true;
  };

  // Finder patterns (7x7) centered at (3,3), (3,size-4), (size-4,3) + 1-module separators
  const drawFinder = (cr: number, cc: number): void => {
    for (let dr = -4; dr <= 4; dr++) {
      for (let dc = -4; dc <= 4; dc++) {
        const cheb = Math.max(Math.abs(dr), Math.abs(dc));
        if (cheb === 4) {
          setFn(cr + dr, cc + dc, false); // separator (white)
        } else {
          // Outer ring (cheb 3) dark, light ring (cheb 2), 3x3 center (cheb <= 1) dark
          setFn(cr + dr, cc + dc, cheb === 3 || cheb <= 1);
        }
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(3, size - 4);
  drawFinder(size - 4, 3);

  // Timing patterns on row 6 and col 6 (dark at even indices), between separators
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment pattern — V2..V6 only (V1 has none). Centers [6, size-7];
  // only (size-7, size-7) survives (the others overlap finder patterns).
  if (version >= 2) {
    const ac = size - 7;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const cheb = Math.max(Math.abs(dr), Math.abs(dc));
        setFn(ac + dr, ac + dc, cheb !== 1);
      }
    }
  }

  // Dark module at (4 * version + 9, 8)
  setFn(size - 8, 8, true);

  // Reserve format info slots (values written after mask selection)
  for (let i = 0; i <= 5; i++) {
    reserved[i][8] = true;
    reserved[8][i] = true;
  }
  reserved[7][8] = true;
  reserved[8][7] = true;
  reserved[8][8] = true;
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }

  // --- Place data + EC codewords: 2-column zigzag from bottom-right,
  // strictly skipping col 6 (vertical timing pattern).
  let bitIdx = 0;
  const totalFinalBits = finalBytes.length * 8;
  let row = size - 1;
  let inc = -1; // upward first
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1; // skip the vertical timing column
    for (;;) {
      for (let c = 0; c < 2; c++) {
        const cc = col - c;
        if (!reserved[row][cc]) {
          modules[row][cc] =
            bitIdx < totalFinalBits
              ? getBit(finalBytes[bitIdx >>> 3], 7 - (bitIdx & 7))
              : false;
          bitIdx++;
        }
      }
      row += inc;
      if (row < 0 || row >= size) {
        row -= inc;
        inc = -inc;
        break;
      }
    }
  }

  // --- Evaluate all 8 masks with N1+N2+N3+N4 penalty; pick the lowest
  let bestMask = 0;
  let bestScore = Infinity;
  let best: boolean[][] = modules;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((r) => r.slice());
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!reserved[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] = !candidate[r][c];
        }
      }
    }
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      best = candidate;
    }
  }

  // --- Write BCH(15,5) format bits (ECC-L `01` XOR 0x5412) to both locations
  const fmt = computeFormatBits(bestMask);
  // Copy 1: around the top-left finder
  for (let i = 0; i <= 5; i++) best[i][8] = getBit(fmt, i);
  best[7][8] = getBit(fmt, 6);
  best[8][8] = getBit(fmt, 7);
  best[8][7] = getBit(fmt, 8);
  for (let i = 9; i < 15; i++) best[8][14 - i] = getBit(fmt, i);
  // Copy 2: split between top-right and bottom-left finders
  for (let i = 0; i < 8; i++) best[8][size - 1 - i] = getBit(fmt, i);
  for (let i = 8; i < 15; i++) best[size - 15 + i][8] = getBit(fmt, i);
  best[size - 8][8] = true; // dark module

  return best;
}

// ---------------------------------------------------------------------------
// SVG rendering
// ---------------------------------------------------------------------------

/**
 * Render the QR matrix as a crisp SVG string with a white quiet-zone background
 * (default 4-module margin) and a single dark-module path.
 */
export function generateQrSvg(
  text: string,
  opts: { size?: number; margin?: number } = {}
): string {
  const matrix = encodeQrMatrix(text);
  const margin = opts.margin ?? 4;
  const n = matrix.length + margin * 2;
  const px = opts.size ?? 256;

  const parts: string[] = [];
  for (let y = 0; y < matrix.length; y++) {
    const row = matrix[y];
    for (let x = 0; x < row.length; x++) {
      if (row[x]) parts.push(`M${x + margin} ${y + margin}h1v1h-1z`);
    }
  }

  return (
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${n} ${n}' ` +
    `width='${px}' height='${px}' shape-rendering='crispEdges'>` +
    `<rect x='0' y='0' width='${n}' height='${n}' fill='#ffffff'/>` +
    `<path d='${parts.join("")}' fill='#0f172a'/>` +
    `</svg>`
  );
}