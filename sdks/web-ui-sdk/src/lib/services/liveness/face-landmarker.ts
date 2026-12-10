import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

export interface LivenessAssetPaths {
  /** URL of MediaPipe's face_landmarker.task model. */
  modelAssetPath?: string;
  /** Base URL of the @mediapipe/tasks-vision "wasm" folder. */
  wasmBasePath?: string;
}

// Served by the demo dev server (see vite.dev.config.ts). Apps embedding the SDK host both
// themselves and set settings.liveness.
export const DEFAULT_LIVENESS_ASSETS: Required<LivenessAssetPaths> = {
  modelAssetPath: '/liveness/face_landmarker.task',
  wasmBasePath: '/mediapipe/wasm',
};

const create = async (paths: Required<LivenessAssetPaths>, delegate: 'GPU' | 'CPU') => {
  const fileset = await FilesetResolver.forVisionTasks(paths.wasmBasePath);
  return FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: paths.modelAssetPath, delegate },
    runningMode: 'VIDEO',
    numFaces: 2, // Two, so a second face can be reported rather than ignored.
  });
};

/** Loads the face landmarker, preferring the GPU and falling back to the CPU. */
export const loadFaceLandmarker = async (paths: LivenessAssetPaths = {}) => {
  const resolved = { ...DEFAULT_LIVENESS_ASSETS, ...paths };
  try {
    return await create(resolved, 'GPU');
  } catch (gpuError) {
    console.warn('Liveness: GPU face tracking unavailable, using the CPU.', gpuError);
    return create(resolved, 'CPU');
  }
};
