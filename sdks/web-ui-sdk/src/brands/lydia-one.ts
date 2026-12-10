// Lydia One branding for the KYC flow: colors, fonts, component styles and the welcome screen.
// Images and texts live in public/lydia-one/ (texts: translations.json).
import { Elements, IElement, Steps } from '../lib/contexts/configuration';
import { IDocumentOptions } from '../lib/organisms/DocumentOptions';
import { FlowsInitOptions } from '../types/BallerineSDK';

const GOLD = '#AE8B55';
const GOLD_DARK = '#8B693B';
const GOLD_GRADIENT = 'linear-gradient(180deg, #D2AE72 0%, #AC8450 55%, #8B693B 100%)';
const GOLD_SHADOW = '0px 10px 24px rgba(139, 105, 59, 0.28)';
const INK = '#16161D';
const MUTED = '#6E6E78';
// The font files are served from public/lydia-one/fonts/, so no font provider sees the visit.
const FONT_STYLESHEET = '/lydia-one/fonts/manrope.css';
const SCREEN_BACKGROUND = '#F4F4F8'; // Matches the background of the cropped mockup images.

const goldIcon = (paths: string) =>
  `<svg viewBox="0 0 32 32" fill="none" stroke="${GOLD}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">${paths}</svg>`;

const idCardIcon = goldIcon(
  '<rect x="3.5" y="7" width="25" height="18" rx="3"/><circle cx="11" cy="14" r="2.6"/><path d="M6.6 21.5c0-2.4 2-3.9 4.4-3.9s4.4 1.5 4.4 3.9"/><path d="M18.5 13h6.5M18.5 17h6.5M18.5 21h4"/>',
);

const faceScanIcon = goldIcon(
  '<path d="M5 11V7.5A2.5 2.5 0 0 1 7.5 5H11M21 5h3.5A2.5 2.5 0 0 1 27 7.5V11M27 21v3.5a2.5 2.5 0 0 1-2.5 2.5H21M11 27H7.5A2.5 2.5 0 0 1 5 24.5V21"/><circle cx="16" cy="13.5" r="3.6"/><path d="M10 23.5c0-3.3 2.7-5.6 6-5.6s6 2.3 6 5.6"/>',
);

const shieldPath =
  '<path d="M16 4l10 4v7.2c0 6.3-4.2 10.8-10 12.8-5.8-2-10-6.5-10-12.8V8z"/><path d="M11.6 16.2l3.2 3.2 6-6.2"/>';

const shieldIcon = goldIcon(shieldPath);

const footerShieldIcon = shieldIcon
  .replace(`stroke="${GOLD}"`, 'stroke="#A3A3AD"')
  .replace('stroke-width="1.6"', 'stroke-width="1.8"');

const divider = `<svg viewBox="0 0 56 3" xmlns="http://www.w3.org/2000/svg"><rect width="56" height="3" rx="1.5" fill="${GOLD}"/></svg>`;

const featureItem = (id: string, icon: string): IElement => ({
  id,
  type: Elements.Image,
  orderIndex: 0,
  props: { attributes: { src: icon, alt: '' }, context: id },
});

export const lydiaOneWelcomeStep = {
  name: Steps.Welcome,
  id: Steps.Welcome,
  style: {
    background: SCREEN_BACKGROUND,
    padding: '32px 24px 24px',
  },
  elements: [
    // Hide the default description, illustration and tip from the base theme.
    { id: 'description', disabled: true },
    { id: 'image', disabled: true },
    { id: 'tip', disabled: true },
    {
      id: 'logo',
      type: Elements.Image,
      orderIndex: 25,
      props: {
        attributes: { src: '/lydia-one/logo.png', alt: 'Lydia One' },
        style: { width: '128px', margin: '0px auto', 'flex-grow': '0' },
      },
    },
    {
      id: 'title',
      props: {
        style: {
          'font-size': '30px',
          'font-weight': 800,
          color: INK,
          padding: '20px 0px 0px',
        },
      },
    },
    {
      id: 'divider',
      type: Elements.Image,
      orderIndex: 35,
      props: {
        attributes: { src: divider, alt: '' },
        style: { width: '56px', margin: '14px auto 0px', 'flex-grow': '0' },
      },
    },
    {
      id: 'hero',
      type: Elements.Image,
      orderIndex: 45,
      props: {
        attributes: {
          src: '/lydia-one/hero.png',
          alt: 'A face scan between an ID card and a passport',
        },
        style: { width: '300px', margin: '8px auto 0px', 'flex-grow': '1' },
      },
    },
    {
      id: 'features',
      type: Elements.FeatureList,
      orderIndex: 55,
      props: {
        style: {
          margin: '8px 0px 24px',
          'font-size': '13px',
          'font-weight': 500,
          color: INK,
          width: '34px',
        },
      },
      elements: [
        featureItem('feature-identity', idCardIcon),
        featureItem('feature-face', faceScanIcon),
        featureItem('feature-secure', shieldIcon),
      ],
    },
    {
      id: 'button',
      props: {
        style: { 'font-size': '18px' },
      },
    },
    {
      id: 'footer',
      type: Elements.FeatureList,
      orderIndex: 70,
      props: {
        style: {
          margin: '18px 0px 0px',
          'flex-direction': 'row',
          'font-size': '12px',
          'font-weight': 400,
          'text-align': 'left',
          color: '#8C8C96',
          width: '20px',
        },
      },
      elements: [featureItem('footer', footerShieldIcon)],
    },
  ],
};

const goldButton = {
  background: GOLD_GRADIENT,
  color: '#fff',
  'border-radius': '999px',
  'font-weight': 600,
  'box-shadow': GOLD_SHADOW,
};

const documentOptionsOverrides: RecursivePartial<IDocumentOptions> = {
  optionProps: {
    style: {
      'box-shadow': '0px 6px 30px 0px rgba(174, 139, 85, 0.12), 0px 3px 10px 0px #0000000a',
      hover: { border: '1px solid #E6D3B0', background: '#fff' },
      active: { border: `1px solid ${GOLD}`, background: '#FBF7F0' },
    },
  },
  iconProps: {
    style: { active: { fill: GOLD_DARK } },
  },
};

export const lydiaOneUiConfig: NonNullable<FlowsInitOptions['uiConfig']> = {
  general: {
    colors: {
      primary: '#AC8450',
      secondary: INK,
      text: MUTED,
    },
    fonts: {
      name: 'Manrope',
      weight: [400, 500, 600, 700, 800],
      link: FONT_STYLESHEET,
    },
  },
  components: {
    title: { color: INK },
    paragraph: { color: MUTED },
    button: goldButton,
    buttonWithIcon: goldButton,
    // A partial override: it is deep-merged into the base theme's document options at runtime.
    documentOptions: documentOptionsOverrides as IDocumentOptions,
  },
};

// Colours and font for screens outside the step flow (src/hosted/).
export const lydiaOneLook = {
  gold: GOLD,
  goldGradient: GOLD_GRADIENT,
  goldShadow: GOLD_SHADOW,
  ink: INK,
  muted: MUTED,
  background: SCREEN_BACKGROUND,
  fontName: 'Manrope',
  fontLink: FONT_STYLESHEET,
};

// The face model for the liveness step is bundled in public/lydia-one/.
export const lydiaOneLivenessSettings = {
  modelAssetPath: '/lydia-one/face_landmarker.task',
  wasmBasePath: '/mediapipe/wasm',
};

export const lydiaOneTranslations = { remoteUrl: '/lydia-one/translations.json' };
