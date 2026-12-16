import { describe, it, expect } from "vitest";
import { encodeQrMatrix, generateQrSvg } from "../src/lib/qr-svg";

// --- GF(256) tables for the independent syndrome check ---
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}
const gmul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

const VERSIONS_L: ReadonlyArray<readonly [number, number, number]> = [
  [19, 7, 1], [34, 10, 1], [55, 15, 1], [80, 20, 1], [108, 26, 1], [136, 18, 2],
];

// Rebuild the function-pattern map (independent of encoder internals)
function buildReserved(size: number): boolean[][] {
  const res: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (r: number, c: number) => { if (r >= 0 && r < size && c >= 0 && c < size) res[r][c] = true; };
  for (const [cr, cc] of [[3, 3], [3, size - 4], [size - 4, 3]] as const) {
    for (let dr = -4; dr <= 4; dr++) for (let dc = -4; dc <= 4; dc++) mark(cr + dr, cc + dc);
  }
  for (let i = 0; i < size; i++) { mark(6, i); mark(i, 6); }
  if (size > 21) {
    const ac = size - 7;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) mark(ac + dr, ac + dc);
  }
  for (let i = 0; i <= 5; i++) { mark(i, 8); mark(8, i); }
  mark(7, 8); mark(8, 7); mark(8, 8);
  for (let i = 0; i < 8; i++) { mark(8, size - 1 - i); mark(size - 1 - i, 8); }
  return res;
}

function maskCond(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r * c) % 3) + ((r + c) % 2)) % 2 === 0;
    default: return false;
  }
}

// Independent decoder: reads format bits, unmasks, walks the zigzag,
// de-interleaves, checks RS syndromes, parses byte mode.
function decodeRoundTrip(text: string): void {
  const m = encodeQrMatrix(text);
  const size = m.length;
  const version = (size - 17) / 4;
  const [totalData, ecPerBlock, numBlocks] = VERSIONS_L[version - 1];
  const bit = (r: number, c: number) => (m[r][c] ? 1 : 0);

  // Format info from both copies must match
  let fmt1 = 0;
  for (let i = 0; i <= 5; i++) fmt1 |= bit(i, 8) << i;
  fmt1 |= bit(7, 8) << 6;
  fmt1 |= bit(8, 8) << 7;
  fmt1 |= bit(8, 7) << 8;
  for (let i = 9; i < 15; i++) fmt1 |= bit(8, 14 - i) << i;
  let fmt2 = 0;
  for (let i = 0; i < 8; i++) fmt2 |= bit(8, size - 1 - i) << i;
  for (let i = 8; i < 15; i++) fmt2 |= bit(size - 15 + i, 8) << i;
  expect(fmt1).toBe(fmt2);
  const fmt = fmt1 ^ 0x5412;
  // 15-bit format: bits 14-13 = ECL (`01` = L), bits 12-10 = mask, bits 9-0 = BCH remainder
  expect((fmt >>> 13) & 0b11).toBe(0b01); // ECC-L
  const mask = (fmt >>> 10) & 0b111;

  // Unmask + read data bits via zigzag
  const reserved = buildReserved(size);
  const bits: number[] = [];
  let row = size - 1;
  let inc = -1;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (;;) {
      for (let c = 0; c < 2; c++) {
        const cc = col - c;
        if (!reserved[row][cc]) {
          let v = bit(row, cc);
          if (maskCond(mask, row, cc)) v ^= 1;
          bits.push(v);
        }
      }
      row += inc;
      if (row < 0 || row >= size) { row -= inc; inc = -inc; break; }
    }
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    bytes.push(b);
  }

  // De-interleave into blocks
  const shortLen = Math.floor(totalData / numBlocks);
  const numShort = numBlocks - (totalData % numBlocks);
  const dataBlocks: number[][] = Array.from({ length: numBlocks }, () => []);
  const ecBlocks: number[][] = Array.from({ length: numBlocks }, () => []);
  let idx = 0;
  const maxDataLen = numShort > 0 && totalData % numBlocks !== 0 ? shortLen + 1 : shortLen;
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < (b < numShort ? shortLen : shortLen + 1)) dataBlocks[b].push(bytes[idx++]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < numBlocks; b++) ecBlocks[b].push(bytes[idx++]);
  }

  // RS syndrome check: codeword must vanish at α^0..α^(ecPerBlock-1)
  for (let b = 0; b < numBlocks; b++) {
    const cw = [...dataBlocks[b], ...ecBlocks[b]];
    for (let s = 0; s < ecPerBlock; s++) {
      let syn = 0;
      const alpha = GF_EXP[s];
      for (let k = 0; k < cw.length; k++) {
        syn ^= gmul(cw[k], GF_EXP[(GF_LOG[alpha] * (cw.length - 1 - k)) % 255]);
      }
      expect(syn).toBe(0);
    }
  }

  // Parse byte mode from the concatenated data codewords (V6-L spans 2 blocks)
  const d = dataBlocks.flat();
  let bitPos = 0;
  const readBits = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = d[bitPos >> 3];
      v = (v << 1) | ((byte >> (7 - (bitPos & 7))) & 1);
      bitPos++;
    }
    return v;
  };
  expect(readBits(4)).toBe(0b0100); // byte mode
  const count = readBits(8);
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) out[i] = readBits(8);
  expect(new TextDecoder().decode(out)).toBe(text);
}

describe("qr-svg encoder", () => {
  const cases: Array<[string, string]> = [
    ["empty", ""],
    ["V1", "hello"],
    ["V2", "the quick brown fox jumps over 123"],
    ["V3", "Weekly engineering project update — IoT edge RFID gateway status 2026"],
    ["V4", "pairing token claim flow: desktop mints, mobile claims, session TTL 12h, revoke all"],
    ["V5", "x".repeat(90)],
    ["V6", "y".repeat(130)],
    ["unicode-thai", "สวัสดีครับ"],
  ];

  for (const [name, text] of cases) {
    it(`round-trips ${name} (${text.length} chars)`, () => {
      decodeRoundTrip(text);
    });
  }

  it("throws cleanly above 134 bytes", () => {
    expect(() => encodeQrMatrix("z".repeat(135))).toThrow(/too large/);
  });

  it("draws finders, timing, alignment, dark module", () => {
    const m = encodeQrMatrix("hello");
    const size = m.length;
    expect(size).toBe(21); // V1
    // Finder top-left 7x7
    const finder = [
      [1,1,1,1,1,1,1],
      [1,0,0,0,0,0,1],
      [1,0,1,1,1,0,1],
      [1,0,1,1,1,0,1],
      [1,0,1,1,1,0,1],
      [1,0,0,0,0,0,1],
      [1,1,1,1,1,1,1],
    ];
    for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          expect(m[fr + r][fc + c]).toBe(finder[r][c] === 1);
        }
      }
    }
    // Timing row 6 / col 6 between separators
    for (let i = 8; i < size - 8; i++) {
      expect(m[6][i]).toBe(i % 2 === 0);
      expect(m[i][6]).toBe(i % 2 === 0);
    }
    // Dark module at (4*1+9, 8)
    expect(m[13][8]).toBe(true);
    // Alignment at (size-7, size-7) = (14,14) for V1... V1 has NO alignment pattern!
    // (V1 has no alignment patterns; centers [6,14] would overlap finders)
  });

  it("V2 has exactly one alignment pattern at (18,18)", () => {
    const m = encodeQrMatrix("x".repeat(20));
    const size = m.length;
    expect(size).toBe(25);
    const ac = size - 7; // 18
    const align = [
      [1,1,1,1,1],
      [1,0,0,0,1],
      [1,0,1,0,1],
      [1,0,0,0,1],
      [1,1,1,1,1],
    ];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        expect(m[ac - 2 + r][ac - 2 + c]).toBe(align[r][c] === 1);
      }
    }
  });

  it("renders crisp SVG with quiet zone and single path", () => {
    const svg = generateQrSvg("hello", { size: 128 });
    expect(svg).toContain("viewBox='0 0 29 29'"); // 21 + 2*4
    expect(svg).toContain("width='128' height='128'");
    expect(svg).toContain("shape-rendering='crispEdges'");
    expect(svg).toContain("<rect x='0' y='0' width='29' height='29' fill='#ffffff'/>");
    expect(svg).toContain("fill='#0f172a'");
    const m = encodeQrMatrix("hello");
    let dark = 0;
    for (const row of m) for (const v of row) if (v) dark++;
    const subpaths = svg.split("M").length - 1;
    expect(subpaths).toBe(dark);
    expect(svg).toMatch(/M\d+ \d+h1v1h-1z/);
  });

  it("defaults margin to 4", () => {
    const svg = generateQrSvg("hi");
    expect(svg).toContain("viewBox='0 0 29 29'");
  });
});