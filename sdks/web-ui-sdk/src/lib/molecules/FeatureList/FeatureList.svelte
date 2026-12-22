<script lang="ts">
  import { IElement } from '../../contexts/configuration';
  import { T } from '../../contexts/translation';
  import { t } from '../../contexts/translation/hooks';
  import { ICSSProperties, makeStylesFromConfiguration } from '../../services/css-manager';

  // Each item is an element whose props.attributes.src is inline SVG markup for its icon and
  // whose props.context is the translation key of its label in the step's namespace. A second,
  // quieter line is shown when the namespace also has "<key>-description".
  //
  // The items stand side by side, each with its icon above its label. With
  // style['flex-direction'] = 'column' they are stacked as rows instead, icon to the left.
  export let items: IElement[] = [];
  export let configuration: { style?: ICSSProperties } = {};
  export let namespace: string;

  const style = makeStylesFromConfiguration({}, configuration.style);
  const stacked = configuration.style?.['flex-direction'] === 'column';
  const keyOf = (item: IElement) => item.props.context || item.id;
  // t() answers a key the namespace does not have with a text that starts like this.
  const MISSING = 'Missing translation';
  const descriptionOf = (item: IElement) => {
    const text = stacked ? t(namespace, `${keyOf(item)}-description`) : '';

    return text.startsWith(MISSING) ? '' : text;
  };
</script>

<ul {style} class="feature-list" class:stacked>
  {#each items as item (item.id)}
    <li class="feature">
      <span class="icon" aria-hidden="true">{@html item.props.attributes?.src ?? ''}</span>
      <span class="text">
        <span class="label"><T key={keyOf(item)} {namespace} /></span>
        {#if descriptionOf(item)}
          <span class="description">{descriptionOf(item)}</span>
        {/if}
      </span>
    </li>
  {/each}
</ul>

<style>
  .feature-list {
    display: flex;
    justify-content: var(--justify-content, center);
    margin: var(--margin, 0);
    padding: var(--padding, 0);
    background: var(--background);
    border: var(--border);
    border-radius: var(--border-radius);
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
    border-left: 1px solid rgba(0, 0, 0, 0.08);
  }
  .icon {
    display: flex;
    flex-shrink: 0;
  }
  .icon > :global(svg) {
    width: var(--width, 32px);
    height: auto;
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .description {
    font-size: 0.93em;
    font-weight: 400;
    line-height: 1.4;
    opacity: 0.6;
  }

  .stacked {
    flex-direction: column;
  }
  .stacked .feature {
    flex: none;
    flex-direction: row;
    justify-content: flex-start;
    gap: 14px;
    padding: 11px 0;
  }
  .stacked .feature + .feature {
    border-left: none;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
  }
  .stacked .icon {
    padding: 9px;
    border-radius: 12px;
    background: rgba(255, 35, 59, 0.12);
  }
</style>
