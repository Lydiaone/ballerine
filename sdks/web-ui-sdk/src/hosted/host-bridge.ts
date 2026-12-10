// Tells the app that opened the verification page what happened, so it can close its web view or
// refresh its own state. Messages never contain personal data or a verification result: the host
// app's backend gets the result from the KYC backend.

export const HostEvents = {
  /** The link is valid and the flow is on screen. */
  LOADED: 'loaded',
  /** The selfie and document were uploaded. */
  SUBMITTED: 'submitted',
  /** The user pressed the button on the last screen; the host can close the page. */
  CLOSED: 'closed',
  /** The link is invalid or expired; the host should create a new one. */
  LINK_UNUSABLE: 'link-unusable',
} as const;

export type THostEvent = (typeof HostEvents)[keyof typeof HostEvents];

export const HOST_MESSAGE_SOURCE = 'lydia-kyc';

interface IStringChannel {
  postMessage: (message: string) => void;
}

export interface IHostWindow {
  /** react-native-webview. */
  ReactNativeWebView?: IStringChannel;
  /** Android `addJavascriptInterface(..., "LydiaKyc")` or a Flutter JavaScript channel. */
  LydiaKyc?: IStringChannel;
  /** iOS WKWebView script message handler named "lydiaKyc". */
  webkit?: { messageHandlers?: { lydiaKyc?: { postMessage: (message: unknown) => void } } };
  parent?: { postMessage: (message: unknown, targetOrigin: string) => void };
}

const send = (post: () => void) => {
  try {
    post();
  } catch (error) {
    // A host that registered a channel under one of these names without a working postMessage
    // must not stop the page.
    console.warn('Could not notify the host app.', error);
  }
};

export const notifyHost = (event: THostEvent, hostWindow: IHostWindow = window as IHostWindow) => {
  const message = { source: HOST_MESSAGE_SOURCE, event };
  const text = JSON.stringify(message);
  const iosHandler = hostWindow.webkit?.messageHandlers?.lydiaKyc;

  [hostWindow.ReactNativeWebView, hostWindow.LydiaKyc].forEach(channel => {
    if (typeof channel?.postMessage === 'function') send(() => channel.postMessage(text));
  });

  if (typeof iosHandler?.postMessage === 'function') send(() => iosHandler.postMessage(message));

  // Embedded in a web page. The parent's origin is unknown here; the message holds no secrets.
  if (hostWindow.parent && hostWindow.parent !== hostWindow) {
    const { parent } = hostWindow;

    send(() => parent.postMessage(message, '*'));
  }
};

/** True when the page runs inside a mobile app that registered one of the channels above. */
export const hasAppHost = (hostWindow: IHostWindow = window as IHostWindow) =>
  [
    hostWindow.ReactNativeWebView,
    hostWindow.LydiaKyc,
    hostWindow.webkit?.messageHandlers?.lydiaKyc,
  ].some(channel => typeof channel?.postMessage === 'function');
