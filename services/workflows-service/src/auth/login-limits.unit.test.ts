import { AddressFailures, LOGIN_LIMITS, lockMinutesAfter } from './login-limits';

describe('lockMinutesAfter', () => {
  it('locks after five failures in a row, twice as long each time, a day at most', () => {
    expect([0, 1, 4].map(lockMinutesAfter)).toEqual([0, 0, 0]);
    expect([5, 6, 7, 8].map(lockMinutesAfter)).toEqual([15, 30, 60, 120]);
    expect(lockMinutesAfter(12)).toBe(24 * 60);
    expect(lockMinutesAfter(10_000)).toBe(24 * 60);
  });
});

describe('AddressFailures', () => {
  const windowMs = LOGIN_LIMITS.addressWindowMinutes * 60 * 1000;

  it('blocks an address after its limit, for the window', () => {
    const failures = new AddressFailures(3, windowMs);
    const start = 1_000_000;

    failures.record('203.0.113.1', start);
    failures.record('203.0.113.1', start + 1);
    expect(failures.isBlocked('203.0.113.1', start + 2)).toBe(false);

    failures.record('203.0.113.1', start + 2);
    expect(failures.isBlocked('203.0.113.1', start + 3)).toBe(true);
    expect(failures.isBlocked('203.0.113.2', start + 3)).toBe(false);

    // A failure counts for the window, then no more.
    expect(failures.isBlocked('203.0.113.1', start + windowMs - 1)).toBe(true);
    expect(failures.isBlocked('203.0.113.1', start + windowMs)).toBe(false);
  });

  it('ignores a request without an address', () => {
    const failures = new AddressFailures(1, windowMs);

    failures.record(undefined);
    expect(failures.isBlocked(undefined)).toBe(false);
  });

  it('keeps a bounded number of addresses, dropping the longest unseen', () => {
    const failures = new AddressFailures(1, windowMs, 2);

    failures.record('a', 1);
    failures.record('b', 2);
    failures.record('a', 3);
    failures.record('c', 4);

    expect(failures.isBlocked('a', 5)).toBe(true);
    expect(failures.isBlocked('b', 5)).toBe(false);
    expect(failures.isBlocked('c', 5)).toBe(true);
  });
});
