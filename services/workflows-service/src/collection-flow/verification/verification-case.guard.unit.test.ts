import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { UseCustomerAuthGuard } from '@/common/decorators/use-customer-auth-guard.decorator';
import { Public } from '@/common/decorators/public.decorator';

import { OpenToVerificationCases, VerificationCaseGuard } from './verification-case.guard';

class Routes {
  change() {
    return undefined;
  }

  @OpenToVerificationCases()
  decide() {
    return undefined;
  }

  @UseCustomerAuthGuard()
  withApiKey() {
    return undefined;
  }

  @Public()
  signedHook() {
    return undefined;
  }
}

const setup = ({ cases = 0, definitions = 0 } = {}) => {
  const prismaService = {
    workflowRuntimeData: { count: jest.fn().mockResolvedValue(cases) },
    workflowDefinition: { count: jest.fn().mockResolvedValue(definitions) },
  };
  const guard = new VerificationCaseGuard(new Reflector(), prismaService as never);
  const check = (request: Record<string, unknown>, handler: keyof Routes = 'change') =>
    guard.canActivate({
      getHandler: () => Routes.prototype[handler],
      switchToHttp: () => ({
        getRequest: () => ({ params: {}, body: {}, user: { type: 'user' }, ...request }),
      }),
    } as never);

  return { prismaService, check };
};

describe('VerificationCaseGuard', () => {
  it.each(['POST', 'PATCH', 'PUT', 'DELETE'])(
    'refuses a %s that names a verification',
    async method => {
      const { check, prismaService } = setup({ cases: 1 });

      await expect(check({ method, params: { id: 'case-1' } })).rejects.toThrow(ForbiddenException);
      expect(prismaService.workflowRuntimeData.count).toHaveBeenCalledWith({
        where: { id: { in: ['case-1'] }, workflowDefinition: { name: 'kyc_link' } },
      });
    },
  );

  it.each([
    ['the case in the address under another name', { params: { workflowRuntimeDataId: 'x' } }],
    ['the case in the body', { body: { workflowRuntimeDataId: 'x' } }],
  ])('finds %s', async (_, request) => {
    const { check } = setup({ cases: 1 });

    await expect(check({ method: 'POST', ...request })).rejects.toThrow(ForbiddenException);
  });

  it.each(['workflowId', 'workflowDefinitionId'])(
    'refuses to start a case of the verification workflow named in %s',
    async field => {
      const { check, prismaService } = setup({ definitions: 1 });

      await expect(check({ method: 'POST', body: { [field]: 'kyc-link' } })).rejects.toThrow(
        ForbiddenException,
      );
      expect(prismaService.workflowDefinition.count).toHaveBeenCalledWith({
        where: { id: { in: ['kyc-link'] }, name: 'kyc_link' },
      });
    },
  );

  it('lets a change to a case of another workflow through', async () => {
    const { check } = setup();

    await expect(check({ method: 'PATCH', params: { id: 'case-1' } })).resolves.toBe(true);
  });

  it('lets reading through without looking anything up', async () => {
    const { check, prismaService } = setup({ cases: 1 });

    await expect(check({ method: 'GET', params: { id: 'case-1' } })).resolves.toBe(true);
    expect(prismaService.workflowRuntimeData.count).not.toHaveBeenCalled();
  });

  it('lets a route through that is marked as open to verifications', async () => {
    const { check, prismaService } = setup({ cases: 1 });

    await expect(check({ method: 'PATCH', params: { id: 'case-1' } }, 'decide')).resolves.toBe(
      true,
    );
    expect(prismaService.workflowRuntimeData.count).not.toHaveBeenCalled();
  });

  it.each([
    ['the case in the address as workflowId', { params: { workflowId: 'x' } }, { cases: 1 }],
    [
      'the definition in the address',
      { params: { workflow_definition_id: 'kyc-link' } },
      { definitions: 1 },
    ],
    ['the definition a copy is made of', { body: { id: 'kyc-link' } }, { definitions: 1 }],
    // An id is whatever was stored as one; nothing is let through for how it is spelled.
    ['a definition with an unusual id', { params: { id: 'kyc.link:2' } }, { definitions: 1 }],
  ])('finds %s', async (_, request, found) => {
    const { check } = setup(found);

    await expect(check({ method: 'PUT', ...request })).rejects.toThrow(ForbiddenException);
  });

  it('refuses a definition that takes the name of the verification workflow', async () => {
    const { check, prismaService } = setup();

    await expect(
      check({ method: 'POST', body: { id: 'other', name: 'kyc_link', definition: {} } }),
    ).rejects.toThrow(ForbiddenException);
    expect(prismaService.workflowDefinition.count).not.toHaveBeenCalled();
    await expect(check({ method: 'POST', body: { name: 'kyc_link_2' } })).resolves.toBe(true);
  });

  it('looks up only texts of the length of an id', async () => {
    const { check, prismaService } = setup({ cases: 1 });

    await expect(
      check({
        method: 'POST',
        params: { id: 'x'.repeat(300) },
        body: { workflowId: { in: [] }, workflowDefinitionId: '' },
      }),
    ).resolves.toBe(true);
    expect(prismaService.workflowRuntimeData.count).not.toHaveBeenCalled();
  });

  it('leaves a caller without a key to the API-key check, without a lookup', async () => {
    const { check, prismaService } = setup({ cases: 1 });

    await expect(
      check({ method: 'POST', user: undefined, params: { id: 'case-1' } }, 'withApiKey'),
    ).resolves.toBe(true);
    expect(prismaService.workflowRuntimeData.count).not.toHaveBeenCalled();
    expect(prismaService.workflowDefinition.count).not.toHaveBeenCalled();
  });

  it('still refuses a call without a login on a route that takes none, such as a hook', async () => {
    const { check } = setup({ cases: 1 });

    await expect(
      check({ method: 'POST', user: undefined, params: { id: 'case-1' } }, 'signedHook'),
    ).rejects.toThrow(ForbiddenException);
  });
});
