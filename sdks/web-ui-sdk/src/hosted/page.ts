// The hosted verification page. It is opened through a link that carries the end user's token
// (see link.ts), in a phone browser, a mobile app's web view, or a desktop browser, where it
// first offers to continue on a phone.
import { get } from 'svelte/store';
import { flows } from '../main';
import { currentStepId } from '../lib/contexts/app-state';
import { configuration, Steps } from '../lib/contexts/configuration';
import {
  getAuthorizationHeader,
  getConsentEndpoint,
  getLinkStateEndpoint,
} from '../lib/contexts/configuration/getters';
import { currentLanguage, Languages } from '../lib/contexts/translation';
import { t } from '../lib/contexts/translation/hooks';
import { isMobile } from '../lib/utils/is-mobile';
import { FLOW_NAME, getFlowOptions } from './flow';
import { hasAppHost, HostEvents, notifyHost } from './host-bridge';
import { buildLink, takeLinkToken } from './link';
import { getLinkStatus, IRetake, LinkStates, sendConsent, TLinkState } from './link-state';
import LinkScreen from './LinkScreen.svelte';
import { QR_MAX_BYTES } from './qr';

export const HANDOFF_POLL_MS = 4000;
// How long a desktop keeps watching for the verification being finished on a phone.
const HANDOFF_WATCH_MS = 30 * 60 * 1000;
const TEXTS = 'link';
/**
 * Names the wording of the consent screen the person agreed to; the backend keeps it with the
 * verification. Change it whenever the consent texts change.
 */
export const CONSENT_VERSION = '2026-12-11';

type TNotice = 'submitted' | 'invalid' | 'expired' | 'unreachable' | 'upload-failed';

const RETRY_NOTICES: TNotice[] = ['unreachable', 'upload-failed'];

export interface IVerificationPageOptions {
  /** Base address of the backend's API, for example "/api/v1". */
  apiUrl: string;
  /**
   * Where the last screen's button leads when the verification was created without a return
   * address of its own, for example a deep link back into the mobile app. A verification's own
   * return address comes from the backend, which accepts only addresses from its allow-list;
   * it is never read from the link, which could send users anywhere.
   */
  returnUrl?: string;
  navigate?: (url: string) => void;
}

// Phones and tablets run the flow themselves; a desktop offers to continue on a phone. A phone
// browser's "desktop site" mode and some web views report a desktop user agent, so a touch
// screen as the main pointer and an app's message channel count as well.
const isHandheld = () =>
  isMobile() ||
  hasAppHost() ||
  (navigator.maxTouchPoints > 1 &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches);

export const createVerificationPage = ({
  apiUrl,
  returnUrl,
  navigate = url => window.location.assign(url),
}: IVerificationPageOptions) => {
  let screen: LinkScreen | undefined;
  // Identifies what is showing, so a late answer meant for an earlier screen is ignored.
  let screenId = 0;
  let checkTimer: number | undefined;
  let unmountFlow: (() => void) | undefined;
  let submittedReported = false;
  let stopWatchingSteps: (() => void) | undefined;
  let destroyed = false;
  // Taken from the address once; "Try again" starts over with the same token.
  let token: string | null | undefined;
  // The verification's own return address, as the backend last reported it.
  let linkReturnUrl: string | undefined;
  // What a reviewer asked to be photographed again, as the backend last reported it.
  let linkRetake: IRetake[] | undefined;
  // The person has read the request for new photos; it is shown once per visit.
  let retakeSeen = false;
  // Whether the person agreed to the photos being taken, as the backend last reported it.
  let linkConsent = false;
  let privacyNoticeUrl: string | undefined;

  const readLinkState = async () => {
    const status = await getLinkStatus({
      linkStateEndpoint: getLinkStateEndpoint(),
      authorizationHeader: getAuthorizationHeader(),
    });

    if (status.returnUrl) linkReturnUrl = status.returnUrl;
    if (status.state === LinkStates.OPEN) {
      linkRetake = status.retake;
      // Agreeing to an earlier wording is not agreeing to this one.
      linkConsent = status.consent === true && status.consentVersion === CONSENT_VERSION;
      privacyNoticeUrl = status.privacyNoticeUrl;
    }

    return status.state;
  };

  // Removes whatever the page is showing: one of its own screens, or the flow.
  const clear = () => {
    screenId++;
    window.clearTimeout(checkTimer);
    screen?.$destroy();
    screen = undefined;
    stopWatchingSteps?.();
    stopWatchingSteps = undefined;

    // The flow's components would otherwise stay alive and keep reacting to the shared stores.
    unmountFlow?.();
    unmountFlow = undefined;
    document.body.replaceChildren();
  };

  const showScreen = (props: LinkScreen['$$prop_def']) => {
    clear();
    screen = new LinkScreen({ target: document.body, props });

    return screen;
  };

  const showLoader = () => {
    clear();

    const loader = document.createElement('div');

    // Styled in index.html.
    loader.className = 'page-loader';
    loader.setAttribute('role', 'status');
    loader.setAttribute('aria-label', 'Loading');
    document.body.append(loader);
  };

  const reportSubmitted = () => {
    if (submittedReported) return;

    submittedReported = true;
    notifyHost(HostEvents.SUBMITTED);
  };

  const showNotice = (notice: TNotice) => {
    const retry = RETRY_NOTICES.includes(notice);
    const shown = showScreen({
      title: t(TEXTS, `${notice}-title`),
      description: t(TEXTS, `${notice}-description`),
      actionLabel: retry ? t(TEXTS, 'retry') : undefined,
    });

    if (retry) shown.$on('action', () => void start());
    if (notice === LinkStates.SUBMITTED) reportSubmitted();

    if (notice === LinkStates.INVALID || notice === LinkStates.EXPIRED) {
      notifyHost(HostEvents.LINK_UNUSABLE);
    }
  };

  // The button on the flow's last screen.
  const finish = () => {
    notifyHost(HostEvents.CLOSED);

    const target = linkReturnUrl ?? returnUrl;

    if (target) {
      navigate(target);

      return;
    }

    showNotice(LinkStates.SUBMITTED);
  };

  const startFlow = () => {
    clear();
    unmountFlow = flows.mount({
      flowName: FLOW_NAME,
      useModal: true,
      callbacks: {
        onFlowComplete: finish,
        // The upload failed; the flow itself only keeps spinning.
        onFlowError: () => showNotice('upload-failed'),
      },
    });
    // The flow reaches its last step only after everything is stored.
    stopWatchingSteps = currentStepId.subscribe(stepId => {
      if (stepId === Steps.Final) reportSubmitted();
    });
    notifyHost(HostEvents.LOADED);
  };

  // Asked on the device that takes the photos, before the first one: what is done with them,
  // and the person's agreement, which the backend needs before it accepts any photo.
  const showConsent = () => {
    const shown = showScreen({
      title: t(TEXTS, 'consent-title'),
      description: t(TEXTS, 'consent-description'),
      linkUrl: privacyNoticeUrl,
      linkLabel: t(TEXTS, 'consent-privacy'),
      actionLabel: t(TEXTS, 'consent-accept'),
    });

    shown.$on('action', () => void agree());
  };

  const agree = async () => {
    showLoader();

    const agreeId = screenId;
    const agreed = await sendConsent({
      consentEndpoint: getConsentEndpoint(),
      authorizationHeader: getAuthorizationHeader(),
      version: CONSENT_VERSION,
    });

    if (destroyed || agreeId !== screenId) return;

    // "Try again" reads the link again: it may have been finished on another device meanwhile.
    if (!agreed) {
      showNotice(LinkStates.UNREACHABLE);

      return;
    }

    linkConsent = true;
    startFlow();
  };

  const takePhotos = () => (linkConsent ? startFlow() : showConsent());

  // Shown on a desktop: the same link as a QR code. Meanwhile the page watches for the
  // verification being finished on the phone.
  const showHandoff = (link: string) => {
    const shown = showScreen({
      title: t(TEXTS, 'handoff-title'),
      description: t(TEXTS, 'handoff-description'),
      qrText: link,
      qrLabel: t(TEXTS, 'handoff-qr-label'),
      note: t(TEXTS, 'handoff-waiting'),
      actionLabel: t(TEXTS, 'handoff-stay'),
      quietAction: true,
    });
    const handoffId = screenId;
    const watchUntil = Date.now() + HANDOFF_WATCH_MS;

    shown.$on('action', takePhotos);

    const scheduleCheck = () => {
      checkTimer = window.setTimeout(() => void check(), HANDOFF_POLL_MS);
    };

    const check = async () => {
      if (handoffId !== screenId) return;

      // After the watch period the code stays on screen; reloading the page checks again.
      if (Date.now() > watchUntil) {
        shown.$set({ note: t(TEXTS, 'handoff-paused') });

        return;
      }

      // A tab in the background asks nothing.
      const state = document.hidden ? LinkStates.OPEN : await readLinkState();

      if (handoffId !== screenId) return;

      if (state === LinkStates.OPEN || state === LinkStates.UNREACHABLE) {
        scheduleCheck();

        return;
      }

      showNotice(state);
    };

    scheduleCheck();
  };

  // Shown before anything else when a reviewer sent the verification back: why, in the
  // reviewer's words if they left any, and a button that starts the photos over.
  const showRetake = (token: string) => {
    const reasons = [...new Set((linkRetake ?? []).map(({ reason }) => reason).filter(Boolean))];
    const shown = showScreen({
      title: t(TEXTS, 'retake-title'),
      description: t(TEXTS, 'retake-description'),
      note: reasons.length ? `${t(TEXTS, 'retake-reason')} ${reasons.join(' · ')}` : undefined,
      actionLabel: t(TEXTS, 'retake-continue'),
    });

    shown.$on('action', () => {
      retakeSeen = true;
      openLink(token, LinkStates.OPEN);
    });
  };

  const openLink = (token: string, state: TLinkState) => {
    if (state !== LinkStates.OPEN) {
      showNotice(state);

      return;
    }

    if (linkRetake && !retakeSeen) {
      showRetake(token);

      return;
    }

    const link = buildLink(window.location.href, token);

    // A link too long for the QR code cannot be handed to a phone.
    if (isHandheld() || new TextEncoder().encode(link).length > QR_MAX_BYTES) {
      takePhotos();

      return;
    }

    showHandoff(link);
  };

  async function start() {
    showLoader();

    // Later calls (a second tap on "Try again") make this one stale.
    const startId = screenId;
    const isStale = () => destroyed || startId !== screenId;

    if (token === undefined) token = takeLinkToken();

    try {
      // Also loads the texts, which every screen needs.
      await flows.init(getFlowOptions({ apiUrl, token }));
    } catch (error) {
      console.error('The verification page could not start.', error);

      if (!isStale()) showNotice(LinkStates.UNREACHABLE);

      return;
    }

    if (isStale()) return;

    const { endUserInfo, defaultLanguage } = get(configuration);

    currentLanguage.set((endUserInfo.language as Languages) || defaultLanguage);

    if (!token) {
      showNotice(LinkStates.INVALID);

      return;
    }

    const state = await readLinkState();

    if (!isStale()) openLink(token, state);
  }

  /** Removes everything the page shows and stops its checks. */
  const destroy = () => {
    destroyed = true;
    clear();
  };

  return { start, destroy };
};
