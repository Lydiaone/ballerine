import { UnauthorizedException } from '@nestjs/common';
import { mock } from 'jest-mock-extended';
import { AuthService } from '../auth.service';
import { MagicLinkStrategy } from './magic-link.strategy';
import { TEST_USER } from '../tests/constants';

describe('Testing the magicLinkStrategy.validate()', () => {
  const TEST_USER_ID = 'uid-012345';

  const authService = mock<AuthService>();
  const magicLinkStrategy = new MagicLinkStrategy(authService);

  const savedFlag = process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR;

  beforeEach(() => {
    authService.authenticateUserById.mockClear();
    process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR = 'true';
  });

  afterAll(() => {
    if (savedFlag === undefined) delete process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR;
    else process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR = savedFlag;
  });

  it('is refused where reviewers sign in with two factors', async () => {
    delete process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR;
    authService.authenticateUserById.mockReturnValue(Promise.resolve(TEST_USER as any));

    await expect(magicLinkStrategy.validate({ sub: TEST_USER_ID })).rejects.toThrowError(
      UnauthorizedException,
    );
    expect(authService.authenticateUserById).not.toHaveBeenCalled();
  });

  it('should return the user', async () => {
    //ARRANGE
    authService.authenticateUserById
      .calledWith(TEST_USER_ID)
      .mockReturnValue(Promise.resolve(TEST_USER as any));
    //ACT
    const result = await magicLinkStrategy.validate({ sub: TEST_USER_ID });
    //ASSERT
    expect(result).toBe(TEST_USER);
  });

  it('should throw error if there is not valid user', async () => {
    //ARRANGE
    authService.authenticateUserById.mockReturnValue(Promise.resolve(null));
    //ACT
    const result = magicLinkStrategy.validate({ sub: 'bad-id' });

    //ASSERT
    return expect(result).rejects.toThrowError(UnauthorizedException);
  });
});
