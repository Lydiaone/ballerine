<script lang="ts">
  import { IElement } from '../../contexts/configuration';
  import { T } from '../../contexts/translation';
  import { ICSSProperties, makeStylesFromConfiguration } from '../../services/css-manager';

  // Each item is an element whose props.attributes.src is inline SVG markup for its icon and
  // whose props.context is the translation key of its label in the step's namespace.
  export let items: IElement[] = [];
  export let configuration: { style?: ICSSProperties } = {};
  export let namespace: string;

  const style = makeStylesFromConfiguration({}, configuration.style);
</script>

<ul {style} class="feature-list">
  {#each items as item (item.id)}
    <li class="feature">
      <span class="icon" aria-hidden="true">{@html item.props.attributes?.src ?? ''}</span>
      <span class="label"><T key={item.props.context || item.id} {namespace} /></span>
    </li>
  {/each}
</ul>

<style>
  .feature-list {
    display: flex;
    justify-content: var(--justify-content, center);
    margin: var(--margin, 0);
    padding: var(--padding, 0);
    list-style: none;
  }
  .feature {
    flex: 1 1 0;
    display: flex;
    flex-direction: var(--flex-direction, column);
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 0 8px;
    font-size: var(--font-size, 13px);
    font-weight: var(--font-weight, 500);
    line-height: var(--line-height, 1.3);
    text-align: var(--text-align, center);
    color: var(--color, inherit);
  }
  .feature + .feature {
    border-left: var(--border, 1px solid rgba(0, 0, 0, 0.08));
  }
  .icon {
    display: flex;
    flex-shrink: 0;
  }
  .icon > :global(svg) {
    width: var(--width, 32px);
    height: auto;
  }
</style>
