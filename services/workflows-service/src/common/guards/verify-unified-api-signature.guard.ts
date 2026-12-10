import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { env } from '@/env';
import { verifySignature } from '../utils/verify-signature';

const MIN_SECRET_LENGTH = 32;

@Injectable()
export class VerifyUnifiedApiSignatureGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();

    const signature = request.headers['x-hmac-signature'] ?? '';

    if (typeof signature !== 'string') {
      throw new UnauthorizedException('Invalid signature');
    }

    const key = env.UNIFIED_API_SHARED_SECRET ?? '';

    // These endpoints need no login: the signature is their only protection. With no secret, or
    // a short one such as the example value, anyone could sign a request, so they stay closed.
    if (key.length < MIN_SECRET_LENGTH) {
      throw new UnauthorizedException('Invalid signature');
    }

    if (
      !verifySignature({
        payload: request.body,
        key,
        signature,
      })
    ) {
      throw new UnauthorizedException('Invalid signature');
    }

    return true;
  }
}
