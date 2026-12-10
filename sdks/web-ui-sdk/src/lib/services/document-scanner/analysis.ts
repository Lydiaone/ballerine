// Image measurements for document auto-capture. Pure functions over grayscale pixel buffers, so
// they can be unit tested with synthetic images.

export interface GrayImage {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

export type Side = 'top' | 'bottom' | 'left' | 'right';

export const SIDES: Side[] = ['top', 'bottom', 'left', 'right'];

export const ANALYSIS_THRESHOLDS = {
  /** Minimum brightness step (0-255) across two pixels to count as an edge point. */
  edgeGradient: 14,
  /** A document edge is looked for between these depths from the frame border (fractions). */
  bandStart: 0.02,
  bandEnd: 0.24,
  /** Part of each side that is scanned: the middle, away from rounded corners and fingers. */
  spanStart: 0.15,
  spanEnd: 0.85,
  /** Fraction of scanned positions that must lie on one straight line. */
  minLineCoverage: 0.55,
  /** Maximum slope of that line, about 12 degrees of tilt. */
  maxSlope: 0.21,
} as const;

/** Converts RGBA pixels (as returned by canvas getImageData) to grayscale. */
export const toGray = (rgba: Uint8ClampedArray, width: number, height: number): GrayImage => {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) {
    data[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  }
  return { data, width, height };
};

export const meanBrightness = ({ data }: GrayImage): number => {
  if (data.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i];
  return sum / data.length;
};

/** Sharpness as the variance of the Laplacian: blurred images have little fine detail. */
export const sharpness = ({ data, width, height }: GrayImage): number => {
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  let sumOfSquares = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      const laplacian = 4 * data[i] - data[i - 1] - data[i + 1] - data[i - width] - data[i + width];
      sum += laplacian;
      sumOfSquares += laplacian * laplacian;
    }
  }
  const count = (width - 2) * (height - 2);
  const mean = sum / count;
  return sumOfSquares / count - mean * mean;
};

/** Mean absolute brightness difference between two frames of the same size. */
export const motion = (previous: GrayImage, current: GrayImage): number => {
  const a = previous.data;
  const b = current.data;
  if (a.length === 0 || a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * Looks for one straight, roughly frame-aligned edge near one side of the image, which is where
 * a document's border is when the document fills the frame.
 */
export const hasEdge = (image: GrayImage, side: Side): boolean => {
  const t = ANALYSIS_THRESHOLDS;
  const { data, width, height } = image;
  const isHorizontal = side === 'top' || side === 'bottom';
  // "along" runs along the side, "depth" runs from the frame border towards the centre.
  const alongSize = isHorizontal ? width : height;
  const depthSize = isHorizontal ? height : width;
  const fromFarBorder = side === 'bottom' || side === 'right';

  const pixel = (along: number, depth: number) => {
    const d = fromFarBorder ? depthSize - 1 - depth : depth;
    return isHorizontal ? data[d * width + along] : data[along * width + d];
  };

  const depthStart = Math.max(1, Math.round(depthSize * t.bandStart));
  const depthEnd = Math.min(depthSize - 2, Math.round(depthSize * t.bandEnd));
  const alongStart = Math.round(alongSize * t.spanStart);
  const alongEnd = Math.round(alongSize * t.spanEnd);
  const positions = alongEnd - alongStart;
  if (positions < 8 || depthEnd <= depthStart) return false;

  // The strongest brightness step in the band at each position along the side.
  const points: { along: number; depth: number }[] = [];
  for (let along = alongStart; along < alongEnd; along++) {
    let best = 0;
    let bestDepth = -1;
    for (let depth = depthStart; depth <= depthEnd; depth++) {
      const gradient = Math.abs(pixel(along, depth + 1) - pixel(along, depth - 1));
      if (gradient > best) {
        best = gradient;
        bestDepth = depth;
      }
    }
    if (best >= t.edgeGradient) points.push({ along, depth: bestDepth });
  }
  if (points.length < positions * t.minLineCoverage) return false;

  // Robust line fit (Theil-Sen style): the median slope between points half the set apart.
  const half = points.length >> 1;
  const slopes: number[] = [];
  for (let i = 0; i + half < points.length; i++) {
    const a = points[i];
    const b = points[i + half];
    slopes.push((b.depth - a.depth) / (b.along - a.along));
  }
  const slope = median(slopes);
  if (Math.abs(slope) > t.maxSlope) return false;
  const intercept = median(points.map(p => p.depth - slope * p.along));

  const tolerance = Math.max(1.5, depthSize * 0.02);
  const onLine = points.filter(
    p => Math.abs(p.depth - (intercept + slope * p.along)) <= tolerance,
  ).length;

  return onLine >= positions * t.minLineCoverage;
};

/** Number of frame sides (0-4) that have a document edge next to them. */
export const countDocumentEdges = (image: GrayImage): number =>
  SIDES.filter(side => hasEdge(image, side)).length;
