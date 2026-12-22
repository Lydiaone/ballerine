<script lang="ts">
  // A full-page message shown outside the step flow: a link that cannot be used, a finished
  // verification, or the "continue on your phone" code.
  import { createEventDispatcher } from 'svelte';
  import { lydiaOneLook } from '../brands/lydia-one';
  import { encodeQr, qrPath } from './qr';

  export let title: string;
  export let description: string;
  /** Text to show as a QR code. */
  export let qrText: string | undefined = undefined;
  export let qrLabel = '';
  /** A quieter line below the code. */
  export let note: string | undefined = undefined;
  /** A page to read, opened in a new tab: an https address only. */
  export let linkUrl: string | undefined = undefined;
  export let linkLabel = '';
  export let actionLabel: string | undefined = undefined;
  /** Draws the action as a text link instead of the main button. */
  export let quietAction = false;

  const QUIET_ZONE = 4;
  const dispatch = createEventDispatcher<{ action: undefined }>();
  const modules = qrText ? encodeQr(qrText) : undefined;
  const qrSize = modules ? modules.length + 2 * QUIET_ZONE : 0;

  const style = `
    --page: ${lydiaOneLook.page};
    --background: ${lydiaOneLook.background};
    --surface: ${lydiaOneLook.surface};
    --line: ${lydiaOneLook.line};
    --line-strong: ${lydiaOneLook.lineStrong};
    --text: ${lydiaOneLook.text};
    --muted: ${lydiaOneLook.muted};
    --red: ${lydiaOneLook.red};
    --red-shadow: ${lydiaOneLook.redShadow};
    --green: ${lydiaOneLook.green};
    --font: ${lydiaOneLook.fontName};
  `;
</script>

<svelte:head>
  <link href={lydiaOneLook.fontLink} rel="stylesheet" />
</svelte:head>

<main class="screen" {style}>
  <img class="logo" src={lydiaOneLook.logo} alt="Lydia One" />
  <section class="card">
    <h1>{title}</h1>
    <p>{description}</p>
    {#if modules}
      <div class="qr-frame">
        <svg
          class="qr"
          role="img"
          aria-label={qrLabel}
          viewBox="0 0 {qrSize} {qrSize}"
          shape-rendering="crispEdges"
        >
          <rect width={qrSize} height={qrSize} fill="#ffffff" />
          <path d={qrPath(modules, QUIET_ZONE)} fill="#000000" />
        </svg>
      </div>
    {/if}
    {#if note}
      <p class="note"><span class="dot" aria-hidden="true" />{note}</p>
    {/if}
    {#if linkUrl && linkLabel}
      <a class="link" href={linkUrl} target="_blank" rel="noopener noreferrer">{linkLabel}</a>
    {/if}
    {#if actionLabel}
      <button type="button" class:quiet={quietAction} on:click={() => dispatch('action')}>
        {actionLabel}
      </button>
    {/if}
  </section>
</main>

<style>
  :global(html, body) {
    height: 100%;
    margin: 0;
  }

  .screen {
    box-sizing: border-box;
    min-height: 100%;
    padding: 40px 20px 32px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    background: var(--background);
    font-family: var(--font), system-ui, sans-serif;
  }

  .logo {
    width: 168px;
    margin-bottom: 36px;
  }

  .card {
    box-sizing: border-box;
    width: 100%;
    max-width: 440px;
    padding: 32px 28px;
    display: flex;
    flex-direction: column;
    align-items: center;
    border: 1px solid var(--line);
    border-radius: 24px;
    background: var(--surface);
  }

  h1 {
    margin: 0;
    font-size: 26px;
    font-weight: 800;
    line-height: 1.2;
    color: var(--text);
  }

  p {
    margin: 12px 0 0;
    max-width: 360px;
    font-size: 15px;
    line-height: 1.5;
    color: var(--muted);
  }

  /* The code stays black on white, with a white margin, so every phone camera reads it. */
  .qr-frame {
    margin-top: 28px;
    padding: 10px;
    border-radius: 20px;
    background: #ffffff;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
  }

  .qr {
    display: block;
    width: 216px;
    height: 216px;
  }

  .note {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 24px;
    font-size: 13px;
    text-align: left;
  }

  .dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--green);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--green) 20%, transparent);
    animation: note-pulse 1.8s ease-in-out infinite;
  }

  .link {
    margin-top: 16px;
    color: var(--text);
    font-size: 14px;
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .link:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }

  button {
    width: 100%;
    margin-top: 28px;
    padding: 16px 24px;
    border: 1px solid transparent;
    border-radius: 16px;
    background: var(--red);
    box-shadow: var(--red-shadow);
    color: #ffffff;
    font: inherit;
    font-size: 16px;
    font-weight: 700;
    cursor: pointer;
  }

  button.quiet {
    margin-top: 20px;
    padding: 13px 20px;
    border-color: var(--line-strong);
    background: var(--surface);
    box-shadow: none;
    color: var(--text);
    font-size: 14px;
  }

  button:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }

  @keyframes note-pulse {
    50% {
      opacity: 0.35;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dot {
      animation: none;
    }
  }
</style>
