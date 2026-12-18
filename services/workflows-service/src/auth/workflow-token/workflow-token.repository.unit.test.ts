import { isTokenFormat, WorkflowTokenRepository } from './workflow-token.repository';

const TOKEN = '0b7a6f0e-3a55-4d3e-9a51-1f0a8c2d4e6f';

describe('WorkflowTokenRepository', () => {
  const setup = () => {
    const workflowRuntimeDataToken = {
      findFirst: jest.fn().mockResolvedValue({ token: TOKEN }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };

    return {
      workflowRuntimeDataToken,
      repository: new WorkflowTokenRepository({ workflowRuntimeDataToken } as never),
    };
  };

  it.each(['not-a-token', "x'--", '', 'null', `${TOKEN}0`, ` ${TOKEN}`])(
    'answers "no such token" for %p without asking the database',
    async text => {
      const { repository, workflowRuntimeDataToken } = setup();

      await expect(repository.findByTokenUnscoped(text)).resolves.toBeNull();
      await expect(repository.findByTokenWithExpiredUnscoped(text)).resolves.toBeNull();
      await expect(repository.deleteByTokenUnscoped(text)).resolves.toEqual({ count: 0 });
      expect(workflowRuntimeDataToken.findFirst).not.toHaveBeenCalled();
      expect(workflowRuntimeDataToken.updateMany).not.toHaveBeenCalled();
    },
  );

  it('looks up a value that has the form of a token', async () => {
    const { repository, workflowRuntimeDataToken } = setup();

    await expect(repository.findByTokenWithExpiredUnscoped(TOKEN)).resolves.toEqual({
      token: TOKEN,
    });
    expect(workflowRuntimeDataToken.findFirst).toHaveBeenCalledWith({
      where: { token: TOKEN, deletedAt: null },
    });
  });

  it('tells a token from other values', () => {
    expect(isTokenFormat(TOKEN)).toBe(true);
    expect(isTokenFormat(TOKEN.toUpperCase())).toBe(true);
    expect(isTokenFormat(undefined)).toBe(false);
    expect(isTokenFormat(['a'])).toBe(false);
  });
});
