import { VerificationAuditService } from './verification-audit.service';

describe('VerificationAuditService', () => {
  const setup = (found: Array<{ createdAt: Date }> = []) => {
    const verificationAuditEvent = {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue(found),
    };

    return {
      verificationAuditEvent,
      service: new VerificationAuditService({ verificationAuditEvent } as never),
    };
  };

  describe('record', () => {
    it('stores who did what to which verification, with the id of a key or reviewer', async () => {
      const { service, verificationAuditEvent } = setup();

      await service.record([
        {
          projectId: 'project-1',
          verificationId: 'case-1',
          action: 'verification.details_read',
          actor: { type: 'product', id: 'key-1' },
        },
        {
          projectId: 'project-1',
          verificationId: 'case-1',
          action: 'verification.decided_automatically',
          actor: { type: 'system' },
          detail: { outcome: 'review' },
        },
      ]);

      expect(verificationAuditEvent.createMany).toHaveBeenCalledWith({
        data: [
          {
            projectId: 'project-1',
            verificationId: 'case-1',
            action: 'verification.details_read',
            actorType: 'product',
            actorId: 'key-1',
          },
          {
            projectId: 'project-1',
            verificationId: 'case-1',
            action: 'verification.decided_automatically',
            actorType: 'system',
            actorId: null,
            detail: { outcome: 'review' },
          },
        ],
      });
    });

    it('writes nothing for nothing', async () => {
      const { service, verificationAuditEvent } = setup();

      await service.record([]);

      expect(verificationAuditEvent.createMany).not.toHaveBeenCalled();
    });
  });

  describe('findTimes', () => {
    const since = new Date('2026-12-23T11:00:00.000Z');
    const times = [new Date('2026-12-23T11:50:00.000Z'), new Date('2026-12-23T11:10:00.000Z')];

    it('asks for the latest entries of that action on that verification, newest first', async () => {
      const { service, verificationAuditEvent } = setup(times.map(createdAt => ({ createdAt })));

      await expect(
        service.findTimes({
          projectId: 'project-1',
          verificationId: 'case-1',
          action: 'verification.details_read',
          since,
          take: 60,
        }),
      ).resolves.toEqual(times);
      expect(verificationAuditEvent.findMany).toHaveBeenCalledWith({
        where: {
          projectId: 'project-1',
          verificationId: 'case-1',
          action: 'verification.details_read',
          createdAt: { gt: since },
        },
        select: { createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 60,
      });
    });
  });
});
