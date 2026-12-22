<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { FaceLandmarker } from '@mediapipe/tasks-vision';
  import { IconButton, IconCloseButton } from '../atoms';
  import { configuration } from '../contexts/configuration';
  import { Elements } from '../contexts/configuration/types';
  import { goToNextStep, goToPrevStep } from '../contexts/navigation';
  import { appState, currentStepId, selfieUri } from '../contexts/app-state/stores';
  import { t } from '../contexts/translation/hooks';
  import { getFlowConfig } from '../contexts/flows/hooks';
  import { preloadNextStepByCurrent } from '../services/preload-service';
  import { ActionNames, sendButtonClickEvent, VerificationStatuses } from '../utils/event-service';
  import { getLayoutStyles, getStepConfiguration } from '../ui-packs';
  import {
    advanceLiveness,
    createLivenessState,
    HeadTurn,
    loadFaceLandmarker,
    LivenessState,
    observeFaces,
    overallProgress,
  } from '../services/liveness';

  export let stepId;

  const step = getStepConfiguration($configuration, stepId);
  const flow = getFlowConfig($configuration);
  const style = getLayoutStyles($configuration, step);
  const namespace = step.namespace!;
  const text = (key: string) => t(namespace, key);

  type Status = 'loading' | 'running' | 'success' | 'camera-error' | 'model-error';

  const SUCCESS_DELAY_MS = 1200;
  const RING_RADIUS = 47;
  const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

  let status: Status = 'loading';
  let state: LivenessState = createLivenessState();
  let video: HTMLVideoElement;
  let stream: MediaStream | undefined;
  let landmarker: FaceLandmarker | undefined;
  let frame: number | undefined;
  let lastVideoTime = -1;
  let destroyed = false;

  const stopCamera = () => {
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
  };

  const startCamera = async () => {
    stopCamera();
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
  };

  const capture = () => {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    // The preview is mirrored for the user; the saved selfie keeps the camera's orientation.
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    $selfieUri = canvas.toDataURL('image/jpeg', 0.92);
    status = 'success';
    setTimeout(() => {
      if (!destroyed) goToNextStep(currentStepId, $configuration, $currentStepId);
    }, SUCCESS_DELAY_MS);
  };

  const detect = () => {
    if (destroyed || status !== 'running' || !landmarker) return;

    if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      const now = performance.now();
      const result = landmarker.detectForVideo(video, now);
      state = advanceLiveness(state, observeFaces(result.faceLandmarks, now));
      if (state.phase === 'done') {
        capture();
        return;
      }
    }

    frame = requestAnimationFrame(detect);
  };

  const start = async () => {
    status = 'loading';
    state = createLivenessState();

    const [camera, model] = await Promise.allSettled([
      startCamera(),
      landmarker
        ? Promise.resolve(landmarker)
        : loadFaceLandmarker($configuration.settings?.liveness),
    ]);
    if (destroyed) {
      // The step was left while the camera was starting: onDestroy ran before there was
      // anything to release.
      stopCamera();
      if (model.status === 'fulfilled' && model.value !== landmarker) model.value.close();
      return;
    }

    if (camera.status === 'rejected') {
      console.error('Liveness: camera unavailable', camera.reason);
      status = 'camera-error';
      return;
    }
    if (model.status === 'rejected') {
      console.error('Liveness: face tracking failed to load', model.reason);
      status = 'model-error';
      return;
    }

    landmarker = model.value;
    status = 'running';
    frame = requestAnimationFrame(detect);
  };

  onMount(() => {
    void start();
  });

  onDestroy(() => {
    destroyed = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    stopCamera();
    landmarker?.close();
  });

  preloadNextStepByCurrent($configuration, configuration, $currentStepId);

  const instructionKey = (status: Status, state: LivenessState): string => {
    if (status !== 'running') return status === 'loading' ? 'preparing' : status;
    if (state.phase === 'positioning') return 'position';
    if (state.phase === 'challenge') return `turn-${state.challenges[state.current]}`;
    if (state.phase === 'look-straight') return 'look-straight';
    return 'success';
  };

  const hintKey = (status: Status, state: LivenessState): string | null => {
    if (status !== 'running') return null;
    if (state.hint) return `hint-${state.hint}`;
    if (state.phase === 'look-straight' && state.progress > 0) return 'hold-still';
    return null;
  };

  $: instruction = text(instructionKey(status, state));
  $: hint = hintKey(status, state);
  $: progress = status === 'success' ? 1 : overallProgress(state);
  $: activeTurn =
    status === 'running' && state.phase === 'challenge'
      ? (state.challenges[state.current] as HeadTurn)
      : null;
  $: chips = [
    ...state.challenges.map((turn, index) => ({
      key: turn,
      label: text(`step-${turn}`),
      done: status === 'success' || state.phase === 'look-straight' || index < state.current,
      active: status === 'running' && state.phase === 'challenge' && index === state.current,
    })),
    {
      key: 'selfie',
      label: text('step-selfie'),
      done: status === 'success',
      active: status === 'running' && state.phase === 'look-straight',
    },
  ];
</script>

<div class="liveness" {style}>
  {#each step.elements as element}
    {#if element.type === Elements.IconButton}
      <IconButton
        configuration={element.props}
        on:click={() => goToPrevStep(currentStepId, $configuration, $currentStepId)}
      />
    {/if}
    {#if element.type === Elements.IconCloseButton && flow.showCloseButton}
      <IconCloseButton
        configuration={element.props}
        on:click={() => {
          sendButtonClickEvent(
            ActionNames.CLOSE,
            { status: VerificationStatuses.DATA_COLLECTION },
            $appState,
            true,
          );
        }}
      />
    {/if}
  {/each}

  <header>
    <p class="eyebrow">{text('title')}</p>
    <h1 class="instruction" aria-live="polite">{instruction}</h1>
    <p class="hint" aria-live="polite">{hint ? text(hint) : ''}</p>
  </header>

  <div class="stage" class:success={status === 'success'}>
    <div class="viewport" class:loading={status === 'loading'}>
      <!-- svelte-ignore a11y-media-has-caption -->
      <video bind:this={video} autoplay playsinline muted />

      {#if status === 'running' && state.phase === 'positioning'}
        <div class="guide" />
        <div class="scan" />
      {/if}

      {#if activeTurn}
        <div class="chevrons {activeTurn}" aria-hidden="true">
          {#each [0, 1, 2] as index}
            <svg viewBox="0 0 24 24" style="--i: {index}">
              <path d="M15 5l-7 7 7 7" />
            </svg>
          {/each}
        </div>
      {/if}

      {#if status === 'success'}
        <div class="success-overlay" aria-hidden="true">
          <svg viewBox="0 0 52 52">
            <circle cx="26" cy="26" r="25" />
            <path d="M15 27l7 7 15-16" />
          </svg>
        </div>
      {/if}
    </div>

    <svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
      <circle class="track" cx="50" cy="50" r={RING_RADIUS} />
      <circle
        class="bar"
        cx="50"
        cy="50"
        r={RING_RADIUS}
        stroke-dasharray={RING_LENGTH}
        stroke-dashoffset={RING_LENGTH * (1 - progress)}
      />
    </svg>
  </div>

  {#if status === 'camera-error' || status === 'model-error'}
    <button class="retry" on:click={start}>{text('retry')}</button>
  {:else}
    <ol class="chips" aria-label={text('steps-label')}>
      {#each chips as chip (chip.key)}
        <li class="chip" class:done={chip.done} class:active={chip.active}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {#if chip.done}
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            {:else if chip.key === 'left'}
              <path d="M19 12H6M11 6l-6 6 6 6" />
            {:else if chip.key === 'right'}
              <path d="M5 12h13M13 6l6 6-6 6" />
            {:else}
              <path
                d="M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.5-2h4l1.5 2h2A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z"
              />
              <circle cx="12" cy="12.5" r="3.5" />
            {/if}
          </svg>
          {chip.label}
        </li>
      {/each}
    </ol>
  {/if}

  <p class="tip">{text('tip')}</p>
</div>

<style>
  .liveness {
    --accent: var(--general-colors-primary, #ff233b);
    --accent-soft: color-mix(in srgb, var(--accent) 18%, transparent);
    --done: #34c77b;
    --ink: var(--general-colors-secondary, #f4f6fb);
    --muted: #8a93a6;
    --line: rgba(255, 255, 255, 0.1);
    box-sizing: border-box;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 88px 24px 24px;
    position: var(--position, relative);
    background: var(--background);
    text-align: center;
  }

  header {
    max-width: 320px;
  }
  .eyebrow {
    margin: 0;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .instruction {
    margin: 10px 0 0;
    min-height: 2.5em;
    font-size: 24px;
    font-weight: 800;
    line-height: 1.25;
    color: var(--ink);
  }
  .hint {
    margin: 4px 0 0;
    min-height: 1.4em;
    font-size: 14px;
    color: var(--muted);
  }

  .stage {
    position: relative;
    width: min(76vw, 300px);
    aspect-ratio: 1;
    margin: 18px auto 0;
    flex-shrink: 0;
  }
  .viewport {
    position: absolute;
    inset: 12px;
    overflow: hidden;
    border-radius: 50%;
    background: #10141c;
    box-shadow:
      0 24px 60px rgba(0, 0, 0, 0.55),
      inset 0 0 0 1px rgba(255, 255, 255, 0.12);
  }
  .viewport video {
    width: 100%;
    height: 100%;
    object-fit: cover;
    transform: scaleX(-1);
  }
  .viewport.loading::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(
      110deg,
      transparent 30%,
      rgba(255, 255, 255, 0.18) 50%,
      transparent 70%
    );
    background-size: 250% 100%;
    animation: shimmer 1.4s linear infinite;
  }

  .ring {
    position: absolute;
    inset: 0;
    transform: rotate(-90deg);
    overflow: visible;
    pointer-events: none;
  }
  .ring circle {
    fill: none;
    stroke-width: 2.6;
  }
  .ring .track {
    stroke: var(--line);
  }
  .ring .bar {
    stroke: var(--accent);
    stroke-linecap: round;
    transition:
      stroke-dashoffset 0.25s ease-out,
      stroke 0.3s ease;
    filter: drop-shadow(0 0 4px color-mix(in srgb, var(--accent) 60%, transparent));
  }

  .guide {
    position: absolute;
    inset: 13% 21%;
    border: 2px dashed rgba(255, 255, 255, 0.6);
    border-radius: 50%;
  }
  .scan {
    position: absolute;
    left: 0;
    right: 0;
    height: 30%;
    background: linear-gradient(
      180deg,
      transparent,
      color-mix(in srgb, var(--accent) 30%, transparent)
    );
    border-bottom: 2px solid color-mix(in srgb, var(--accent) 80%, white);
    animation: scan 2.2s ease-in-out infinite;
  }

  .chevrons {
    position: absolute;
    top: 50%;
    display: flex;
    gap: 0;
    transform: translateY(-50%);
  }
  .chevrons.left {
    left: 6%;
  }
  .chevrons.right {
    right: 6%;
  }
  .chevrons.right svg {
    transform: scaleX(-1);
  }
  .chevrons svg {
    width: 26px;
    height: 26px;
    fill: none;
    stroke: #fff;
    stroke-width: 3;
    stroke-linecap: round;
    stroke-linejoin: round;
    filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.45));
    opacity: 0.25;
    animation: chevron 1.2s ease-in-out infinite;
    animation-delay: calc(var(--i) * 0.15s);
  }
  .chevrons.left svg {
    animation-delay: calc((2 - var(--i)) * 0.15s);
  }

  .success-overlay {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: rgba(8, 10, 14, 0.45);
    backdrop-filter: blur(6px);
    animation: fade-in 0.3s ease-out;
  }
  .success-overlay svg {
    width: 84px;
    height: 84px;
    animation: pop 0.45s cubic-bezier(0.2, 1.4, 0.4, 1);
  }
  .success-overlay circle {
    fill: var(--done);
  }
  .success-overlay path {
    fill: none;
    stroke: #06130c;
    stroke-width: 3.5;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-dasharray: 40;
    stroke-dashoffset: 40;
    animation: draw 0.4s 0.2s ease-out forwards;
  }
  .stage.success .ring .bar {
    stroke: var(--done);
    filter: drop-shadow(0 0 6px color-mix(in srgb, var(--done) 70%, transparent));
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
    margin: 24px 0 0;
    padding: 0;
    list-style: none;
  }
  .chip {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.04);
    font-size: 13px;
    font-weight: 600;
    color: var(--muted);
    transition: all 0.25s ease;
  }
  .chip svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .chip.active {
    color: var(--ink);
    border-color: var(--accent);
    box-shadow: 0 0 0 4px var(--accent-soft);
  }
  .chip.done {
    color: var(--done);
    background: color-mix(in srgb, var(--done) 14%, transparent);
    border-color: color-mix(in srgb, var(--done) 40%, transparent);
  }

  .retry {
    margin: 24px 0 0;
    padding: 15px 32px;
    border: none;
    border-radius: 16px;
    background: var(--accent);
    box-shadow: 0 10px 28px color-mix(in srgb, var(--accent) 28%, transparent);
    color: #fff;
    font: inherit;
    font-size: 16px;
    font-weight: 700;
    cursor: pointer;
  }

  .tip {
    margin: auto 0 0;
    padding-top: 20px;
    font-size: 13px;
    line-height: 1.45;
    color: var(--muted);
  }

  @keyframes shimmer {
    from {
      background-position: 150% 0;
    }
    to {
      background-position: -100% 0;
    }
  }
  @keyframes scan {
    0% {
      top: -30%;
    }
    100% {
      top: 100%;
    }
  }
  @keyframes chevron {
    0%,
    100% {
      opacity: 0.25;
    }
    50% {
      opacity: 1;
    }
  }
  @keyframes fade-in {
    from {
      opacity: 0;
    }
  }
  @keyframes pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
  }
  @keyframes draw {
    to {
      stroke-dashoffset: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .scan,
    .viewport.loading::after {
      display: none;
    }
    .chevrons svg {
      animation: none;
      opacity: 1;
    }
    .success-overlay,
    .success-overlay svg {
      animation: none;
    }
    .success-overlay path {
      animation: none;
      stroke-dashoffset: 0;
    }
    .ring .bar,
    .chip {
      transition: none;
    }
  }
</style>
