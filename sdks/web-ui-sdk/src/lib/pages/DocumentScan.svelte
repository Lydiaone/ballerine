<script lang="ts">
  // Document photo with automatic capture, used for both the front and the back side steps.
  // The camera feed is analysed in the browser; the photo is taken once the document is framed,
  // steady and in focus, keeping the sharpest frame. A manual shutter is always available.
  import { onDestroy, onMount } from 'svelte';
  import { IconButton, IconCloseButton } from '../atoms';
  import { getOverlayDocumentType } from '../atoms/Overlay/utils';
  import { configuration } from '../contexts/configuration';
  import { Elements, IAppConfigurationUI, Steps } from '../contexts/configuration/types';
  import { goToNextStep, goToPrevStep } from '../contexts/navigation';
  import { appState, IDocument } from '../contexts/app-state';
  import { currentStepId, documents, selectedDocumentInfo } from '../contexts/app-state/stores';
  import { t } from '../contexts/translation/hooks';
  import { getFlowConfig } from '../contexts/flows/hooks';
  import { preloadNextStepByCurrent } from '../services/preload-service';
  import { ActionNames, sendButtonClickEvent, VerificationStatuses } from '../utils/event-service';
  import { getLayoutStyles, getStepConfiguration, uiPack } from '../ui-packs';
  import { getDocumentType } from '../utils/documents-utils';
  import { addDocument, updateDocument } from '../utils/photo-utils';
  import {
    advanceScan,
    countDocumentEdges,
    createScanState,
    GrayImage,
    hasEdge,
    meanBrightness,
    motion,
    SCAN_THRESHOLDS,
    SIDES,
    ScanState,
    sharpness,
    toGray,
  } from '../services/document-scanner';

  export let stepId;

  const step = getStepConfiguration($configuration, stepId);
  const flow = getFlowConfig($configuration);
  const style = getLayoutStyles($configuration, step);
  const isBackSide = step.name === Steps.DocumentScanBack;

  const documentType = getDocumentType(step, $selectedDocumentInfo);
  const documentKind = $selectedDocumentInfo?.kind;
  const title = t(
    `${isBackSide ? 'document-photo-back' : 'document-photo'}.${documentKind || documentType}`,
    'title',
  );
  const text = (key: string) => t('document-scanner', key);

  // Width / height of the frame the document should fill.
  const ASPECTS = { card: 1.586, passport: 1.42, a4: 0.707, selfie: 1.586 };
  const shape = documentType ? getOverlayDocumentType(documentType) : 'card';
  const aspect = ASPECTS[shape];

  const ANALYSIS_INTERVAL_MS = 110;
  const EDGE_IMAGE_WIDTH = 160;
  const SHARPNESS_IMAGE_WIDTH = 960;
  const CAPTURED_DELAY_MS = 900;
  const JPEG_QUALITY = 0.95;

  // Live measurements for tuning the thresholds: in development with ?scan-debug in the URL, and in
  // a build made with VITE_SCAN_DEBUG=true (the local rehearsal only, never staging or production).
  const showMeasurements = import.meta.env.DEV
    ? new URLSearchParams(window.location.search).has('scan-debug')
    : import.meta.env.VITE_SCAN_DEBUG === 'true';
  let measurements = '';

  type Status = 'loading' | 'scanning' | 'captured' | 'camera-error';

  let status: Status = 'loading';
  let scan: ScanState = createScanState();
  let capturedUri = '';
  let video: HTMLVideoElement;
  let stream: MediaStream | undefined;
  let frame: number | undefined;
  let lastAnalysis = 0;
  let previousEdgeImage: GrayImage | undefined;
  let destroyed = false;
  let stageWidth = 0;
  let stageHeight = 0;

  // The frame being analysed and the sharpest frame of the current hold, at camera resolution.
  let frameCanvas = document.createElement('canvas');
  let bestCanvas = document.createElement('canvas');
  const edgeCanvas = document.createElement('canvas');
  const sharpnessCanvas = document.createElement('canvas');

  $: {
    if (!documentType) goToPrevStep(currentStepId, $configuration, $currentStepId);
  }

  const stopCamera = () => {
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
  };

  const startCamera = async () => {
    stopCamera();
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    });

    // Ask for continuous autofocus where the camera exposes it (mostly phones).
    const [track] = stream.getVideoTracks();
    const focusModes = (track.getCapabilities?.() as { focusMode?: string[] } | undefined)
      ?.focusMode;
    if (focusModes?.includes('continuous')) {
      await track
        .applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
        .catch(() => undefined);
    }

    video.srcObject = stream;
    await video.play();
  };

  /** Draws the part of the camera frame that is visible in the viewport, at camera resolution. */
  const drawVisibleFrame = (canvas: HTMLCanvasElement) => {
    const { videoWidth, videoHeight } = video;
    const width = Math.round(Math.min(videoWidth, videoHeight * aspect));
    const height = Math.round(Math.min(videoHeight, videoWidth / aspect));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas
      .getContext('2d')
      ?.drawImage(
        video,
        (videoWidth - width) / 2,
        (videoHeight - height) / 2,
        width,
        height,
        0,
        0,
        width,
        height,
      );
  };

  const grayFrom = (target: HTMLCanvasElement, width: number): GrayImage | undefined => {
    const height = Math.round(width / aspect);
    if (target.width !== width) target.width = width;
    if (target.height !== height) target.height = height;
    const context = target.getContext('2d', { willReadFrequently: true });
    if (!context) return undefined;
    context.drawImage(frameCanvas, 0, 0, width, height);
    return toGray(context.getImageData(0, 0, width, height).data, width, height);
  };

  const saveAndContinue = (base64: string) => {
    if (!documentType) return;

    if (isBackSide) {
      const existing = $documents.find(
        d => (d.kind && d.kind === documentKind) || d.type === documentType,
      );
      if (!existing) return goToPrevStep(currentStepId, $configuration, $currentStepId);
      $documents = updateDocument(existing, base64, $documents);
    } else {
      const newDocument: IDocument = {
        type: documentType,
        pages: [],
        metadata: {},
        kind: documentKind,
      };
      $documents = addDocument(
        documentType,
        base64,
        $configuration,
        // addDocument does not read this argument.
        $uiPack as unknown as IAppConfigurationUI,
        $documents,
        newDocument,
      );
    }
    goToNextStep(currentStepId, $configuration, $currentStepId);
  };

  const finish = (canvas: HTMLCanvasElement) => {
    if (status !== 'scanning') return;
    capturedUri = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    status = 'captured';
    if (frame !== undefined) cancelAnimationFrame(frame);
    stopCamera();
    setTimeout(() => {
      if (!destroyed) saveAndContinue(capturedUri);
    }, CAPTURED_DELAY_MS);
  };

  const analyse = (now: number) => {
    drawVisibleFrame(frameCanvas);

    const edgeImage = grayFrom(edgeCanvas, EDGE_IMAGE_WIDTH);
    if (!edgeImage) return;
    const edgeCount = countDocumentEdges(edgeImage);
    const frameMotion = previousEdgeImage ? motion(previousEdgeImage, edgeImage) : 255;
    previousEdgeImage = edgeImage;

    // Sharpness needs more pixels than the other checks, so measure it only when it is used.
    let frameSharpness = 0;
    if (edgeCount >= SCAN_THRESHOLDS.minEdgesToKeep) {
      const sharpnessImage = grayFrom(
        sharpnessCanvas,
        Math.min(frameCanvas.width, SHARPNESS_IMAGE_WIDTH),
      );
      frameSharpness = sharpnessImage ? sharpness(sharpnessImage) : 0;
    }

    const brightness = meanBrightness(edgeImage);
    scan = advanceScan(scan, {
      brightness,
      sharpness: frameSharpness,
      motion: frameMotion,
      edgeCount,
      time: now,
    });

    if (showMeasurements) {
      const peak = Math.max(0, ...scan.recent.map(reading => reading.sharpness));
      const sides = SIDES.filter(side => hasEdge(edgeImage, side))
        .map(side => side[0].toUpperCase())
        .join('');
      measurements =
        `${video.videoWidth}x${video.videoHeight} · edges ${edgeCount} ${sides || '-'}` +
        ` · motion ${frameMotion.toFixed(1)} · sharp ${frameSharpness.toFixed(0)}/${peak.toFixed(0)}` +
        ` · light ${brightness.toFixed(0)} · ${scan.phase} ${scan.hint ?? ''}`;
    }

    if (scan.isBestFrame) [frameCanvas, bestCanvas] = [bestCanvas, frameCanvas];
    if (scan.phase === 'captured') finish(bestCanvas);
  };

  const loop = (now: number) => {
    if (destroyed || status !== 'scanning') return;
    if (
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      now - lastAnalysis >= ANALYSIS_INTERVAL_MS
    ) {
      lastAnalysis = now;
      analyse(now);
    }
    if (status === 'scanning') frame = requestAnimationFrame(loop);
  };

  const start = async () => {
    status = 'loading';
    scan = createScanState();
    previousEdgeImage = undefined;
    try {
      await startCamera();
    } catch (error) {
      console.error('Document scan: camera unavailable', error);
      if (!destroyed) status = 'camera-error';
      return;
    }
    if (destroyed) return stopCamera();
    status = 'scanning';
    frame = requestAnimationFrame(loop);
  };

  const captureManually = () => {
    if (status !== 'scanning' || video.videoWidth === 0) return;
    drawVisibleFrame(frameCanvas);
    finish(frameCanvas);
  };

  onMount(() => {
    void start();
  });

  onDestroy(() => {
    destroyed = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    stopCamera();
  });

  preloadNextStepByCurrent($configuration, configuration, $currentStepId);

  const instructionKey = (status: Status, scan: ScanState): string => {
    if (status === 'loading') return 'preparing';
    if (status === 'camera-error') return 'camera-error';
    if (status === 'captured') return 'captured';
    return scan.hint ?? 'holding';
  };

  $: instruction = text(instructionKey(status, scan));
  $: isCaptured = status === 'captured';
  $: isDetected = isCaptured || (status === 'scanning' && scan.documentDetected);
  $: progress = isCaptured ? 1 : status === 'scanning' ? scan.progress : 0;
  $: checks = [
    { key: 'framed', met: isDetected },
    { key: 'steady', met: isCaptured || (isDetected && scan.hint !== 'hold-steady') },
    { key: 'sharp', met: isCaptured || (status === 'scanning' && scan.phase === 'holding') },
  ];

  const FRAME_RADIUS = 22;
  const STROKE = 3;
</script>

<div class="scan-page" {style}>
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
    <p class="scan-eyebrow">{title}</p>
    <h1 class="scan-instruction" aria-live="polite">{instruction}</h1>
  </header>

  <div
    class="scan-stage {shape}"
    class:detected={isDetected}
    style="--aspect: {aspect}"
    bind:clientWidth={stageWidth}
    bind:clientHeight={stageHeight}
  >
    <div class="scan-viewport" class:is-loading={status === 'loading'}>
      <!-- svelte-ignore a11y-media-has-caption -->
      <video bind:this={video} autoplay playsinline muted />

      {#if isCaptured}
        <img class="scan-shot" src={capturedUri} alt="" />
        <div class="scan-flash" />
        <div class="scan-check" aria-hidden="true">
          <svg viewBox="0 0 52 52">
            <circle cx="26" cy="26" r="25" />
            <path d="M15 27l7 7 15-16" />
          </svg>
        </div>
      {:else if status === 'scanning'}
        <div class="scan-corners" aria-hidden="true">
          <span /><span /><span /><span />
        </div>
        {#if !scan.documentDetected}
          <div class="scan-line" />
        {/if}
      {/if}
    </div>

    {#if stageWidth > 0}
      <svg class="scan-progress" width={stageWidth} height={stageHeight} aria-hidden="true">
        <rect
          x={STROKE / 2}
          y={STROKE / 2}
          width={stageWidth - STROKE}
          height={stageHeight - STROKE}
          rx={FRAME_RADIUS}
          pathLength="100"
          stroke-dasharray="100"
          stroke-dashoffset={100 * (1 - progress)}
        />
      </svg>
    {/if}
  </div>

  {#if status === 'camera-error'}
    <button class="scan-button primary" on:click={start}>{text('retry')}</button>
  {:else}
    <ul class="scan-checks" aria-label={text('checks-label')}>
      {#each checks as check (check.key)}
        <li class="scan-check-item" class:met={check.met}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {#if check.met}
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            {:else}
              <circle cx="12" cy="12" r="3" />
            {/if}
          </svg>
          {text(`check-${check.key}`)}
        </li>
      {/each}
    </ul>

    <button class="scan-button" on:click={captureManually} disabled={status !== 'scanning'}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.5-2h4l1.5 2h2A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z"
        />
        <circle cx="12" cy="12.5" r="3.5" />
      </svg>
      {text('manual')}
    </button>
  {/if}

  <p class="scan-tip">{text('tip')}</p>
  {#if showMeasurements}
    <p class="scan-measurements">{measurements}</p>
  {/if}
</div>

<style>
  .scan-page {
    --accent: var(--general-colors-primary, #ff233b);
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
  .scan-eyebrow {
    margin: 0;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--accent);
  }
  .scan-instruction {
    margin: 10px 0 0;
    min-height: 2.5em;
    font-size: 24px;
    font-weight: 800;
    line-height: 1.25;
    color: var(--ink);
  }

  .scan-stage {
    position: relative;
    width: min(100%, 380px);
    aspect-ratio: var(--aspect);
    margin: 18px auto 0;
    flex-shrink: 0;
  }
  .scan-stage.a4 {
    width: min(70%, 270px);
  }
  .scan-viewport {
    position: absolute;
    inset: 9px;
    overflow: hidden;
    border-radius: 14px;
    background: #10141c;
    box-shadow:
      0 24px 60px rgba(0, 0, 0, 0.55),
      inset 0 0 0 1px rgba(255, 255, 255, 0.12);
  }
  .scan-viewport video,
  .scan-shot {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .scan-viewport.is-loading::after {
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
    animation: scan-shimmer 1.4s linear infinite;
  }

  .scan-progress {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: visible;
  }
  .scan-progress rect {
    fill: none;
    stroke: var(--done);
    stroke-width: 3;
    stroke-linecap: round;
    transition: stroke-dashoffset 0.15s linear;
    filter: drop-shadow(0 0 4px color-mix(in srgb, var(--done) 60%, transparent));
  }

  .scan-corners span {
    position: absolute;
    width: 26px;
    height: 26px;
    border: 3px solid rgba(255, 255, 255, 0.85);
    filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.4));
    transition: border-color 0.2s ease;
  }
  .scan-stage.detected .scan-corners span {
    border-color: color-mix(in srgb, var(--done) 80%, white);
  }
  .scan-corners span:nth-child(1) {
    top: 7%;
    left: 5%;
    border-right: none;
    border-bottom: none;
    border-top-left-radius: 10px;
  }
  .scan-corners span:nth-child(2) {
    top: 7%;
    right: 5%;
    border-left: none;
    border-bottom: none;
    border-top-right-radius: 10px;
  }
  .scan-corners span:nth-child(3) {
    bottom: 7%;
    left: 5%;
    border-right: none;
    border-top: none;
    border-bottom-left-radius: 10px;
  }
  .scan-corners span:nth-child(4) {
    bottom: 7%;
    right: 5%;
    border-left: none;
    border-top: none;
    border-bottom-right-radius: 10px;
  }

  .scan-line {
    position: absolute;
    left: 0;
    right: 0;
    height: 30%;
    background: linear-gradient(
      180deg,
      transparent,
      color-mix(in srgb, var(--accent) 28%, transparent)
    );
    border-bottom: 2px solid color-mix(in srgb, var(--accent) 80%, white);
    animation: scan-sweep 2.2s ease-in-out infinite;
  }

  .scan-flash {
    position: absolute;
    inset: 0;
    background: #fff;
    opacity: 0;
    animation: scan-flash 0.35s ease-out;
  }
  .scan-check {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: rgba(8, 10, 14, 0.35);
    animation: scan-fade-in 0.3s ease-out;
  }
  .scan-check svg {
    width: 64px;
    height: 64px;
    animation: scan-pop 0.45s cubic-bezier(0.2, 1.4, 0.4, 1);
  }
  .scan-check circle {
    fill: var(--done);
  }
  .scan-check path {
    fill: none;
    stroke: #06130c;
    stroke-width: 3.5;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-dasharray: 40;
    stroke-dashoffset: 40;
    animation: scan-draw 0.4s 0.2s ease-out forwards;
  }

  .scan-checks {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin: 22px 0 0;
    padding: 0;
    list-style: none;
  }
  .scan-check-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.04);
    font-size: 13px;
    font-weight: 600;
    color: var(--muted);
    transition: all 0.2s ease;
  }
  .scan-check-item svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .scan-check-item.met {
    color: var(--done);
    background: color-mix(in srgb, var(--done) 14%, transparent);
    border-color: color-mix(in srgb, var(--done) 40%, transparent);
  }

  .scan-button {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin: 18px 0 0;
    padding: 13px 22px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.04);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .scan-button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .scan-button svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .scan-button.primary {
    padding: 15px 32px;
    border-color: transparent;
    border-radius: 16px;
    background: var(--accent);
    box-shadow: 0 10px 28px color-mix(in srgb, var(--accent) 28%, transparent);
    color: #fff;
    font-size: 16px;
    font-weight: 700;
  }

  .scan-tip {
    margin: auto 0 0;
    padding-top: 18px;
    font-size: 13px;
    line-height: 1.45;
    color: var(--muted);
  }

  .scan-measurements {
    margin: 8px 0 0;
    font-family: monospace;
    font-size: 12px;
    color: var(--ink);
  }

  @keyframes scan-shimmer {
    from {
      background-position: 150% 0;
    }
    to {
      background-position: -100% 0;
    }
  }
  @keyframes scan-sweep {
    0% {
      top: -30%;
    }
    100% {
      top: 100%;
    }
  }
  @keyframes scan-flash {
    from {
      opacity: 0.9;
    }
  }
  @keyframes scan-fade-in {
    from {
      opacity: 0;
    }
  }
  @keyframes scan-pop {
    from {
      transform: scale(0.4);
      opacity: 0;
    }
  }
  @keyframes scan-draw {
    to {
      stroke-dashoffset: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .scan-line,
    .scan-flash,
    .scan-viewport.is-loading::after {
      display: none;
    }
    .scan-check,
    .scan-check svg {
      animation: none;
    }
    .scan-check path {
      animation: none;
      stroke-dashoffset: 0;
    }
    .scan-progress rect,
    .scan-check-item,
    .scan-corners span {
      transition: none;
    }
  }
</style>
