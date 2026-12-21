import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-local';
import type { Request } from 'express';
import { AuthService } from '../auth.service';
import { IAuthStrategy } from '@/auth/types';
import { UserInfo } from '@/user/user-info';

@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy) implements IAuthStrategy {
  constructor(protected readonly authService: AuthService) {
    super({
      usernameField: 'email',
      passReqToCallback: true,
    });
  }

  async validate(req: Request, email: string, password: string): Promise<UserInfo> {
    const code: unknown = req.body?.code;
    const user = await this.authService.authenticateUserByPassword(email, password, {
      code: typeof code === 'string' && code ? code.trim() : undefined,
      address: req.ip,
    });

    if (!user) {
      throw new UnauthorizedException();
    }

    return user;
  }
}
