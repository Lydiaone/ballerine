// The default theme's icons and illustrations as inline SVG, so the flow loads nothing from
// another site. Illustrations take the theme's primary colour.
const PRIMARY = 'var(--general-colors-primary)';

const arrowLeft = (color: string) =>
  `<svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="${color}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg"><path d="M22.5 14H5.5M12 7l-7 7 7 7"/></svg>`;

export const backIcon = arrowLeft('#212121');

export const backWhiteIcon = arrowLeft('#FFFFFF');

export const closeIcon =
  '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="#001B39" stroke-width="3" stroke-linecap="round" xmlns="http://www.w3.org/2000/svg"><path d="M2 2l14 14M16 2L2 16"/></svg>';

// A check mark in a filled circle with a soft ring.
export const finalImage = `<svg width="60" height="60" viewBox="0 0 60 60" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="30" cy="30" r="29" fill="${PRIMARY}" opacity="0.2"/><circle cx="30" cy="30" r="22" fill="${PRIMARY}"/><path d="M21 30.5l6.2 6.2L39.5 24" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// The back of a card on a soft circle, with an arrow that says "turn it over".
export const documentBackImage = `<svg width="260" height="212" viewBox="0 0 260 212" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="130" cy="106" r="92" fill="${PRIMARY}" opacity="0.12"/><rect x="52" y="54" width="156" height="100" rx="12" fill="#FFFFFF" stroke="${PRIMARY}" stroke-width="2.5"/><rect x="52" y="74" width="156" height="18" fill="${PRIMARY}" opacity="0.85"/><g stroke="${PRIMARY}" stroke-width="2.5" stroke-linecap="round" opacity="0.55"><path d="M68 110h62M68 124h88M68 138h44"/></g><rect x="160" y="106" width="34" height="34" rx="4" stroke="${PRIMARY}" stroke-width="2" opacity="0.55"/><g stroke="${PRIMARY}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M96 182a60 22 0 0 0 68 0"/><path d="M156 174l9 8-11 5"/></g></svg>`;
