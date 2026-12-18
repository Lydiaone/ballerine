import { BadRequestException } from '@nestjs/common';

import { getReturnUrlAllowList, toAllowedReturnUrl } from './return-url';

const ALLOWED = ['https://app.example.com/kyc', 'myapp://', 'otherapp://verified'];

describe('toAllowedReturnUrl', () => {
  it.each([
    'https://app.example.com/kyc',
    'https://app.example.com/kyc/done?from=verification',
    'myapp://kyc/done',
    'myapp://anything',
    'otherapp://verified',
    'otherapp://verified/now',
  ])('accepts %s', url => {
    expect(toAllowedReturnUrl(url, ALLOWED)).toBe(new URL(url).href);
  });

  it.each([
    ['another site', 'https://evil.example/kyc'],
    ['a host that only starts like the allowed one', 'https://app.example.com.evil.example/kyc'],
    ['the allowed host as a user name', 'https://app.example.com@evil.example/kyc'],
    ['another port', 'https://app.example.com:8443/kyc'],
    ['plain http for an https entry', 'http://app.example.com/kyc'],
    ['a path that only starts like the allowed one', 'https://app.example.com/kyc-other'],
    ['a path outside the allowed one', 'https://app.example.com/login'],
    ['a path that climbs out of the allowed one', 'https://app.example.com/kyc/../login'],
    ['another host of an app scheme that names one', 'otherapp://elsewhere'],
    ['a scheme that is not listed', 'thirdapp://done'],
    ['script', 'javascript:alert(1)'],
    ['inline content', 'data:text/html,<script>alert(1)</script>'],
    ['a local file', 'file:///etc/passwd'],
    ['a relative address', '/kyc/done'],
    ['text that is no address', 'not an address'],
  ])('refuses %s', (_, url) => {
    expect(() => toAllowedReturnUrl(url, ALLOWED)).toThrow(BadRequestException);
  });

  it('refuses script even when its scheme is listed', () => {
    expect(() => toAllowedReturnUrl('javascript:alert(1)', ['javascript:'])).toThrow(
      BadRequestException,
    );
  });

  it('refuses everything when no return address is configured', () => {
    expect(() => toAllowedReturnUrl('https://app.example.com/kyc', [])).toThrow(
      'no return addresses are configured',
    );
  });

  it('refuses an address longer than 2048 characters', () => {
    expect(() =>
      toAllowedReturnUrl(`https://app.example.com/kyc/${'a'.repeat(2048)}`, ALLOWED),
    ).toThrow(BadRequestException);
  });

  it('ignores an entry of the allow-list that is no address', () => {
    expect(() => toAllowedReturnUrl('https://app.example.com/kyc', ['app.example.com'])).toThrow(
      BadRequestException,
    );
  });
});

describe('getReturnUrlAllowList', () => {
  it('reads a comma-separated list', () => {
    expect(getReturnUrlAllowList(' https://app.example.com , myapp:// ,')).toEqual([
      'https://app.example.com',
      'myapp://',
    ]);
  });

  it('is empty when nothing is set', () => {
    expect(getReturnUrlAllowList('')).toEqual([]);
  });
});
