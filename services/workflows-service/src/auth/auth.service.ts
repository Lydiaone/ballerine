import { randomBytes } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { UserInfo } from '@/user/user-info';
import { UserService } from '@/user/user.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { PasswordService } from './password/password.service';
import { AddressFailures, lockMinutesAfter } from './login-limits';
import { findTotpStep } from './two-factor/totp';
import { openTwoFactorSecret } from './two-factor/two-factor-secret';
import { isTwoFactorRequired } from './two-factor/sign-in-policy';
import type { JsonValue } from 'type-fest';

const CODE_LENGTH = 6;
const TRAILING_CODE = /\d{6}$/;

export class TooManySignInsException extends HttpException {
  constructor() {
    super('Too many failed sign-ins. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
  }
}

export interface ISignInAttempt {
  /** The code from the authenticator app, when the page sends it apart from the password. */
  code?: string;
  /** Where the request came from, to limit failures per address. */
  address?: string;
}

type TSignedInUser = UserInfo & { sessionVersion: number };

@Injectable()
export class AuthService {
  private readonly addressFailures = new AddressFailures();
  // Compared against when no account has the email, so that an unknown email takes as long to
  // refuse as a wrong password. Made with this deployment's bcrypt rounds, of a value nobody knows.
  private noAccountHash?: Promise<string>;

  constructor(
    private readonly userService: UserService,
    private readonly passwordService: PasswordService,
    private readonly prisma: PrismaService,
    private readonly logger: AppLoggerService,
  ) {}

  async authenticateUserById(userId: string): Promise<TSignedInUser | null> {
    const user = await this.userService.getByIdUnscoped(userId, {
      select: {
        email: true,
        status: true,
        id: true,
        firstName: true,
        lastName: true,
        roles: true,
        sessionVersion: true,
        lockedUntil: true,
      },
    });

    if (!user) return null;

    if (user.lockedUntil && user.lockedUntil > new Date()) throw new TooManySignInsException();

    return this.toSignedInUser(user);
  }

  /**
   * The reviewer, when the email, the password and (for an account with two-factor sign-in) the
   * code are right. The stock Back Office has no field for the code: it may follow the password
   * directly, as its last six digits.
   *
   * Every refusal answers the same, whatever was wrong, so it tells nothing of which accounts
   * exist or which part was right. Too many failures answer 429.
   */
  async authenticateUserByPassword(
    email: string,
    password: string,
    { code, address }: ISignInAttempt = {},
  ): Promise<TSignedInUser | null> {
    if (this.addressFailures.isBlocked(address)) {
      this.logger.warn('Sign-in refused: too many failures from this address', { address });

      throw new TooManySignInsException();
    }

    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        roles: true,
        status: true,
        password: true,
        twoFactorSecret: true,
        twoFactorLastStep: true,
        lockedUntil: true,
        sessionVersion: true,
      },
    });

    if (!user) {
      this.noAccountHash ??= this.passwordService.hash(randomBytes(32).toString('hex'));
      await this.passwordService.compare(password, await this.noAccountHash);
      this.addressFailures.record(address);
      this.logger.warn('Sign-in refused: no such account', { address });

      return null;
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      this.addressFailures.record(address);
      this.logger.warn('Sign-in refused: account locked', { userId: user.id, address });

      throw new TooManySignInsException();
    }

    const hasTwoFactor = !!user.twoFactorSecret;
    const split = hasTwoFactor && code === undefined;
    const givenPassword =
      split && TRAILING_CODE.test(password) ? password.slice(0, -CODE_LENGTH) : password;
    const givenCode = split ? password.slice(-CODE_LENGTH) : code;

    // A wrong password counts against the address only. Counted against the account, anyone who
    // knows a reviewer's email could keep them locked out; the passwords reviewer.ts makes cannot
    // be guessed anyway. The account is locked after wrong codes, which only someone with the
    // password can send.
    if (!(await this.passwordService.compare(givenPassword, user.password))) {
      this.addressFailures.record(address);
      this.logger.warn('Sign-in refused: wrong password', { userId: user.id, address });

      return null;
    }

    if (user.status !== UserStatus.Active) {
      this.logger.warn('Sign-in refused: account not active', { userId: user.id, address });

      throw new UnauthorizedException('Unauthorized');
    }

    let step: number | null = null;

    if (user.twoFactorSecret) {
      let secret: string;

      try {
        secret = openTwoFactorSecret(user.id, user.twoFactorSecret);
      } catch {
        this.logger.error(
          'Sign-in failed: the two-factor secret of this account could not be read. ' +
            'Give the reviewer a new one with scripts/reviewer.ts reset.',
          { userId: user.id, address },
        );

        return null;
      }

      step = findTotpStep(secret, givenCode ?? '', { lastStep: user.twoFactorLastStep });

      if (step === null) {
        await this.recordFailure(user.id, address, 'wrong two-factor code');

        return null;
      }
    } else if (isTwoFactorRequired()) {
      this.logger.warn('Sign-in refused: two-factor sign-in is not set up for this account', {
        userId: user.id,
        address,
      });

      throw new UnauthorizedException('Unauthorized');
    }

    // Conditional, so that the same code sent twice at once lets only one of them in.
    const { count } = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        ...(step === null
          ? {}
          : { OR: [{ twoFactorLastStep: null }, { twoFactorLastStep: { lt: step } }] }),
      },
      data: {
        failedLoginCount: 0,
        lockedUntil: null,
        ...(step === null ? {} : { twoFactorLastStep: step }),
      },
    });

    if (count === 0) {
      await this.recordFailure(user.id, address, 'two-factor code already used');

      return null;
    }

    this.logger.log('Signed in', { userId: user.id, address });

    return this.toSignedInUser(user);
  }

  /** Ends every session of the reviewer, on every device. */
  async endSessions(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { sessionVersion: { increment: 1 } },
      select: { id: true },
    });
  }

  private async recordFailure(userId: string, address: string | undefined, reason: string) {
    this.addressFailures.record(address);

    const { failedLoginCount } = await this.prisma.user.update({
      where: { id: userId },
      data: { failedLoginCount: { increment: 1 } },
      select: { failedLoginCount: true },
    });
    const lockMinutes = lockMinutesAfter(failedLoginCount);

    if (lockMinutes > 0) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { lockedUntil: new Date(Date.now() + lockMinutes * 60 * 1000) },
        select: { id: true },
      });
    }

    this.logger.warn(`Sign-in refused: ${reason}`, {
      userId,
      address,
      failedLoginCount,
      ...(lockMinutes > 0 ? { lockedForMinutes: lockMinutes } : {}),
    });
  }

  private toSignedInUser(user: {
    status: UserStatus;
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    roles: JsonValue;
    sessionVersion: number;
  }): TSignedInUser {
    if (user.status !== UserStatus.Active) {
      throw new UnauthorizedException('Unauthorized');
    }

    const { id, email, firstName, lastName, roles, sessionVersion } = user;

    return { id, email, firstName, lastName, roles: roles as string[], sessionVersion };
  }
}
