// Design preview of the verification page, for development only (preview.html; the build does not
// include it). It shows any screen without a backend:
//
//   /preview.html                 the index of screens
//   /preview.html?step=<step id>  one step of the flow, with a drawn sample where a photo belongs
//   /preview.html?screen=<name>   one of the page's own screens (handoff, submitted, expired, ...)
//   add &modal=1 to see a step in the desktop frame
//
// Nothing here is sent anywhere. The upload step has nothing to reach, so it shows its error
// message after a moment.
import { flows } from '../main';
import { currentStepId, DocumentKind, DocumentType } from '../lib/contexts/app-state';
import { documents, selectedDocumentInfo, selfieUri } from '../lib/contexts/app-state/stores';
import { Steps } from '../lib/contexts/configuration';
import { t } from '../lib/contexts/translation/hooks';
import { FLOW_NAME, getFlowOptions } from './flow';
import { buildLink } from './link';
import LinkScreen from './LinkScreen.svelte';

const TEXTS = 'link';
const NOTICES = ['submitted', 'invalid', 'expired', 'unreachable', 'upload-failed'];
const RETRY_NOTICES = ['unreachable', 'upload-failed'];
// Made up, in the shape of a real token.
const SAMPLE_TOKEN = 'sample-token-for-the-design-preview';

// A drawn card that stands in for a photo of a document.
const sampleDocument = (label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="856" height="540" viewBox="0 0 856 540"><rect width="856" height="540" rx="36" fill="#d9dde6"/><rect x="56" y="150" width="220" height="270" rx="16" fill="#b4bccb"/><rect x="320" y="160" width="420" height="30" rx="8" fill="#b4bccb"/><rect x="320" y="220" width="320" height="30" rx="8" fill="#b4bccb"/><rect x="320" y="280" width="380" height="30" rx="8" fill="#b4bccb"/><text x="56" y="96" font-family="sans-serif" font-size="44" font-weight="700" fill="#5b657a">${label}</text></svg>`,
  )}`;

const params = new URLSearchParams(window.location.search);
const stepId = params.get('step');
const screenName = params.get('screen');

const showIndex = (stepIds: string[]) => {
  const list = document.createElement('ul');

  list.style.cssText = 'font: 15px/2 system-ui, sans-serif; padding: 24px 40px;';

  const add = (label: string, query: string) => {
    const item = document.createElement('li');
    const link = document.createElement('a');

    link.href = `?${query}`;
    link.textContent = label;
    item.append(link);
    list.append(item);
  };

  stepIds.forEach(id => {
    add(`step: ${id}`, `step=${id}`);
    add(`step: ${id} (desktop frame)`, `step=${id}&modal=1`);
  });
  ['handoff', ...NOTICES].forEach(name => add(`screen: ${name}`, `screen=${name}`));
  document.body.append(list);
};

const showScreen = (name: string) => {
  if (name === 'handoff') {
    new LinkScreen({
      target: document.body,
      props: {
        title: t(TEXTS, 'handoff-title'),
        description: t(TEXTS, 'handoff-description'),
        qrText: buildLink(window.location.href, SAMPLE_TOKEN),
        qrLabel: t(TEXTS, 'handoff-qr-label'),
        note: t(TEXTS, 'handoff-waiting'),
        actionLabel: t(TEXTS, 'handoff-stay'),
        quietAction: true,
      },
    });

    return;
  }

  new LinkScreen({
    target: document.body,
    props: {
      title: t(TEXTS, `${name}-title`),
      description: t(TEXTS, `${name}-description`),
      actionLabel: RETRY_NOTICES.includes(name) ? t(TEXTS, 'retry') : undefined,
    },
  });
};

const showStep = (id: string) => {
  // What the earlier steps would have left behind.
  selectedDocumentInfo.set({
    type: DocumentType.ID_CARD,
    kind: DocumentKind.ID_CARD,
    backSide: true,
    variant: 'regular',
    orderIndex: 10,
  } as never);
  documents.set([
    {
      type: DocumentType.ID_CARD,
      metadata: {},
      pages: [
        { side: 'front', base64: sampleDocument('Sample front') },
        { side: 'back', base64: sampleDocument('Sample back') },
      ],
    },
  ]);
  selfieUri.set(sampleDocument('Sample selfie'));

  // A desktop browser shows the flow in its frame; without it the flow fills the window, as it
  // does on a phone.
  if (params.has('modal')) {
    flows.mount({ flowName: FLOW_NAME, useModal: true });
  } else {
    const root = document.createElement('div');

    root.id = 'preview-root';
    root.style.height = '100%';
    document.body.append(root);
    flows.mount({ flowName: FLOW_NAME, elementId: root.id });
  }

  if (id !== Steps.Welcome) currentStepId.set(id);
};

const options = getFlowOptions({ apiUrl: '/api/v1', token: null });

void flows.init(options).then(() => {
  if (screenName) return showScreen(screenName);
  if (stepId) return showStep(stepId);

  const steps = options.uiConfig?.flows?.[FLOW_NAME]?.steps ?? [];

  showIndex(steps.map(step => step.id as string));
});
