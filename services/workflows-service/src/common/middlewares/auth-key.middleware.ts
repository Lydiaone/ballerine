import { isEmpty } from 'lodash';
import { Injectable, NestMiddleware, Scope } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';
import { ApiKeyService } from '@/customer/api-key/api-key.service';
import { isOpenToApiKey } from '@/common/api-key-scope';

@Injectable({ scope: Scope.REQUEST })
export class AuthKeyMiddleware implements NestMiddleware {
  constructor(private readonly apiKeyService: ApiKeyService, private readonly cls: ClsService) {}

  async use(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization;
    const apiKey = authHeader?.split?.(' ')?.[1];

    // An API key counts only where it is meant to be used (see isOpenToApiKey); elsewhere the
    // request goes on as one without a key. That also spares the verification page's requests,
    // which carry a link token here, the lookup of a key.
    if (apiKey && apiKey !== 'null' && isOpenToApiKey(req.originalUrl)) {
      const dbApiKey = await this.apiKeyService.find(apiKey);

      if (!dbApiKey || isEmpty(dbApiKey)) {
        return next();
      }

      const { id, name, projects, authenticationConfiguration, ...restOfCustomerProperties } =
        dbApiKey.customer;

      this.cls.set('entity', {
        customer: {
          id,
          name,
        },
        type: 'customer',
      });

      req.user = {
        customer: restOfCustomerProperties,
        projectIds: projects?.map(project => project.id),
        type: 'customer',
        // Which key it was, for the record of what the product's backend read or deleted.
        apiKeyId: dbApiKey.id,
      };
    }

    next();
  }
}
