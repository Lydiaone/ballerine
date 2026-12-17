// Lydia One branding for the KYC flow: colors, fonts, component styles and the look of each step.
// The logo, fonts and texts live in public/lydia-one/ (texts: translations.json); the pictures are
// drawn here.
import { Elements, IElement, Steps } from '../lib/contexts/configuration';
import { IDocumentOptions } from '../lib/organisms/DocumentOptions';
import { FlowsInitOptions } from '../types/BallerineSDK';

// The look of the Lydia One apps: a near-black page, white text, red for what the user acts on
// and green for what is done.
const PAGE = '#080A0E';
const SURFACE = 'rgba(255, 255, 255, 0.04)';
const SURFACE_RAISED = 'rgba(255, 255, 255, 0.07)';
const LINE = 'rgba(255, 255, 255, 0.08)';
const LINE_STRONG = 'rgba(255, 255, 255, 0.16)';
const TEXT = '#F4F6FB';
const MUTED = '#8A93A6';
const FAINT = '#5B657A';
const RED = '#FF233B';
const RED_SOFT = 'rgba(255, 35, 59, 0.12)';
const RED_SHADOW = '0px 10px 28px rgba(255, 35, 59, 0.28)';
const GREEN = '#34C77B';
// A red glow at the top of the page. A step's own background is used as it is; the layout's is
// replaced when it holds a gradient (see injectPrimaryIntoLayoutGradient), so each step sets this.
const SCREEN_BACKGROUND = `radial-gradient(120% 55% at 50% -12%, rgba(255, 35, 59, 0.2) 0%, rgba(255, 35, 59, 0) 62%), ${PAGE}`;
// The font files are served from public/lydia-one/fonts/, so no font provider sees the visit.
const FONT_STYLESHEET = '/lydia-one/fonts/manrope.css';
const LOGO = '/lydia-one/logo-white.png';

const icon = (paths: string, color = TEXT, size = 32) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">${paths}</svg>`;

const FACE_PATHS =
  '<path d="M5 11V7.5A2.5 2.5 0 0 1 7.5 5H11M21 5h3.5A2.5 2.5 0 0 1 27 7.5V11M27 21v3.5a2.5 2.5 0 0 1-2.5 2.5H21M11 27H7.5A2.5 2.5 0 0 1 5 24.5V21"/><circle cx="16" cy="13.5" r="3.6"/><path d="M10 23.5c0-3.3 2.7-5.6 6-5.6s6 2.3 6 5.6"/>';
const ID_CARD_PATHS =
  '<rect x="3.5" y="7" width="25" height="18" rx="3"/><circle cx="11" cy="14" r="2.6"/><path d="M6.6 21.5c0-2.4 2-3.9 4.4-3.9s4.4 1.5 4.4 3.9"/><path d="M18.5 13h6.5M18.5 17h6.5M18.5 21h4"/>';
const SHIELD_PATHS =
  '<path d="M16 4l10 4v7.2c0 6.3-4.2 10.8-10 12.8-5.8-2-10-6.5-10-12.8V8z"/><path d="M11.6 16.2l3.2 3.2 6-6.2"/>';

const backIcon = icon('<path d="M25 16H7M14 9l-7 7 7 7"/>', TEXT, 20);
const closeIcon = icon('<path d="M8 8l16 16M24 8L8 24"/>', TEXT, 18);

// The welcome picture: a face inside a scan frame, in front of an identity card. It has no size
// of its own, so its height follows the width the step gives it.
const welcomeImage = `<svg viewBox="-24 0 300 220" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="lo-glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${RED}" stop-opacity="0.34"/><stop offset="1" stop-color="${RED}" stop-opacity="0"/></radialGradient><linearGradient id="lo-card" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1B202B"/><stop offset="1" stop-color="#10141C"/></linearGradient><linearGradient id="lo-phone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#171B25"/><stop offset="1" stop-color="#0C0F15"/></linearGradient></defs><ellipse cx="126" cy="112" rx="150" ry="104" fill="url(#lo-glow)"/><g transform="rotate(-9 86 122)"><rect x="18" y="78" width="136" height="88" rx="12" fill="url(#lo-card)" stroke="rgba(255,255,255,0.14)"/><rect x="32" y="94" width="38" height="46" rx="6" fill="rgba(255,255,255,0.08)"/><circle cx="51" cy="110" r="7" fill="rgba(255,255,255,0.22)"/><path d="M39 134c0-7 5-11 12-11s12 4 12 11z" fill="rgba(255,255,255,0.22)"/><rect x="80" y="98" width="58" height="6" rx="3" fill="rgba(255,255,255,0.24)"/><rect x="80" y="112" width="42" height="6" rx="3" fill="rgba(255,255,255,0.12)"/><rect x="80" y="126" width="50" height="6" rx="3" fill="rgba(255,255,255,0.12)"/><rect x="32" y="149" width="106" height="5" rx="2.5" fill="rgba(255,35,59,0.55)"/></g><rect x="110" y="14" width="124" height="192" rx="22" fill="url(#lo-phone)" stroke="rgba(255,255,255,0.18)" stroke-width="1.5"/><rect x="154" y="24" width="36" height="5" rx="2.5" fill="rgba(255,255,255,0.16)"/><g stroke="${RED}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M132 68V58a8 8 0 0 1 8-8h10"/><path d="M194 50h10a8 8 0 0 1 8 8v10"/><path d="M212 132v10a8 8 0 0 1-8 8h-10"/><path d="M150 150h-10a8 8 0 0 1-8-8v-10"/></g><circle cx="172" cy="88" r="17" fill="rgba(255,255,255,0.9)"/><path d="M142 142c0-19 13-30 30-30s30 11 30 30z" fill="rgba(255,255,255,0.9)"/><circle cx="172" cy="176" r="15" fill="${GREEN}"/><path d="M165 176.5l5 5 9.5-10" stroke="#06130C" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// "Turn the card over": its back, with an arrow curving under it.
const documentBackImage = `<svg width="260" height="200" viewBox="0 0 260 200" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="lo-back-glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${RED}" stop-opacity="0.3"/><stop offset="1" stop-color="${RED}" stop-opacity="0"/></radialGradient></defs><ellipse cx="130" cy="96" rx="130" ry="92" fill="url(#lo-back-glow)"/><rect x="46" y="40" width="168" height="108" rx="14" fill="#141922" stroke="rgba(255,255,255,0.18)" stroke-width="1.5"/><rect x="46" y="62" width="168" height="20" fill="rgba(255,255,255,0.16)"/><g stroke="rgba(255,255,255,0.3)" stroke-width="5" stroke-linecap="round"><path d="M64 102h64M64 118h88M64 134h44"/></g><rect x="166" y="98" width="32" height="36" rx="5" stroke="rgba(255,255,255,0.3)" stroke-width="2"/><g stroke="${RED}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M92 172a64 20 0 0 0 76 0"/><path d="M159 163l10 9-12 5"/></g></svg>`;

// A check mark in a green circle with a soft ring.
const doneImage = `<svg width="96" height="96" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="48" cy="48" r="47" fill="${GREEN}" opacity="0.12"/><circle cx="48" cy="48" r="34" fill="${GREEN}" opacity="0.22"/><circle cx="48" cy="48" r="24" fill="${GREEN}"/><path d="M37.5 48.5l7.5 7.5L59 41.5" stroke="#06130C" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const featureItem = (id: string, paths: string): IElement => ({
  id,
  type: Elements.Image,
  orderIndex: 0,
  props: { attributes: { src: icon(paths, RED, 22), alt: '' }, context: id },
});

// The round buttons at the top of every step: back on the left, close on the right.
const roundButton = {
  width: '40px',
  height: '40px',
  top: '28px',
  background: SURFACE_RAISED,
  'border-radius': '50%',
  display: 'flex',
  'align-items': 'center',
  'justify-content': 'center',
};
const backButton = {
  id: 'back-icon-button',
  props: {
    attributes: { src: backIcon, width: '20px', height: '20px' },
    style: { ...roundButton, left: '20px' },
  },
};
const closeButton = {
  id: 'close-icon-button',
  props: {
    attributes: { src: closeIcon, width: '18px', height: '18px' },
    style: { ...roundButton, right: '20px' },
  },
};

const screen = { background: SCREEN_BACKGROUND, padding: '32px 24px 24px' };
// Below the round buttons.
const screenTitle = {
  id: 'title',
  props: {
    style: {
      'font-size': '24px',
      'font-weight': 800,
      'line-height': '1.25',
      padding: '64px 0px 10px',
    },
  },
};
const screenDescription = {
  id: 'description',
  props: { style: { 'font-size': '15px', 'line-height': '1.5' } },
};

/** What each step of the flow looks like; steps not listed keep the base theme's layout. */
export const lydiaOneSteps = {
  [Steps.Welcome]: {
    style: screen,
    elements: [
      // The base theme's description, picture and tip are not used: the list says what happens.
      { id: 'description', disabled: true },
      { id: 'image', disabled: true },
      { id: 'tip', disabled: true },
      {
        id: 'logo',
        type: Elements.Image,
        orderIndex: 25,
        props: {
          attributes: { src: LOGO, alt: 'Lydia One' },
          style: { width: '168px', margin: '8px auto 0px', 'flex-grow': '0' },
        },
      },
      {
        id: 'hero',
        type: Elements.Image,
        orderIndex: 27,
        props: {
          attributes: { src: welcomeImage, alt: '' },
          // Smaller on a short screen, so the button stays in view.
          style: { width: 'min(232px, 27vh)', margin: '8px auto 0px', 'flex-grow': '1' },
        },
      },
      {
        id: 'title',
        props: {
          style: {
            'font-size': '28px',
            'font-weight': 800,
            'line-height': '1.2',
            padding: '8px 0px 0px',
          },
        },
      },
      {
        id: 'features',
        type: Elements.FeatureList,
        orderIndex: 55,
        props: {
          style: {
            margin: '20px 0px 20px',
            padding: '4px 16px',
            background: SURFACE,
            border: `1px solid ${LINE}`,
            'border-radius': '18px',
            'flex-direction': 'column',
            'font-size': '14px',
            'font-weight': 600,
            'text-align': 'left',
            color: TEXT,
            width: '22px',
          },
        },
        elements: [
          featureItem('feature-face', FACE_PATHS),
          featureItem('feature-identity', ID_CARD_PATHS),
          featureItem('feature-secure', SHIELD_PATHS),
        ],
      },
      { id: 'button', props: { style: { 'font-size': '16px' } } },
    ],
  },
  [Steps.SelfieLiveness]: {
    style: { background: SCREEN_BACKGROUND },
    elements: [backButton, closeButton],
  },
  [Steps.DocumentSelection]: {
    style: screen,
    elements: [backButton, closeButton, screenTitle, screenDescription],
  },
  [Steps.DocumentScan]: {
    style: { background: SCREEN_BACKGROUND },
    elements: [backButton, closeButton],
  },
  [Steps.CheckDocument]: {
    style: screen,
    elements: [backButton, closeButton, screenTitle, screenDescription],
  },
  [Steps.DocumentPhotoBackStart]: {
    style: screen,
    elements: [
      backButton,
      closeButton,
      screenTitle,
      screenDescription,
      {
        id: 'image',
        props: { attributes: { src: documentBackImage, alt: '' }, style: { width: '260px' } },
      },
    ],
  },
  [Steps.DocumentScanBack]: {
    style: { background: SCREEN_BACKGROUND },
    elements: [backButton, closeButton],
  },
  [Steps.CheckDocumentPhotoBack]: {
    style: screen,
    elements: [backButton, closeButton, screenTitle, screenDescription],
  },
  [Steps.Loading]: {
    style: { background: SCREEN_BACKGROUND, color: TEXT },
  },
  [Steps.Final]: {
    style: screen,
    elements: [
      closeButton,
      {
        id: 'image',
        props: {
          attributes: { src: doneImage, alt: '', width: '96px', height: '96px' },
          style: { width: '96px', margin: '34% 0px 0px' },
        },
      },
      {
        id: 'title',
        props: { style: { 'font-size': '24px', 'font-weight': 800, padding: '20px 0px 10px' } },
      },
      screenDescription,
    ],
  },
};

const redButton = {
  background: RED,
  color: '#fff',
  padding: '17px 20px',
  'border-radius': '16px',
  'font-size': '16px',
  'font-weight': 700,
  'box-shadow': RED_SHADOW,
};

const documentOptionsOverrides: RecursivePartial<IDocumentOptions> = {
  optionProps: {
    style: {
      background: SURFACE,
      margin: '12px 0 0',
      padding: '14px 16px',
      border: `1px solid ${LINE}`,
      'border-radius': '16px',
      'box-shadow': 'none',
      'align-items': 'center',
      hover: { border: `1px solid ${LINE_STRONG}`, background: SURFACE_RAISED },
      active: { border: `1px solid ${RED}`, background: RED_SOFT },
    },
  },
  iconContainerProps: {
    style: { active: { background: 'transparent' } },
  },
  iconProps: {
    style: { active: { fill: RED } },
  },
  titleProps: {
    style: {
      color: TEXT,
      'font-size': '15px',
      'font-weight': 700,
      margin: '0px',
      active: { color: TEXT },
    },
  },
  descriptionProps: {
    style: {
      color: MUTED,
      'font-size': '13px',
      margin: '3px 0px 0px',
      'text-align': 'left',
      hover: { color: MUTED },
      active: { color: MUTED },
    },
  },
};

export const lydiaOneUiConfig: NonNullable<FlowsInitOptions['uiConfig']> = {
  general: {
    borderRadius: '16px',
    colors: {
      primary: RED,
      secondary: TEXT,
      text: MUTED,
    },
    fonts: {
      name: 'Manrope',
      weight: [400, 500, 600, 700, 800],
      link: FONT_STYLESHEET,
    },
  },
  components: {
    // A plain colour: a gradient here is replaced by the base theme's white one.
    layout: { background: PAGE, padding: '32px 24px 24px' },
    title: { color: TEXT },
    paragraph: { color: MUTED },
    button: redButton,
    buttonWithIcon: redButton,
    photo: { border: `1px solid ${LINE_STRONG}` },
    // "Take again" and "Looks good", side by side at the bottom of a review step.
    navigationButtons: {
      props: { style: { margin: '24px 0px 0px' } },
      // Its own margin: without one it would take over the row's, which is inherited.
      nextButton: { props: { style: { margin: '0px' } } },
      backButton: {
        props: {
          style: {
            margin: '0px 12px 0px 0px',
            padding: '17px 12px',
            'font-size': '16px',
            'font-weight': 700,
            background: SURFACE,
            color: TEXT,
            border: `1px solid ${LINE_STRONG}`,
            'border-radius': '16px',
            'box-shadow': 'none',
          },
        },
      },
    },
    // A partial override: it is deep-merged into the base theme's document options at runtime.
    documentOptions: documentOptionsOverrides as IDocumentOptions,
  } as NonNullable<FlowsInitOptions['uiConfig']>['components'],
};

// Colours, font and logo for screens outside the step flow (src/hosted/) and for the camera
// steps, which draw their own controls.
export const lydiaOneLook = {
  page: PAGE,
  background: SCREEN_BACKGROUND,
  surface: SURFACE,
  line: LINE,
  lineStrong: LINE_STRONG,
  text: TEXT,
  muted: MUTED,
  faint: FAINT,
  red: RED,
  redShadow: RED_SHADOW,
  green: GREEN,
  logo: LOGO,
  fontName: 'Manrope',
  fontLink: FONT_STYLESHEET,
};

// The face model for the liveness step is bundled in public/lydia-one/.
export const lydiaOneLivenessSettings = {
  modelAssetPath: '/lydia-one/face_landmarker.task',
  wasmBasePath: '/mediapipe/wasm',
};

export const lydiaOneTranslations = { remoteUrl: '/lydia-one/translations.json' };
