// Decides when a document photo is taken automatically: the document must be framed, well lit,
// steady and in focus for a short hold, and the sharpest frame of that hold is the one kept.

export type ScanPhase = 'searching' | 'holding' | 'captured';

export type ScanHint = 'no-document' | 'too-dark' | 'hold-steady' | 'focusing';

export interface FrameMetrics {
  /** Mean brightness, 0-255. */
  brightness: number;
  /** Variance of the Laplacian; higher is sharper. */
  sharpness: number;
  /** Mean absolute difference from the previous frame, 0-255. */
  motion: number;
  /** Number of frame sides (0-4) with a document edge next to them. */
  edgeCount: number;
  /** Timestamp in milliseconds. */
  time: number;
}

export interface ScanState {
  phase: ScanPhase;
  hint: ScanHint | null;
  /** True while a document is seen in the frame, whatever else is wrong. */
  documentDetected: boolean;
  /** Time held steady and in focus so far, in milliseconds. */
  heldMs: number;
  /** Time of the last frame that belonged to the hold, good or forgiven. */
  lastHoldTime: number | null;
  /** Time of the last frame that met every check. */
  lastGoodTime: number | null;
  /** Progress of the hold, from 0 to 1. */
  progress: number;
  /** Sharpness of the best frame of the current hold. */
  bestSharpness: number;
  /** True when the frame just analysed is the sharpest of the current hold and should be kept. */
  isBestFrame: boolean;
  /** Recent sharpness readings with a document in the frame, used to find the focus peak. */
  recent: { time: number; sharpness: number }[];
}

// A hand-held phone trembles, refocuses and loses a document edge now and then. Finding the
// document takes the strict values; keeping it, once found, takes the looser "keep" values, and a
// hold survives a short run of frames that fail even those. Without this the frame turns green,
// one frame fails, and the hold starts again from nothing.
export const SCAN_THRESHOLDS = {
  minBrightness: 45,
  maxMotion: 6,
  maxMotionToKeep: 10,
  minEdges: 3,
  minEdgesToKeep: 2,
  /** Below this the image is blurred whatever the camera. */
  minSharpness: 15,
  /** A frame is in focus when it reaches this fraction of the best recent sharpness. */
  relativeSharpness: 0.8,
  relativeSharpnessToKeep: 0.65,
  peakWindowMs: 2500,
  holdMs: 800,
  /** How long a hold waits through frames that fail; it is paused meanwhile, not advanced. */
  graceMs: 350,
  /** A longer pause between analysed frames (a hidden tab, a stall) restarts the hold. */
  maxFrameGapMs: 400,
} as const;

export const createScanState = (): ScanState => ({
  phase: 'searching',
  hint: 'no-document',
  documentDetected: false,
  heldMs: 0,
  lastHoldTime: null,
  lastGoodTime: null,
  progress: 0,
  bestSharpness: 0,
  isBestFrame: false,
  recent: [],
});

const searching = (
  state: ScanState,
  hint: ScanHint,
  documentDetected: boolean,
  recent: ScanState['recent'],
): ScanState => ({
  ...state,
  phase: 'searching',
  hint,
  documentDetected,
  heldMs: 0,
  lastHoldTime: null,
  lastGoodTime: null,
  progress: 0,
  bestSharpness: 0,
  isBestFrame: false,
  recent,
});

/** What is wrong with a frame, judged strictly or, for a document already found, loosely. */
const problem = (
  frame: FrameMetrics,
  peak: number,
  keeping: boolean,
): Exclude<ScanHint, 'too-dark' | 'no-document'> | null => {
  const t = SCAN_THRESHOLDS;
  if (frame.motion > (keeping ? t.maxMotionToKeep : t.maxMotion)) return 'hold-steady';
  const relative = keeping ? t.relativeSharpnessToKeep : t.relativeSharpness;
  if (frame.sharpness < t.minSharpness || frame.sharpness < peak * relative) return 'focusing';
  return null;
};

export const advanceScan = (state: ScanState, frame: FrameMetrics): ScanState => {
  const t = SCAN_THRESHOLDS;
  if (state.phase === 'captured') return state;

  const isHolding =
    state.phase === 'holding' &&
    state.lastHoldTime !== null &&
    frame.time - state.lastHoldTime <= t.maxFrameGapMs;
  // A failing frame keeps the hold, paused, if the last good one is recent enough.
  const forgive = (hint: ScanHint, recent: ScanState['recent']): ScanState | undefined =>
    isHolding && state.lastGoodTime !== null && frame.time - state.lastGoodTime <= t.graceMs
      ? { ...state, hint, documentDetected: true, lastHoldTime: frame.time, isBestFrame: false, recent }
      : undefined;

  if (frame.brightness < t.minBrightness) {
    return forgive('too-dark', state.recent) ?? searching(state, 'too-dark', false, []);
  }
  if (frame.edgeCount < (isHolding ? t.minEdgesToKeep : t.minEdges)) {
    // A document already seen that lost one edge stays marked as seen (no flicker), but a hold
    // starts only with the document fully framed.
    const stillSeen = state.documentDetected && frame.edgeCount >= t.minEdgesToKeep;
    return (
      forgive('no-document', state.recent) ??
      searching(state, 'no-document', stillSeen, stillSeen ? state.recent : [])
    );
  }

  const recent = [
    ...state.recent.filter(reading => frame.time - reading.time <= t.peakWindowMs),
    { time: frame.time, sharpness: frame.sharpness },
  ];
  const peak = Math.max(...recent.map(reading => reading.sharpness));
  const hint = problem(frame, peak, isHolding);
  if (hint) return forgive(hint, recent) ?? searching(state, hint, true, recent);

  // Only time between two good frames counts as held.
  const wasGood = isHolding && state.lastGoodTime === state.lastHoldTime;
  const heldMs = isHolding
    ? state.heldMs + (wasGood ? frame.time - (state.lastHoldTime as number) : 0)
    : 0;
  const previousBest = isHolding ? state.bestSharpness : 0;
  const progress = Math.min(1, heldMs / t.holdMs);
  const isBestFrame = frame.sharpness > previousBest;

  return {
    phase: progress >= 1 ? 'captured' : 'holding',
    hint: null,
    documentDetected: true,
    heldMs,
    lastHoldTime: frame.time,
    lastGoodTime: frame.time,
    progress,
    bestSharpness: isBestFrame ? frame.sharpness : previousBest,
    isBestFrame,
    recent,
  };
};
