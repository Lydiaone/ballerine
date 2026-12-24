import { ApiKeyRepository } from './api-key.repository';

describe('ApiKeyRepository', () => {
  const NOW = new Date('2026-12-23T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /**
   * A stand-in for the table that answers as the database would for the conditions the
   * repository sends: the hash, not deleted, and not past its end.
   */
  const setup = (
    rows: Array<{ hashedKey: string; deletedAt: Date | null; validUntil: Date | null }>,
  ) => {
    const findFirst = jest.fn(({ where }) => {
      const isOpen = (row: (typeof rows)[number]) =>
        (where.OR as Array<{ validUntil: null | { gt: Date } }>).some(({ validUntil }) =>
          validUntil === null
            ? row.validUntil === null
            : row.validUntil !== null && row.validUntil > validUntil.gt,
        );

      return Promise.resolve(
        rows.find(
          row =>
            row.hashedKey === where.hashedKey && row.deletedAt === where.deletedAt && isOpen(row),
        ) ?? null,
      );
    });

    return {
      findFirst,
      repository: new ApiKeyRepository({ apiKey: { findFirst } } as never),
    };
  };
  const key = (validUntil: Date | null, deletedAt: Date | null = null) => ({
    hashedKey: 'hash-1',
    deletedAt,
    validUntil,
  });

  it('asks for a key that is not deleted and not past its end', async () => {
    const { repository, findFirst } = setup([]);

    await repository.findUnscoped('hash-1');

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          hashedKey: 'hash-1',
          deletedAt: null,
          OR: [{ validUntil: null }, { validUntil: { gt: NOW } }],
        },
      }),
    );
  });

  it('finds a key without an end, and one whose end is still ahead', async () => {
    await expect(setup([key(null)]).repository.findUnscoped('hash-1')).resolves.not.toBeNull();
    await expect(
      setup([key(new Date(NOW.getTime() + 1000))]).repository.findUnscoped('hash-1'),
    ).resolves.not.toBeNull();
  });

  it('does not find a key at or past its end', async () => {
    await expect(setup([key(NOW)]).repository.findUnscoped('hash-1')).resolves.toBeNull();
    await expect(
      setup([key(new Date(NOW.getTime() - 1000))]).repository.findUnscoped('hash-1'),
    ).resolves.toBeNull();
  });

  it('does not find a deleted key, nor another one', async () => {
    await expect(setup([key(null, NOW)]).repository.findUnscoped('hash-1')).resolves.toBeNull();
    await expect(setup([key(null)]).repository.findUnscoped('hash-2')).resolves.toBeNull();
  });
});
