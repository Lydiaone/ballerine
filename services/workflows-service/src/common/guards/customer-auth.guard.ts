import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { AuthenticatedEntity } from '@/types';
import { AppLoggerService } from '../app-logger/app-logger.service';

@Injectable()
export class CustomerAuthGuard implements CanActivate {
  constructor(protected readonly logger: AppLoggerService) {}
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const user = req.user as unknown as AuthenticatedEntity;

    if (user?.type !== 'customer') {
      // Neither the headers nor the body are logged: the headers hold the API key that was
      // tried, and the body may hold a person's identity data.
      this.logger.error('Unauthorized request', {
        userType: user?.type,
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        path: req.path,
        method: req.method,
      });

      throw new UnauthorizedException('Unauthorized');
    }

    return true;
  }
}
