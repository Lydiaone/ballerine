import { createHash, timingSafeEqual } from 'node:crypto';

import { Injectable, NestMiddleware, Scope } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { env } from '@/env';
import { ClsService } from 'nestjs-cls';

// Compared through hashes: the same length whatever was sent, and in a time that does not
// depend on how much of the key was right.
const isSameKey = (sent: string, key: string) =>
  timingSafeEqual(
    createHash('sha256').update(sent).digest(),
    createHash('sha256').update(key).digest(),
  );

@Injectable({ scope: Scope.REQUEST })
export class AdminKeyMiddleware implements NestMiddleware {
  constructor(private readonly cls: ClsService) {}

  use(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization;
    const apiKey = authHeader?.split?.(' ')?.[1];

    if (!!apiKey && !!env.ADMIN_API_KEY && isSameKey(apiKey, env.ADMIN_API_KEY)) {
      const entity = {
        projectIds: ['*'],
        type: 'admin',
      };

      this.cls.set('entity', entity);

      // @ts-expect-error
      req.user = entity;
    }

    next();
  }
}
