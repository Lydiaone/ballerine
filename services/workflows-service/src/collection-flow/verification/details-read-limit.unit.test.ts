import {
  DETAILS_READ_LIMIT,
  getRetryAfterSeconds,
  TooManyDetailsReadsException,
} from './details-read-limit';

const NOW = new Date('2026-12-23T12:00:00.000Z').getTime();
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000);
/** That many reads, newest first, the oldest so many minutes ago. */
const reads = (count: number, oldest: number) =>
  Array.from({ length: count }, (_unused, index) => minutesAgo(((index + 1) * oldest) / count));

describe('getRetryAfterSeconds', () => {
  it('allows a read while fewer than the limit were made within the hour', () => {
    expect(getRetryAfterSeconds([], NOW)).toBeUndefined();
    expect(getRetryAfterSeconds(reads(DETAILS_READ_LIMIT - 1, 59), NOW)).toBeUndefined();
  });

  it('says how long until the oldest of them is an hour ago', () => {
    expect(getRetryAfterSeconds(reads(DETAILS_READ_LIMIT, 45), NOW)).toBe(15 * 60);
    expect(getRetryAfterSeconds(reads(DETAILS_READ_LIMIT, 1), NOW)).toBe(59 * 60);
  });

  it('rounds up, and never says "now" for a read it refuses', () => {
    const almostAnHourAgo = reads(DETAILS_READ_LIMIT, 60).map(
      time => new Date(time.getTime() + 400),
    );

    expect(getRetryAfterSeconds(almostAnHourAgo, NOW)).toBe(1);
    // A clock that differs from the database's by a little.
    expect(getRetryAfterSeconds(reads(DETAILS_READ_LIMIT, 61), NOW)).toBe(1);
  });
});

describe('TooManyDetailsReadsException', () => {
  it('is a 429 that carries the wait', () => {
    const refusal = new TooManyDetailsReadsException(90);

    expect(refusal.getStatus()).toBe(429);
    expect(refusal.retryAfterSeconds).toBe(90);
    expect(refusal.message).toContain(`${DETAILS_READ_LIMIT} times`);
  });
});
