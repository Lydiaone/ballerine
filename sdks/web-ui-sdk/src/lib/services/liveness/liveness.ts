// Liveness challenge logic: turns face landmarks into observations and advances a small state
// machine (position the face, perform head turns in a random order, look straight, done).
// Pure functions only, so they can be unit tested without a camera.

export type HeadTurn = 'left' | 'right';

export type LivenessPhase = 'positioning' | 'challenge' | 'look-straight' | 'done';

export type LivenessHint = 'no-face' | 'many-faces' | 'move-closer' | 'move-back' | 'center';

export interface Landmark {
  x: number;
  y: number;
}

export interface FaceObservation {
  faceCount: number;
  /** Head yaw from -1 to 1. Positive means the user turned their head to their own left. */
  yaw: number;
  /** Face width as a fraction of the frame width. */
  faceSize: number;
  /** Distance of the face centre from the frame centre, as a fraction of the frame size. */
  offset: number;
  /** Timestamp in milliseconds. */
  time: number;
}

export interface LivenessState {
  phase: LivenessPhase;
  challenges: HeadTurn[];
  /** Index of the current challenge while in the 'challenge' phase. */
  current: number;
  /** When the condition for the current target started holding, or null. */
  holdStart: number | null;
  hint: LivenessHint | null;
  /** Progress towards the current target, from 0 to 1. */
  progress: number;
}

export const LIVENESS_THRESHOLDS = {
  /** Yaw needed to count as a head turn. */
  turn: 0.3,
  /** Maximum yaw that counts as looking straight. */
  straight: 0.1,
  /** Maximum yaw while positioning the face before the challenges. */
  positioningYaw: 0.2,
  minFaceSize: 0.2,
  maxFaceSize: 0.8,
  maxOffset: 0.18,
  positionHoldMs: 400,
  turnHoldMs: 250,
  straightHoldMs: 700,
} as const;

// MediaPipe face mesh indices: nose tip and the two cheek contour points.
const NOSE_TIP = 1;
const CHEEK_A = 234;
const CHEEK_B = 454;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Estimates head yaw from where the nose tip sits between the cheeks in the raw (unmirrored)
 * camera image. When users turn to their own left, the nose moves towards the image's right edge.
 */
export const yawFromLandmarks = (landmarks: Landmark[]): number => {
  const nose = landmarks[NOSE_TIP];
  const cheekA = landmarks[CHEEK_A];
  const cheekB = landmarks[CHEEK_B];
  if (!nose || !cheekA || !cheekB) return 0;

  const imageLeft = Math.min(cheekA.x, cheekB.x);
  const imageRight = Math.max(cheekA.x, cheekB.x);
  const width = imageRight - imageLeft;
  if (width <= 0) return 0;

  const toImageLeft = nose.x - imageLeft;
  const toImageRight = imageRight - nose.x;

  return clamp((toImageLeft - toImageRight) / width, -1, 1);
};

export const observeFaces = (faces: Landmark[][], time: number): FaceObservation => {
  const face = faces[0];
  if (faces.length !== 1 || !face || face.length === 0) {
    return { faceCount: faces.length, yaw: 0, faceSize: 0, offset: 0, time };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { x, y } of face) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  return {
    faceCount: 1,
    yaw: yawFromLandmarks(face),
    faceSize: maxX - minX,
    offset: Math.hypot(centerX - 0.5, centerY - 0.5),
    time,
  };
};

export const createChallenges = (random: () => number = Math.random): HeadTurn[] =>
  random() < 0.5 ? ['left', 'right'] : ['right', 'left'];

export const createLivenessState = (
  challenges: HeadTurn[] = createChallenges(),
): LivenessState => ({
  phase: 'positioning',
  challenges,
  current: 0,
  holdStart: null,
  hint: null,
  progress: 0,
});

/** Problems with the face's presence or framing, if any. Head turns skip the framing checks. */
const getHint = (observation: FaceObservation, checkFraming: boolean): LivenessHint | null => {
  const t = LIVENESS_THRESHOLDS;
  if (observation.faceCount === 0) return 'no-face';
  if (observation.faceCount > 1) return 'many-faces';
  if (!checkFraming) return null;
  if (observation.faceSize < t.minFaceSize) return 'move-closer';
  if (observation.faceSize > t.maxFaceSize) return 'move-back';
  if (observation.offset > t.maxOffset) return 'center';
  return null;
};

/** Tracks how long a condition has held and returns the next hold start and hold fraction. */
const hold = (
  state: LivenessState,
  isHolding: boolean,
  time: number,
  holdMs: number,
): { holdStart: number | null; held: number } => {
  if (!isHolding) return { holdStart: null, held: 0 };
  const holdStart = state.holdStart ?? time;
  return { holdStart, held: clamp((time - holdStart) / holdMs, 0, 1) };
};

export const advanceLiveness = (
  state: LivenessState,
  observation: FaceObservation,
): LivenessState => {
  const t = LIVENESS_THRESHOLDS;
  if (state.phase === 'done') return state;

  const hint = getHint(observation, state.phase !== 'challenge');
  if (hint) {
    return { ...state, hint, holdStart: null, progress: 0 };
  }

  if (state.phase === 'positioning') {
    const isHolding = Math.abs(observation.yaw) < t.positioningYaw;
    const { holdStart, held } = hold(state, isHolding, observation.time, t.positionHoldMs);
    if (held >= 1) {
      return { ...state, phase: 'challenge', current: 0, holdStart: null, hint: null, progress: 0 };
    }
    return { ...state, holdStart, hint: null, progress: held };
  }

  if (state.phase === 'challenge') {
    const turn = state.challenges[state.current];
    const towardsTarget = turn === 'left' ? observation.yaw : -observation.yaw;
    const progress = clamp(towardsTarget / t.turn, 0, 1);
    const { holdStart, held } = hold(state, progress >= 1, observation.time, t.turnHoldMs);
    if (held >= 1) {
      const next = state.current + 1;
      if (next >= state.challenges.length) {
        return {
          ...state,
          phase: 'look-straight',
          current: next,
          holdStart: null,
          hint: null,
          progress: 0,
        };
      }
      return { ...state, current: next, holdStart: null, hint: null, progress: 0 };
    }
    return { ...state, holdStart, hint: null, progress };
  }

  // look-straight
  const isHolding = Math.abs(observation.yaw) < t.straight;
  const { holdStart, held } = hold(state, isHolding, observation.time, t.straightHoldMs);
  if (held >= 1) {
    return { ...state, phase: 'done', holdStart: null, hint: null, progress: 1 };
  }
  return { ...state, holdStart, hint: null, progress: held };
};

/** Overall progress from 0 to 1 across all challenges and the final straight look. */
export const overallProgress = (state: LivenessState): number => {
  const segments = state.challenges.length + 1;
  if (state.phase === 'done') return 1;
  if (state.phase === 'positioning') return 0;
  const completed = state.phase === 'look-straight' ? state.challenges.length : state.current;
  return clamp((completed + state.progress) / segments, 0, 1);
};
