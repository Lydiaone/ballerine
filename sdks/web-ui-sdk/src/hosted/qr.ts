// QR code encoder for the "continue on your phone" screen. Byte mode, error correction level M,
// versions 1 to 9, which is enough for a verification link (up to 180 bytes).

/** Rows of modules; true is a dark module. */
export type QrMatrix = boolean[][];

const MAX_VERSION = 9;
// Indexed by version. Level M values from ISO/IEC 18004, table 9.
const TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292];
const EC_CODEWORDS_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22];
const BLOCK_COUNT = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5];
const ALIGNMENT_CENTRES = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
];
const BYTE_MODE = 0b0100;
const MODE_BITS = 4;
const COUNT_BITS = 8; // Byte mode, versions 1 to 9.

const dataCodewordCount = (version: number) =>
  TOTAL_CODEWORDS[version] - EC_CODEWORDS_PER_BLOCK[version] * BLOCK_COUNT[version];

/** The most bytes of text a QR code of this encoder can hold. */
export const QR_MAX_BYTES = dataCodewordCount(MAX_VERSION) - 2;

// Reed-Solomon arithmetic over GF(2^8) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1.
const multiply = (x: number, y: number) => {
  let product = 0;

  for (let bit = 7; bit >= 0; bit--) {
    product = (product << 1) ^ ((product >>> 7) * 0x11d);
    product ^= ((y >>> bit) & 1) * x;
  }

  return product;
};

const errorCorrectionDivisor = (degree: number) => {
  const divisor: number[] = new Array<number>(degree).fill(0);
  divisor[degree - 1] = 1;
  let root = 1;

  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      divisor[j] = multiply(divisor[j], root);

      if (j + 1 < degree) divisor[j] ^= divisor[j + 1];
    }

    root = multiply(root, 2);
  }

  return divisor;
};

const errorCorrectionCodewords = (data: number[], divisor: number[]) => {
  const remainder: number[] = divisor.map(() => 0);

  for (const byte of data) {
    const factor = byte ^ (remainder.shift() as number);
    remainder.push(0);
    divisor.forEach((coefficient, i) => {
      remainder[i] ^= multiply(coefficient, factor);
    });
  }

  return remainder;
};

const pickVersion = (byteCount: number) => {
  for (let version = 1; version <= MAX_VERSION; version++) {
    if (byteCount <= dataCodewordCount(version) - 2) return version;
  }

  throw new Error(`Text of ${byteCount} bytes is too long for a QR code (max ${QR_MAX_BYTES}).`);
};

const dataCodewords = (bytes: Uint8Array, version: number) => {
  const capacityBits = dataCodewordCount(version) * 8;
  const bits: number[] = [];
  const append = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit--) bits.push((value >>> bit) & 1);
  };

  append(BYTE_MODE, MODE_BITS);
  append(bytes.length, COUNT_BITS);
  bytes.forEach(byte => append(byte, 8));
  append(0, Math.min(4, capacityBits - bits.length)); // Terminator.
  append(0, (8 - (bits.length % 8)) % 8);

  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) append(pad, 8);

  const codewords: number[] = [];

  for (let i = 0; i < bits.length; i += 8) {
    codewords.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
  }

  return codewords;
};

// Splits the data into blocks, adds error correction to each, and interleaves them.
const withErrorCorrection = (data: number[], version: number) => {
  const blockCount = BLOCK_COUNT[version];
  const ecLength = EC_CODEWORDS_PER_BLOCK[version];
  const total = TOTAL_CODEWORDS[version];
  const shortBlockCount = blockCount - (total % blockCount);
  const shortDataLength = Math.floor(total / blockCount) - ecLength;
  const divisor = errorCorrectionDivisor(ecLength);
  const blocks: { data: number[]; ec: number[] }[] = [];
  let offset = 0;

  for (let i = 0; i < blockCount; i++) {
    const length = shortDataLength + (i < shortBlockCount ? 0 : 1);
    const blockData = data.slice(offset, offset + length);

    offset += length;
    blocks.push({ data: blockData, ec: errorCorrectionCodewords(blockData, divisor) });
  }

  const result: number[] = [];

  for (let i = 0; i <= shortDataLength; i++) {
    blocks.forEach(block => {
      if (i < block.data.length) result.push(block.data[i]);
    });
  }

  for (let i = 0; i < ecLength; i++) {
    blocks.forEach(block => result.push(block.ec[i]));
  }

  return result;
};

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  x => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

const FINDER_LIKE = [
  [true, false, true, true, true, false, true, false, false, false, false],
  [false, false, false, false, true, false, true, true, true, false, true],
];

// The standard's score for how hard a masked symbol is to scan; lower is better.
const penalty = (modules: QrMatrix) => {
  const size = modules.length;
  const lines = [
    ...modules,
    ...modules.map((_row, x) => modules.map(row => row[x])), // Columns.
  ];
  let score = 0;

  lines.forEach(line => {
    let run = 1;

    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) {
        run++;
      } else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }

    for (let i = 0; i + 11 <= size; i++) {
      if (FINDER_LIKE.some(pattern => pattern.every((dark, j) => line[i + j] === dark))) {
        score += 40;
      }
    }
  });

  let dark = 0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y][x]) dark++;

      if (
        x + 1 < size &&
        y + 1 < size &&
        modules[y][x] === modules[y][x + 1] &&
        modules[y][x] === modules[y + 1][x] &&
        modules[y][x] === modules[y + 1][x + 1]
      ) {
        score += 3;
      }
    }
  }

  const total = size * size;

  return score + (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
};

/** Encodes text as a QR code. Throws if the text is longer than {@link QR_MAX_BYTES} bytes. */
export const encodeQr = (text: string): QrMatrix => {
  const bytes = new TextEncoder().encode(text);
  const version = pickVersion(bytes.length);
  const size = 17 + 4 * version;
  const modules: QrMatrix = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  // Modules that belong to a fixed pattern and never carry data.
  const reserved: QrMatrix = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );

  const setFunction = (x: number, y: number, dark: boolean) => {
    modules[y][x] = dark;
    reserved[y][x] = true;
  };

  const drawFinder = (centreX: number, centreY: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = centreX + dx;
        const y = centreY + dy;
        const distance = Math.max(Math.abs(dx), Math.abs(dy));

        if (x >= 0 && x < size && y >= 0 && y < size) {
          setFunction(x, y, distance !== 2 && distance !== 4);
        }
      }
    }
  };

  const drawFormat = (mask: number) => {
    // Error correction level M is 00, so the five data bits are just the mask number.
    let remainder = mask;

    for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);

    const bits = ((mask << 10) | remainder) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;

    for (let i = 0; i <= 5; i++) setFunction(8, i, bit(i));
    setFunction(8, 7, bit(6));
    setFunction(8, 8, bit(7));
    setFunction(7, 8, bit(8));
    for (let i = 9; i < 15; i++) setFunction(14 - i, 8, bit(i));

    for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, bit(i));
    setFunction(8, size - 8, true);
  };

  const drawVersion = () => {
    if (version < 7) return;

    let remainder = version;

    for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);

    const bits = (version << 12) | remainder;

    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);

      setFunction(a, b, dark);
      setFunction(b, a, dark);
    }
  };

  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }

  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  const centres = ALIGNMENT_CENTRES[version];
  const last = centres.length - 1;

  centres.forEach((centreY, i) => {
    centres.forEach((centreX, j) => {
      // The three corners with finder patterns have no alignment pattern.
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;

      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunction(centreX + dx, centreY + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });

  drawFormat(0); // Reserves the format modules; the real bits are drawn once the mask is chosen.
  drawVersion();

  // Data runs in two-module-wide columns from the bottom right, alternating up and down.
  const codewords = withErrorCorrection(dataCodewords(bytes, version), version);
  let bitIndex = 0;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip the vertical timing pattern.

    for (let step = 0; step < size; step++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - step : step;

        if (!reserved[y][x] && bitIndex < codewords.length * 8) {
          modules[y][x] = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
      }
    }
  }

  const applyMask = (mask: number) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!reserved[y][x] && MASKS[mask](x, y)) modules[y][x] = !modules[y][x];
      }
    }
  };

  let bestMask = 0;
  let bestPenalty = Infinity;

  for (let mask = 0; mask < MASKS.length; mask++) {
    applyMask(mask);
    drawFormat(mask);

    const score = penalty(modules);

    if (score < bestPenalty) {
      bestMask = mask;
      bestPenalty = score;
    }

    applyMask(mask); // Applying a mask twice removes it.
  }

  applyMask(bestMask);
  drawFormat(bestMask);

  return modules;
};

/** An SVG path that draws the dark modules, one unit per module, inset by the quiet zone. */
export const qrPath = (modules: QrMatrix, quietZone = 4) =>
  modules
    .flatMap((row, y) =>
      row.map((dark, x) => (dark ? `M${x + quietZone} ${y + quietZone}h1v1h-1z` : '')),
    )
    .join('');
