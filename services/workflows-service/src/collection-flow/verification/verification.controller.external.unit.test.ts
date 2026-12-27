import { NotFoundException } from '@nestjs/common';

import { TooManyDetailsReadsException } from './details-read-limit';
import { VerificationControllerExternal } from './verification.controller.external';

const PROJECT_ID = 'project-1';

const setup = () => {
  const verificationService = {
    getDetails: jest.fn().mockResolvedValue({ id: 'case-1' }),
    listForUser: jest.fn().mockResolvedValue([{ id: 'case-1' }]),
  };
  const erasureService = {
    eraseVerification: jest.fn().mockResolvedValue(undefined),
    eraseUser: jest.fn().mockResolvedValue({ deleted: 1 }),
  };
  const response = { setHeader: jest.fn(), status: jest.fn() };
  const controller = new VerificationControllerExternal(
    verificationService as never,
    erasureService as never,
  );

  return { controller, verificationService, erasureService, response };
};

describe('VerificationControllerExternal', () => {
  describe('the details of a verification', () => {
    it('are read as the product, with the API key the request came with', async () => {
      const { controller, verificationService, response } = setup();

      await expect(
        controller.getDetails('case-1', PROJECT_ID, 'key-1', response as never),
      ).resolves.toEqual({ id: 'case-1' });
      expect(verificationService.getDetails).toHaveBeenCalledWith('case-1', PROJECT_ID, {
        type: 'product',
        id: 'key-1',
      });
      expect(response.setHeader).not.toHaveBeenCalled();
    });

    it('are read as the product without an id when the request names no key', async () => {
      const { controller, verificationService, response } = setup();

      await controller.getDetails('case-1', PROJECT_ID, undefined, response as never);

      expect(verificationService.getDetails).toHaveBeenCalledWith('case-1', PROJECT_ID, {
        type: 'product',
      });
    });

    it('say when to ask again once they were read too often', async () => {
      const { controller, verificationService, response } = setup();

      verificationService.getDetails.mockRejectedValue(new TooManyDetailsReadsException(900));

      await expect(
        controller.getDetails('case-1', PROJECT_ID, 'key-1', response as never),
      ).rejects.toBeInstanceOf(TooManyDetailsReadsException);
      expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '900');
    });

    it('pass any other refusal on as it is', async () => {
      const { controller, verificationService, response } = setup();

      verificationService.getDetails.mockRejectedValue(new NotFoundException());

      await expect(
        controller.getDetails('case-1', PROJECT_ID, 'key-1', response as never),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(response.setHeader).not.toHaveBeenCalled();
    });
  });

  describe("a user's verifications", () => {
    it('are looked up by the id the product has of the person, in the project of the key', async () => {
      const { controller, verificationService } = setup();

      await expect(controller.list({ userId: 'user-42' } as never, PROJECT_ID)).resolves.toEqual([
        { id: 'case-1' },
      ]);
      expect(verificationService.listForUser).toHaveBeenCalledWith('user-42', PROJECT_ID);
    });
  });

  describe('a deletion', () => {
    it('of a verification is recorded with the API key that asked for it', async () => {
      const { controller, erasureService } = setup();

      await controller.delete('case-1', PROJECT_ID, 'key-1');

      expect(erasureService.eraseVerification).toHaveBeenCalledWith('case-1', PROJECT_ID, {
        type: 'product',
        id: 'key-1',
      });
    });

    it('of everything about a user is recorded with it too', async () => {
      const { controller, erasureService } = setup();

      await expect(
        controller.deleteUser({ userId: 'user-42' } as never, PROJECT_ID, 'key-1'),
      ).resolves.toEqual({ deleted: 1 });
      expect(erasureService.eraseUser).toHaveBeenCalledWith('user-42', PROJECT_ID, {
        type: 'product',
        id: 'key-1',
      });
    });
  });
});
