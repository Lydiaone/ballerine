import { PassportSerializer } from '@nestjs/passport';
import { Inject } from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { UserService } from '@/user/user.service';
import { isRecordNotFoundError } from '@/prisma/prisma.util';
import { AuthenticatedEntity, TExpires } from '@/types';
import { SessionExpiredException } from '@/errors';
import { env } from '@/env';

/**
 * The session is kept in the reviewer's cookie, signed, so the server cannot delete it. It ends
 * anyway:
 * - after SESSION_EXPIRATION_IN_MINUTES without a request, and after SESSION_MAX_AGE_IN_HOURS
 *   whatever the reviewer does;
 * - when the account is no longer active;
 * - when the account's session version was raised: on sign-out (every device), and by an
 *   administrator (scripts/reviewer.ts).
 */
export type TSessionPayload = AuthenticatedEntity &
  TExpires & { sessionVersion?: number; signedInAt?: string | Date };

export const isSessionTooOld = (
  signedInAt: string | Date | undefined,
  now = Date.now(),
  maxAgeInHours = env.SESSION_MAX_AGE_IN_HOURS,
) => {
  const time = signedInAt ? new Date(signedInAt).getTime() : NaN;

  // A session from before this check has no time; it is ended too.
  return !Number.isFinite(time) || now - time > maxAgeInHours * 60 * 60 * 1000;
};

export class SessionSerializer extends PassportSerializer {
  constructor(@Inject('USER_SERVICE') private readonly userService: UserService) {
    super();
  }

  serializeUser(
    user: { id: string; sessionVersion?: number },
    done: (err: unknown, user: TSessionPayload) => void,
  ) {
    const date = new Date();
    date.setTime(date.getTime() + env.SESSION_EXPIRATION_IN_MINUTES * 60 * 1000);

    done(null, {
      user: {
        id: user.id,
      },
      expires: date,
      type: 'user',
      sessionVersion: user.sessionVersion ?? 0,
      signedInAt: new Date(),
    });
  }

  async deserializeUser(
    session: TSessionPayload,
    done: (err: unknown, user: AuthenticatedEntity | null) => void,
  ) {
    try {
      if (!session.expires || new Date(session.expires) < new Date()) {
        return done(new SessionExpiredException(`Session has expired`), null);
      }

      if (isSessionTooOld(session.signedInAt)) {
        return done(new SessionExpiredException(`Session has expired`), null);
      }

      const userResult = await this.userService.getByIdUnscoped(session.user!.id!, {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          avatarUrl: true,
          lastActiveAt: true,
          status: true,
          sessionVersion: true,
          userToProjects: { select: { projectId: true } },
        },
      });

      const { userToProjects, status, sessionVersion, ...userData } = userResult;

      if (status !== UserStatus.Active || sessionVersion !== (session.sessionVersion ?? 0)) {
        return done(new SessionExpiredException(`Session has ended`), null);
      }

      const authenticatedEntity = {
        user: userData,
        projectIds: userToProjects?.map(userToProject => userToProject.projectId) || null,
        type: 'user',
      } as AuthenticatedEntity & { projectIds: string[] | null };

      return done(null, authenticatedEntity);
    } catch (err) {
      if (!isRecordNotFoundError(err)) {
        throw err;
      }

      return done(null, null);
    }
  }
}
