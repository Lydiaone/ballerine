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
    --gold: ${lydiaOneLook.gold};
    --gold-gradient: ${lydiaOneLook.goldGradient};
    --gold-shadow: ${lydiaOneLook.goldShadow};
    --ink: ${lydiaOneLook.ink};
    --muted: ${lydiaOneLook.muted};
    --background: ${lydiaOneLook.background};
    --font: ${lydiaOneLook.fontName};
  `;
</script>

<svelte:head>
  <link href={lydiaOneLook.fontLink} rel="stylesheet" />
</svelte:head>

<main class="screen" {style}>
  <img class="logo" src="/lydia-one/logo.png" alt="Lydia One" />
  <h1>{title}</h1>
  <p>{description}</p>
  {#if modules}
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
  {/if}
  {#if note}
    <p class="note">{note}</p>
  {/if}
  {#if linkUrl && linkLabel}
    <a class="link" href={linkUrl} target="_blank" rel="noopener noreferrer">{linkLabel}</a>
  {/if}
  {#if actionLabel}
    <button type="button" class:quiet={quietAction} on:click={() => dispatch('action')}>
      {actionLabel}
    </button>
  {/if}
</main>

<style>
  :global(html, body) {
    height: 100%;
    margin: 0;
  }

  .screen {
    box-sizing: border-box;
    min-height: 100%;
    padding: 48px 24px 32px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    background: var(--background);
    font-family: var(--font), system-ui, sans-serif;
  }

  .logo {
    width: 112px;
    margin-bottom: 32px;
  }

  h1 {
    margin: 0;
    max-width: 420px;
    font-size: 26px;
    font-weight: 800;
    color: var(--ink);
  }

  p {
    margin: 12px 0 0;
    max-width: 380px;
    font-size: 15px;
    line-height: 1.5;
    color: var(--muted);
  }

  .qr {
    width: 232px;
    height: 232px;
    margin-top: 28px;
    border-radius: 16px;
    box-shadow: var(--gold-shadow);
  }

  .note {
    margin-top: 20px;
    font-size: 13px;
  }

  .link {
    margin-top: 16px;
    color: var(--gold);
    font-size: 14px;
    font-weight: 600;
  }

  .link:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }

  button {
    margin-top: 28px;
    padding: 14px 32px;
    border: none;
    border-radius: 14px;
    background: var(--gold-gradient);
    box-shadow: var(--gold-shadow);
    color: #ffffff;
    font: inherit;
    font-size: 16px;
    font-weight: 700;
    cursor: pointer;
  }

  button.quiet {
    margin-top: 16px;
    padding: 8px 12px;
    background: none;
    box-shadow: none;
    color: var(--gold);
    font-size: 14px;
    font-weight: 600;
    text-decoration: underline;
  }

  button:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
</style>
