const MOBILE_USER_AGENTS = [
  /Android/i,
  /webOS/i,
  /iPhone/i,
  /iPad/i,
  /iPod/i,
  /BlackBerry/i,
  /Windows Phone/i,
];

export const isMobile = () => {
  const { userAgent, maxTouchPoints } = navigator;

  if (MOBILE_USER_AGENTS.some(pattern => pattern.test(userAgent))) return true;

  // iPadOS presents itself as a Mac, in Safari and in apps' web views. Macs have no touch screen.
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1;
};
