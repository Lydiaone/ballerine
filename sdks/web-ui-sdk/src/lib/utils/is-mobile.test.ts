import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMobile } from './is-mobile';

const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const device = (userAgent: string, maxTouchPoints: number) => {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  Object.defineProperty(window.navigator, 'maxTouchPoints', {
    configurable: true,
    value: maxTouchPoints,
  });
};

describe('isMobile', () => {
  afterEach(() => {
    Reflect.deleteProperty(window.navigator, 'maxTouchPoints');
    vi.restoreAllMocks();
  });

  it('recognises a phone', () => {
    device(ANDROID, 5);
    expect(isMobile()).toBe(true);
  });

  it('recognises an iPad, which reports itself as a Mac with a touch screen', () => {
    device(MAC, 5);
    expect(isMobile()).toBe(true);
  });

  it('does not take a Mac or a touch-screen laptop for a mobile device', () => {
    device(MAC, 0);
    expect(isMobile()).toBe(false);

    device(WINDOWS, 10);
    expect(isMobile()).toBe(false);
  });
});
