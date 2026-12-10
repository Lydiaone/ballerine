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
  holdStart: number | null;
  /** Time of the last frame that counted towards the hold. */
  lastHoldTime: number | null;
  /** Progress of the hold, from 0 to 1. */
  progress: number;
  /** Sharpness of the best frame of the current hold. */
  bestSharpness: number;
  /** True when the frame just analysed is the sharpest of the current hold and should be kept. */
  isBestFrame: boolean;
  /** Recent sharpness readings with a document in the frame, used to find the focus peak. */
  recent: { time: number; sharpness: number }[];
}

export const SCAN_THRESHOLDS = {
  minBrightness: 45,
  maxMotion: 6,
  minEdges: 3,
  /** Below this the image is blurred whatever the camera. */
  minSharpness: 15,
  /** A frame is in focus when it reaches this fraction of the best recent sharpness. */
  relativeSharpness: 0.8,
  peakWindowMs: 2500,
  holdMs: 800,
  /** A longer pause between analysed frames (a hidden tab, a stall) restarts the hold. */
  maxFrameGapMs: 400,
} as const;

export const createScanState = (): ScanState => ({
  phase: 'searching',
  hint: 'no-document',
  documentDetected: false,
  holdStart: null,
  lastHoldTime: null,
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
  holdStart: null,
  lastHoldTime: null,
  progress: 0,
  bestSharpness: 0,
  isBestFrame: false,
  recent,
});

export const advanceScan = (state: ScanState, frame: FrameMetrics): ScanState => {
  const t = SCAN_THRESHOLDS;
  if (state.phase === 'captured') return state;

  if (frame.brightness < t.minBrightness) return searching(state, 'too-dark', false, []);
  if (frame.edgeCount < t.minEdges) return searching(state, 'no-document', false, []);

  const recent = [
    ...state.recent.filter(reading => frame.time - reading.time <= t.peakWindowMs),
    { time: frame.time, sharpness: frame.sharpness },
  ];

  if (frame.motion > t.maxMotion) return searching(state, 'hold-steady', true, recent);

  const peak = Math.max(...recent.map(reading => reading.sharpness));
  const inFocus =
    frame.sharpness >= t.minSharpness && frame.sharpness >= peak * t.relativeSharpness;
  if (!inFocus) return searching(state, 'focusing', true, recent);

  const isContinuing =
    state.holdStart !== null &&
    state.lastHoldTime !== null &&
    frame.time - state.lastHoldTime <= t.maxFrameGapMs;
  const holdStart = isContinuing ? (state.holdStart as number) : frame.time;
  const previousBest = isContinuing ? state.bestSharpness : 0;
  const progress = Math.min(1, (frame.time - holdStart) / t.holdMs);
  const isBestFrame = frame.sharpness > previousBest;

  return {
    phase: progress >= 1 ? 'captured' : 'holding',
    hint: null,
    documentDetected: true,
    holdStart,
    lastHoldTime: frame.time,
    progress,
    bestSharpness: isBestFrame ? frame.sharpness : previousBest,
    isBestFrame,
    recent,
  };
};
