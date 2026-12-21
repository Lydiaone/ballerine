import { SessionExpiredException } from '@/errors';
import { SessionSerializer, TSessionPayload, isSessionTooOld } from './session-serializer';

const HOUR = 60 * 60 * 1000;

const deserialize = (serializer: SessionSerializer, session: TSessionPayload) =>
  new Promise<{ error: unknown; user: unknown }>(resolve => {
    void serializer.deserializeUser(session, (error, user) => resolve({ error, user }));
  });

describe('SessionSerializer', () => {
  const userService = { getByIdUnscoped: jest.fn() };
  const serializer = new SessionSerializer(userService as any);
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'user-1',
    email: 'reviewer@example.com',
    firstName: 'Re',
    lastName: 'Viewer',
    avatarUrl: null,
    lastActiveAt: null,
    status: 'Active',
    sessionVersion: 2,
    userToProjects: [{ projectId: 'project-1' }],
    ...overrides,
  });
  const session = (overrides: Partial<TSessionPayload> = {}): TSessionPayload => ({
    user: { id: 'user-1' },
    type: 'user',
    expires: new Date(Date.now() + HOUR),
    sessionVersion: 2,
    signedInAt: new Date(),
    ...overrides,
  });

  beforeEach(() => userService.getByIdUnscoped.mockReset());

  it('keeps the session version and the time of signing in', () => {
    let stored: TSessionPayload | undefined;

    serializer.serializeUser({ id: 'user-1', sessionVersion: 2 }, (_, value) => (stored = value));

    expect(stored).toMatchObject({ user: { id: 'user-1' }, type: 'user', sessionVersion: 2 });
    expect(Date.now() - new Date(stored!.signedInAt!).getTime()).toBeLessThan(1000);
  });

  it('lets a current session in, without the fields it checked', async () => {
    userService.getByIdUnscoped.mockResolvedValue(row());

    const { error, user } = await deserialize(serializer, session());

    expect(error).toBeNull();
    expect(user).toEqual({
      user: {
        id: 'user-1',
        email: 'reviewer@example.com',
        firstName: 'Re',
        lastName: 'Viewer',
        avatarUrl: null,
        lastActiveAt: null,
      },
      projectIds: ['project-1'],
      type: 'user',
    });
  });

  it.each([
    ['ended by sign-out or an administrator', session({ sessionVersion: 1 }), row()],
    ['from before session versions', session({ sessionVersion: undefined }), row()],
    ['of a blocked account', session(), row({ status: 'Blocked' })],
    ['of a deleted account', session(), row({ status: 'Deleted' })],
    [
      'older than the longest sign-in',
      session({ signedInAt: new Date(Date.now() - 13 * HOUR) }),
      row(),
    ],
    ['without a time of signing in', session({ signedInAt: undefined }), row()],
    ['idle too long', session({ expires: new Date(Date.now() - 1) }), row()],
  ])('ends a session %s', async (_, value, user) => {
    userService.getByIdUnscoped.mockResolvedValue(user);

    const { error, user: result } = await deserialize(serializer, value);

    expect(error).toBeInstanceOf(SessionExpiredException);
    expect(result).toBeNull();
  });
});

describe('isSessionTooOld', () => {
  it('counts from the time of signing in', () => {
    const now = Date.now();

    expect(isSessionTooOld(new Date(now - 11 * HOUR), now, 12)).toBe(false);
    expect(isSessionTooOld(new Date(now - 13 * HOUR).toISOString(), now, 12)).toBe(true);
    expect(isSessionTooOld('not a date', now, 12)).toBe(true);
  });
});
