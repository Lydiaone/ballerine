import { describe, expect, it } from 'vitest';
import {
  advanceLiveness,
  createChallenges,
  createLivenessState,
  FaceObservation,
  Landmark,
  LivenessState,
  observeFaces,
  overallProgress,
  yawFromLandmarks,
} from './liveness';

// A face with the cheeks at x=0.4 and x=0.6 and the nose tip at noseX, in the raw camera image.
const face = (noseX: number, { scale = 1, shiftX = 0 } = {}): Landmark[] => {
  const landmarks: Landmark[] = Array.from({ length: 468 }, () => ({ x: 0.5 + shiftX, y: 0.5 }));
  const at = (x: number) => 0.5 + (x - 0.5) * scale + shiftX;
  landmarks[1] = { x: at(noseX), y: 0.5 };
  landmarks[234] = { x: at(0.4), y: 0.5 };
  landmarks[454] = { x: at(0.6), y: 0.5 };
  landmarks[10] = { x: at(0.5), y: 0.5 - 0.15 * scale };
  landmarks[152] = { x: at(0.5), y: 0.5 + 0.15 * scale };
  return landmarks;
};

const seen = (
  yaw: number,
  time: number,
  overrides: Partial<FaceObservation> = {},
): FaceObservation => ({
  faceCount: 1,
  yaw,
  faceSize: 0.4,
  offset: 0,
  time,
  ...overrides,
});

const run = (state: LivenessState, observations: FaceObservation[]) =>
  observations.reduce(advanceLiveness, state);

// Hold a yaw for `ms` milliseconds starting at `from`, sampled every 50 ms.
const holdYaw = (yaw: number, from: number, ms: number) =>
  Array.from({ length: Math.floor(ms / 50) + 1 }, (_, i) => seen(yaw, from + i * 50));

describe('yawFromLandmarks', () => {
  it('is zero when the nose is centred between the cheeks', () => {
    expect(yawFromLandmarks(face(0.5))).toBeCloseTo(0);
  });

  it('is positive when the nose moves towards the image right (user turned left)', () => {
    expect(yawFromLandmarks(face(0.56))).toBeCloseTo(0.6);
  });

  it('is negative when the nose moves towards the image left (user turned right)', () => {
    expect(yawFromLandmarks(face(0.44))).toBeCloseTo(-0.6);
  });

  it('does not depend on which cheek landmark is on which side', () => {
    const swapped = face(0.56);
    [swapped[234], swapped[454]] = [swapped[454], swapped[234]];
    expect(yawFromLandmarks(swapped)).toBeCloseTo(0.6);
  });

  it('is clamped when the nose passes the far cheek', () => {
    expect(yawFromLandmarks(face(0.7))).toBe(1);
  });
});

describe('observeFaces', () => {
  it('reports face count without measurements for zero or several faces', () => {
    expect(observeFaces([], 0)).toMatchObject({ faceCount: 0, faceSize: 0 });
    expect(observeFaces([face(0.5), face(0.5)], 0)).toMatchObject({ faceCount: 2 });
  });

  it('measures size and offset of a single face', () => {
    const observation = observeFaces([face(0.5, { scale: 2, shiftX: 0.1 })], 5);
    expect(observation.faceCount).toBe(1);
    expect(observation.faceSize).toBeCloseTo(0.4);
    expect(observation.offset).toBeCloseTo(0.1);
    expect(observation.time).toBe(5);
  });
});

describe('createChallenges', () => {
  it('returns both turns in an order chosen by the random source', () => {
    expect(createChallenges(() => 0.1)).toEqual(['left', 'right']);
    expect(createChallenges(() => 0.9)).toEqual(['right', 'left']);
  });
});

describe('advanceLiveness', () => {
  const start = () => createLivenessState(['left', 'right']);

  it('starts the challenges once a centred face looks straight long enough', () => {
    let state = run(start(), holdYaw(0, 0, 200));
    expect(state.phase).toBe('positioning');
    state = run(state, holdYaw(0, 250, 300));
    expect(state.phase).toBe('challenge');
    expect(state.current).toBe(0);
  });

  it('asks the user to fix framing problems before starting', () => {
    expect(advanceLiveness(start(), seen(0, 0, { faceCount: 0 })).hint).toBe('no-face');
    expect(advanceLiveness(start(), seen(0, 0, { faceCount: 2 })).hint).toBe('many-faces');
    expect(advanceLiveness(start(), seen(0, 0, { faceSize: 0.1 })).hint).toBe('move-closer');
    expect(advanceLiveness(start(), seen(0, 0, { faceSize: 0.9 })).hint).toBe('move-back');
    expect(advanceLiveness(start(), seen(0, 0, { offset: 0.3 })).hint).toBe('center');
  });

  it('completes only when the requested direction is held', () => {
    let state = run(start(), holdYaw(0, 0, 450));
    expect(state.phase).toBe('challenge');

    // Turning the wrong way (right) does not complete the 'left' challenge.
    state = run(state, holdYaw(-0.5, 500, 500));
    expect(state.current).toBe(0);
    expect(state.progress).toBe(0);

    // A partial left turn shows progress without completing.
    state = advanceLiveness(state, seen(0.15, 1100));
    expect(state.progress).toBeCloseTo(0.5);
    expect(state.current).toBe(0);

    // Holding a full left turn completes it; then the right turn completes the challenges.
    state = run(state, holdYaw(0.4, 1200, 300));
    expect(state.current).toBe(1);
    state = run(state, holdYaw(-0.4, 1600, 300));
    expect(state.phase).toBe('look-straight');
  });

  it('captures after looking straight, and restarts the hold if the face is lost', () => {
    let state = run(start(), [
      ...holdYaw(0, 0, 450),
      ...holdYaw(0.4, 500, 300),
      ...holdYaw(-0.4, 900, 300),
    ]);
    expect(state.phase).toBe('look-straight');

    state = run(state, holdYaw(0, 1300, 500));
    expect(state.phase).toBe('look-straight');
    state = advanceLiveness(state, seen(0, 1850, { faceCount: 0 }));
    expect(state.hint).toBe('no-face');
    expect(state.holdStart).toBeNull();

    state = run(state, holdYaw(0, 1900, 750));
    expect(state.phase).toBe('done');
    expect(overallProgress(state)).toBe(1);
  });

  it('reports overall progress across the challenges', () => {
    let state = run(start(), holdYaw(0, 0, 450));
    expect(overallProgress(state)).toBe(0);
    state = run(state, holdYaw(0.4, 500, 300));
    expect(overallProgress(state)).toBeCloseTo(1 / 3);
  });
});
