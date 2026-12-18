import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Observable } from 'rxjs';
import type { Request } from 'express';
import { Reflector } from '@nestjs/core';
import { DISABLE_DEFAULT_AUTH } from '@/common/disable-default-auth';
import { AuthenticatedEntity } from '@/types';
import { ClsService } from 'nestjs-cls';
import { AdminAuthGuard } from '@/common/guards/admin-auth.guard';

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly cls: ClsService) {}

  canActivate(context: ExecutionContext): boolean | Promise<boolean> | Observable<boolean> {
    const skipAuth = this.reflector.getAllAndOverride<boolean>(DISABLE_DEFAULT_AUTH, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (skipAuth) {
      return true;
    }

    const req = context.switchToHttp().getRequest<Request>();

    const authenticatedEntity = req.user as AuthenticatedEntity | undefined;
    // The admin key sets up customers, users and workflow definitions. It stands in for a
    // login only on the routes marked for it with AdminAuthGuard: taken everywhere, it would
    // read and write every case of every project.
    const isAdminRoute = (
      this.reflector.getAllAndMerge<unknown[]>(GUARDS_METADATA, [
        context.getHandler(),
        context.getClass(),
      ]) ?? []
    ).includes(AdminAuthGuard);

    if (
      req.isAuthenticated() ||
      !!authenticatedEntity?.customer ||
      (authenticatedEntity?.type === 'admin' && isAdminRoute)
    ) {
      this.cls.set('entity', {
        user: authenticatedEntity?.user,
        type: 'user',
      });

      return true;
    }

    throw new UnauthorizedException('Unauthorized');
  }
}
