import { CustomerService } from './customer.service';

describe('CustomerService.create', () => {
  const setup = () => {
    const repository = {
      create: jest.fn().mockResolvedValue({ id: 'customer-1', config: {} }),
    };
    const service = new CustomerService(
      repository as never,
      {
        $transaction: (run: (transaction: unknown) => unknown) => run({}),
      } as never,
      { trackSafe: jest.fn() } as never,
      {} as never,
    );

    return { service, repository };
  };

  const customer = { name: 'customer-1', displayName: 'Customer 1' };

  it('keeps the API keys the caller supplies', async () => {
    const { service, repository } = setup();
    const apiKeys = { create: { hashedKey: 'hash-of-the-known-key' } };

    await service.create({ data: { ...customer, apiKeys } } as never);

    expect(repository.create.mock.calls[0][0].data.apiKeys).toEqual(apiKeys);
  });

  it('takes only a new key from the caller, never a link to keys that already exist', async () => {
    const { service, repository } = setup();
    const apiKeys = {
      create: { hashedKey: 'hash-of-the-known-key', customerId: 'another-customer' },
      connect: { id: 'key-of-another-customer' },
    };

    await service.create({ data: { ...customer, apiKeys } } as never);

    expect(repository.create.mock.calls[0][0].data.apiKeys).toEqual({
      create: { hashedKey: 'hash-of-the-known-key' },
    });
  });

  it.each([
    ['a date', new Date('2030-01-01T00:00:00.000Z')],
    ['a text, as a request body carries it', '2030-01-01T00:00:00.000Z'],
  ])("keeps the expiry of the caller's key given as %s", async (_name, validUntil) => {
    const { service, repository } = setup();

    await service.create({
      data: { ...customer, apiKeys: { create: { hashedKey: 'hash', validUntil } } },
    } as never);

    expect(repository.create.mock.calls[0][0].data.apiKeys.create.validUntil).toEqual(
      new Date('2030-01-01T00:00:00.000Z'),
    );
  });

  it('refuses an expiry it cannot read instead of storing a key that never expires', async () => {
    const { service, repository } = setup();

    await expect(
      service.create({
        data: { ...customer, apiKeys: { create: { hashedKey: 'hash', validUntil: 'soon' } } },
      } as never),
    ).rejects.toThrow(/not a date/);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('generates an API key when the caller only links existing keys', async () => {
    const { service, repository } = setup();

    await service.create({
      data: { ...customer, apiKeys: { connect: { id: 'key-of-another-customer' } } },
    } as never);

    const { apiKeys } = repository.create.mock.calls[0][0].data;

    expect(apiKeys).not.toHaveProperty('connect');
    expect(apiKeys.create.hashedKey.length).toBeGreaterThan(20);
  });

  it('generates an API key when the caller supplies none', async () => {
    const { service, repository } = setup();

    await service.create({ data: customer } as never);

    const { hashedKey } = repository.create.mock.calls[0][0].data.apiKeys.create;

    expect(typeof hashedKey).toBe('string');
    expect(hashedKey.length).toBeGreaterThan(20);
  });
});
