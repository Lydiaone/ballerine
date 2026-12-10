<script lang="ts">
  import {
    configuration as globalConfiguration,
    IElementProps,
    IAttributes,
  } from '../../contexts/configuration';
  import { ICSSProperties } from '../../services/css-manager';
  import { getComponentStyles } from '../../ui-packs';

  export let configuration: IElementProps;
  const styleProps = configuration.style as ICSSProperties;
  const attributes = configuration.attributes as IAttributes;
  const style = getComponentStyles($globalConfiguration.components?.image || {}, styleProps);
  // Preloading inlines SVG files as markup; raster images keep their URL.
  const isInlineSvg = (attributes.src ?? '').trim().startsWith('<');
</script>

<div {style} height={attributes.height} width={attributes.width} class="container">
  {#if isInlineSvg}
    {@html attributes.src}
  {:else}
    <img src={attributes.src} alt={attributes.alt} />
  {/if}
</div>

<style>
  .container {
    margin: var(--margin);
    position: var(--position);
    display: var(--display);
    align-items: var(--align-items);
    justify-content: var(--justify-content);
    top: var(--top);
    bottom: var(--bottom);
    right: var(--right);
    left: var(--left);
    flex-grow: var(--flex-grow, 0);
    text-align: center;
  }
  .container > :global(svg) {
    max-width: 100%;
    width: var(--width);
  }
  .container > img {
    max-width: 100%;
    width: var(--width);
    height: auto;
  }
</style>
