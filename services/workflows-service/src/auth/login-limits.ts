/**
 * How many failed sign-ins are allowed.
 *
 * Per account, in the database (so a restart does not reset it): after 5 wrong two-factor codes
 * in a row (sent with the right password) the account is locked for 15 minutes, then twice as long
 * after each further one, up to a day.
 * Per address, in this process's memory: 20 failures in 15 minutes, whichever accounts were tried,
 * which slows down guessing across many accounts. One backend process is assumed; with several,
 * each counts on its own.
 */
export const LOGIN_LIMITS = {
  failuresBeforeLock: 5,
  firstLockMinutes: 15,
  longestLockMinutes: 24 * 60,
  failuresPerAddress: 20,
  addressWindowMinutes: 15,
} as const;

/** How long an account is locked after this many failures in a row; 0 when it is not. */
export const lockMinutesAfter = (failuresInARow: number) => {
  if (failuresInARow < LOGIN_LIMITS.failuresBeforeLock) return 0;

  const doublings = failuresInARow - LOGIN_LIMITS.failuresBeforeLock;

  return Math.min(
    LOGIN_LIMITS.firstLockMinutes * 2 ** Math.min(doublings, 20),
    LOGIN_LIMITS.longestLockMinutes,
  );
};

/** Counts failures per address over a sliding window. Holds at most `maxAddresses` addresses. */
export class AddressFailures {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly limit: number = LOGIN_LIMITS.failuresPerAddress,
    private readonly windowMs: number = LOGIN_LIMITS.addressWindowMinutes * 60 * 1000,
    private readonly maxAddresses = 10_000,
  ) {}

  isBlocked(address: string | undefined, now = Date.now()) {
    if (!address) return false;

    return this.recent(address, now).length >= this.limit;
  }

  record(address: string | undefined, now = Date.now()) {
    if (!address) return;

    const recent = this.recent(address, now);

    recent.push(now);
    // Moved to the end, so the addresses dropped first are those not seen for the longest.
    this.failures.delete(address);
    this.failures.set(address, recent);

    while (this.failures.size > this.maxAddresses) {
      const oldest = this.failures.keys().next().value as string;

      this.failures.delete(oldest);
    }
  }

  private recent(address: string, now: number) {
    return (this.failures.get(address) ?? []).filter(time => now - time < this.windowMs);
  }
}
