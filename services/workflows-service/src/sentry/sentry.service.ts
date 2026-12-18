import { ClsService } from 'nestjs-cls';
import { HttpException, Injectable } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import type { Request } from 'express';

type TEntity = {
  type?: unknown;
  id?: unknown;
  user?: { id?: unknown } | null;
  customer?: { id?: unknown } | null;
  endUser?: { endUserId?: unknown } | null;
  endUserId?: unknown;
};

const asId = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;

/**
 * Who made the request, as Sentry is told: a kind and an id. Never the record itself, which holds
 * a reviewer's name and email, or for the verification page the link's token.
 */
export const toSentryUser = (entity: unknown): Sentry.User | undefined => {
  if (!entity || typeof entity !== 'object') return undefined;

  const { type, user, customer, endUser, endUserId } = entity as TEntity;
  const id = asId(user?.id) ?? asId(customer?.id) ?? asId(endUser?.endUserId) ?? asId(endUserId);
  const kind = asId(type) ?? (endUserId !== undefined ? 'endUser' : undefined);

  if (!id && !kind) return undefined;

  return { id: [kind, id].filter(Boolean).join(':') };
};

/** What Sentry is told about a request: its route without the query, and only field names. */
export const toSentryRequest = (request: Pick<Request, 'method' | 'url' | 'body'>) => ({
  origin: (request.url ?? '').split('?')[0],
  action: request.method,
  bodyFields:
    request.body && typeof request.body === 'object' && !Array.isArray(request.body)
      ? Object.keys(request.body)
      : [],
});

@Injectable()
export class SentryService {
  constructor(private readonly cls: ClsService) {}

  public captureException(error: Error | string): void {
    Sentry.withScope(scope => {
      // Its name only: an error object can carry the request it was about, with its headers.
      scope.setExtra('errorName', error instanceof Error ? error.name : 'message');

      this._setExtraData(scope);

      this._setLevel(error, scope);

      this._setUser(scope);

      error instanceof Error ? Sentry.captureException(error) : Sentry.captureMessage(error);
    });
  }

  public captureHttpException(error: Error | string, request?: Request): void {
    Sentry.withScope(scope => {
      // Its name only: an error object can carry the request it was about, with its headers.
      scope.setExtra('errorName', error instanceof Error ? error.name : 'message');

      this._setExtraData(scope, request);

      this._setLevel(error, scope);

      this._setUser(scope, request);

      error instanceof Error ? Sentry.captureException(error) : Sentry.captureMessage(error);
    });
  }

  private _setLevel(error: Error | string, scope: Sentry.Scope) {
    if (error instanceof HttpException) {
      const statusCode = error.getStatus();
      scope.setLevel(statusCode < 500 ? 'warning' : 'error');
    }
  }

  private _setExtraData(scope: Sentry.Scope, request?: Request) {
    scope.setExtra('reqId', this.cls.get('requestId'));
    scope.setExtra('assigneeId', this.cls.get('assigneeId'));
    scope.setExtra('workflowId', this.cls.get('workflowId'));

    if (request) {
      const { origin, action, bodyFields } = toSentryRequest(request);

      scope.setExtra('origin', origin);
      scope.setExtra('bodyFields', bodyFields);
      scope.setExtra('action', action);
    }
  }

  private _setUser(scope: Sentry.Scope, request?: Request) {
    let user = this.cls.get('entity');

    if (!user && request) {
      if (request.user) {
        user = request.user;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } else if ((request as any).tokenScope) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        user = (request as any).tokenScope;
      }
    }

    const sentryUser = toSentryUser(user);

    if (sentryUser) {
      scope.setUser(sentryUser);
    }
  }
}
