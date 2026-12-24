import { describe, expect, it } from 'vitest';
import {
  countDocumentEdges,
  GrayImage,
  hasEdge,
  meanBrightness,
  motion,
  sharpness,
  toGray,
} from './analysis';
import { advanceScan, createScanState, FrameMetrics, ScanState } from './scanner';

const WIDTH = 160;
const HEIGHT = 100;

const image = (
  fill: (x: number, y: number) => number,
  width = WIDTH,
  height = HEIGHT,
): GrayImage => {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data[y * width + x] = fill(x, y);
  }
  return { data, width, height };
};

// Deterministic pseudo-random numbers in [0, 1).
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

// A light card on a dark background; the card's edges sit `inset` (fraction) inside the frame.
// `tilt` shears the top and bottom edges, as when the card is slightly rotated.
const card = ({ inset = 0.1, tilt = 0, background = 40, face = 200, hide = '' } = {}) =>
  image((x, y) => {
    const shift = tilt * (x - WIDTH / 2);
    const top = HEIGHT * inset + shift;
    const bottom = HEIGHT * (1 - inset) + shift;
    const left = WIDTH * inset;
    const right = WIDTH * (1 - inset);
    const inside =
      (hide.includes('top') || y >= top) &&
      (hide.includes('bottom') || y <= bottom) &&
      (hide.includes('left') || x >= left) &&
      (hide.includes('right') || x <= right);
    return inside ? face : background;
  });

const boxBlur = (source: GrayImage, radius: number): GrayImage =>
  image((x, y) => {
    let sum = 0;
    let count = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const px = x + dx;
        const py = y + dy;
        if (px < 0 || py < 0 || px >= source.width || py >= source.height) continue;
        sum += source.data[py * source.width + px];
        count++;
      }
    }
    return sum / count;
  });

describe('toGray and meanBrightness', () => {
  it('converts RGBA to luminance', () => {
    const rgba = new Uint8ClampedArray([
      255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255,
    ]);
    const gray = toGray(rgba, 2, 2);
    expect(Array.from(gray.data)).toEqual([255, 0, 76, 149]);
    expect(meanBrightness(gray)).toBeCloseTo(120);
  });
});

describe('document edge detection', () => {
  it('finds all four edges of a card that fills the frame', () => {
    expect(countDocumentEdges(card())).toBe(4);
  });

  it('works for a dark card on a light background', () => {
    expect(countDocumentEdges(card({ background: 210, face: 60 }))).toBe(4);
  });

  it('tolerates a slightly tilted card', () => {
    expect(countDocumentEdges(card({ tilt: 0.06 }))).toBe(4);
  });

  it('rejects a strongly tilted edge', () => {
    expect(hasEdge(card({ tilt: 0.4, inset: 0.13 }), 'top')).toBe(false);
  });

  it('finds no edges in an empty or uniformly noisy frame', () => {
    expect(countDocumentEdges(image(() => 128))).toBe(0);
    const random = seeded(7);
    expect(countDocumentEdges(image(() => 60 + random() * 140))).toBe(0);
  });

  it('counts only the sides that are visible', () => {
    const partly = card({ hide: 'right' });
    expect(hasEdge(partly, 'right')).toBe(false);
    expect(countDocumentEdges(partly)).toBe(3);
  });

  it('ignores a card that is too far away to fill the frame', () => {
    expect(countDocumentEdges(card({ inset: 0.35 }))).toBe(0);
  });

  it('ignores a low-contrast edge', () => {
    expect(countDocumentEdges(card({ background: 100, face: 108 }))).toBe(0);
  });
});

describe('sharpness and motion', () => {
  // Fine stripes, like printed text.
  const text = image((x, y) => (((x >> 1) + (y >> 2)) % 2 ? 220 : 40));

  it('scores a sharp image far above the same image blurred', () => {
    const sharp = sharpness(text);
    expect(sharp).toBeGreaterThan(sharpness(boxBlur(text, 1)) * 2);
    expect(sharpness(boxBlur(text, 1))).toBeGreaterThan(sharpness(boxBlur(text, 3)));
  });

  it('scores a flat image as zero', () => {
    expect(sharpness(image(() => 128))).toBe(0);
  });

  it('measures the difference between frames', () => {
    const shifted = image((x, y) => text.data[y * WIDTH + Math.max(0, x - 2)]);
    expect(motion(text, text)).toBe(0);
    expect(motion(text, shifted)).toBeGreaterThan(50);
  });
});

describe('advanceScan', () => {
  const good = (time: number, overrides: Partial<FrameMetrics> = {}): FrameMetrics => ({
    brightness: 130,
    sharpness: 100,
    motion: 1,
    edgeCount: 4,
    time,
    ...overrides,
  });

  const run = (state: ScanState, frames: FrameMetrics[]) => frames.reduce(advanceScan, state);
  const every100ms = (from: number, count: number, overrides: Partial<FrameMetrics> = {}) =>
    Array.from({ length: count }, (_, i) => good(from + i * 100, overrides));

  it('explains what is wrong while searching', () => {
    const state = createScanState();
    expect(advanceScan(state, good(0, { brightness: 20 })).hint).toBe('too-dark');
    expect(advanceScan(state, good(0, { edgeCount: 2 })).hint).toBe('no-document');
    expect(advanceScan(state, good(0, { motion: 20 })).hint).toBe('hold-steady');
    expect(advanceScan(state, good(0, { sharpness: 5 })).hint).toBe('focusing');
  });

  it('reports whether a document is in the frame', () => {
    const state = createScanState();
    expect(advanceScan(state, good(0, { edgeCount: 1 })).documentDetected).toBe(false);
    expect(advanceScan(state, good(0, { motion: 20 })).documentDetected).toBe(true);
  });

  it('captures after a steady, sharp hold', () => {
    let state = run(createScanState(), every100ms(0, 8));
    expect(state.phase).toBe('holding');
    expect(state.progress).toBeCloseTo(0.875);
    state = advanceScan(state, good(800));
    expect(state.phase).toBe('captured');
  });

  it('restarts the hold when the document keeps moving', () => {
    let state = run(createScanState(), every100ms(0, 6));
    state = run(state, every100ms(600, 4, { motion: 30 }));
    expect(state.phase).toBe('searching');
    expect(state.progress).toBe(0);
    state = run(state, every100ms(1000, 8));
    expect(state.phase).toBe('holding');
    expect(advanceScan(state, good(1800)).phase).toBe('captured');
  });

  it('waits through a short shake, a lost edge or a focus dip, without counting it', () => {
    let state = run(createScanState(), every100ms(0, 4));
    expect(state.progress).toBeCloseTo(0.375);
    for (const [time, glitch] of [
      [400, { motion: 30 }],
      [500, { edgeCount: 1 }],
      [600, { sharpness: 20 }],
    ] as const) {
      state = advanceScan(state, good(time, glitch));
      expect(state.phase).toBe('holding');
      expect(state.documentDetected).toBe(true);
      expect(state.isBestFrame).toBe(false);
      expect(state.progress).toBeCloseTo(0.375);
      state = advanceScan(state, good(time + 50));
    }
    // Only time between two good frames counts: still the 300 ms from before the glitches.
    expect(state.progress).toBeCloseTo(0.375);
    expect(state.hint).toBeNull();
    state = run(state, every100ms(750, 4));
    expect(state.phase).toBe('holding');
    expect(advanceScan(state, good(1150)).phase).toBe('captured');
  });

  it('keeps a hold looser than it starts one', () => {
    let state = run(createScanState(), every100ms(0, 3));
    // Enough to keep the hold, not to start one.
    const loose = { motion: 8, edgeCount: 2, sharpness: 70 };
    state = run(state, every100ms(300, 6, loose));
    expect(state.phase).toBe('captured');
    const fresh = advanceScan(createScanState(), good(0, loose));
    expect(fresh.phase).toBe('searching');
  });

  it('starts a hold only with the document framed, but does not flicker when an edge is lost', () => {
    let state = advanceScan(createScanState(), good(0, { motion: 20 }));
    expect(state.documentDetected).toBe(true);
    state = advanceScan(state, good(100, { motion: 20, edgeCount: 2 }));
    expect(state.documentDetected).toBe(true);
    state = advanceScan(state, good(200, { edgeCount: 2 }));
    expect(state.phase).toBe('searching');
    expect(state.hint).toBe('no-document');
    expect(state.documentDetected).toBe(true);
    expect(advanceScan(createScanState(), good(0, { edgeCount: 2 })).documentDetected).toBe(false);
  });

  it('waits for focus to settle instead of capturing a soft frame', () => {
    // Focus sweeps up to 200; frames well below that recent peak are not accepted.
    let state = run(createScanState(), [good(0, { sharpness: 60 }), good(100, { sharpness: 200 })]);
    state = advanceScan(state, good(200, { sharpness: 120 }));
    expect(state.hint).toBe('focusing');
    state = advanceScan(state, good(300, { sharpness: 190 }));
    expect(state.phase).toBe('holding');
  });

  it('forgets an old focus peak', () => {
    let state = advanceScan(createScanState(), good(0, { sharpness: 300 }));
    state = advanceScan(state, good(3000, { sharpness: 100 }));
    expect(state.phase).toBe('holding');
    expect(state.hint).toBeNull();
  });

  it('does not count a pause between frames as time held steady', () => {
    let state = run(createScanState(), every100ms(0, 5));
    expect(state.progress).toBeCloseTo(0.5);
    // The next frame arrives two seconds later, for example after the tab was hidden.
    state = advanceScan(state, good(2400, { sharpness: 80 }));
    expect(state.phase).toBe('holding');
    expect(state.progress).toBe(0);
    expect(state.isBestFrame).toBe(true);
    expect(state.bestSharpness).toBe(80);
  });

  it('flags only the sharpest frame of the hold as the one to keep', () => {
    let state = advanceScan(createScanState(), good(0, { sharpness: 100 }));
    expect(state.isBestFrame).toBe(true);
    state = advanceScan(state, good(100, { sharpness: 95 }));
    expect(state.isBestFrame).toBe(false);
    state = advanceScan(state, good(200, { sharpness: 110 }));
    expect(state.isBestFrame).toBe(true);
    expect(state.bestSharpness).toBe(110);
  });

  it('does not reuse the best frame of an interrupted hold', () => {
    let state = advanceScan(createScanState(), good(0, { sharpness: 100 }));
    state = run(state, every100ms(100, 4, { edgeCount: 0 }));
    expect(state.phase).toBe('searching');
    state = advanceScan(state, good(500, { sharpness: 90 }));
    expect(state.isBestFrame).toBe(true);
    expect(state.bestSharpness).toBe(90);
  });
});
