import { Prisma } from '@prisma/client';

import { WorkflowTokenService } from './workflow-token.service';

const PROJECT_ID = 'project-1';
const TOKEN = { token: 'token-1', workflowRuntimeDataId: 'case-1' };

describe('WorkflowTokenService.create', () => {
  const setup = (uiDefinitionLookup: () => Promise<unknown>) => {
    const workflowTokenRepository = {
      create: jest.fn().mockResolvedValue(TOKEN),
      count: jest.fn().mockResolvedValue(0),
    };
    const workflowRuntimeDataRepository = {
      findById: jest.fn().mockResolvedValue({ workflowDefinitionId: 'kyc', context: {} }),
      updateStateById: jest.fn().mockResolvedValue({}),
    };
    const service = new WorkflowTokenService(
      {
        getByProjectId: jest.fn().mockResolvedValue({ displayName: 'Customer' }),
      } as never,
      {
        getByWorkflowDefinitionId: jest.fn().mockImplementation(uiDefinitionLookup),
      } as never,
      workflowTokenRepository as never,
      workflowRuntimeDataRepository as never,
    );

    return { service, workflowRuntimeDataRepository };
  };

  const create = (service: WorkflowTokenService) =>
    service.create(PROJECT_ID, {
      workflowRuntimeDataId: TOKEN.workflowRuntimeDataId,
      endUserId: 'end-user-1',
      expiresAt: new Date(),
    });

  it('returns the first token of a workflow that has no collection-flow screens', async () => {
    // What Prisma raises when the UI definition does not exist.
    const { service, workflowRuntimeDataRepository } = setup(() =>
      Promise.reject(
        new Prisma.PrismaClientKnownRequestError('No UiDefinition found', {
          code: 'P2025',
          clientVersion: 'test',
        }),
      ),
    );

    await expect(create(service)).resolves.toEqual(TOKEN);

    expect(workflowRuntimeDataRepository.updateStateById).toHaveBeenCalledTimes(1);
  });

  it('keeps the token out of the case, which reviewers see and webhooks carry', async () => {
    const { service, workflowRuntimeDataRepository } = setup(() => Promise.resolve(null));

    await create(service);

    const [, , update] = workflowRuntimeDataRepository.updateStateById.mock.calls[0];

    expect(JSON.stringify(update)).not.toContain(TOKEN.token);
  });

  it('still fails when the UI definition cannot be read for another reason', async () => {
    const { service } = setup(() => Promise.reject(new Error('connection lost')));

    await expect(create(service)).rejects.toThrow('connection lost');
  });
});
