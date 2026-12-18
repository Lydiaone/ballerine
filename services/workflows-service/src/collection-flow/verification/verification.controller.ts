import * as common from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';

import {
  type ITokenScopeWithEndUserId,
  TokenScope,
} from '@/common/decorators/token-scope.decorator';
import { disableDefaultAuth } from '@/common/disable-default-auth';
import { UseWorkflowAuthGuard } from '@/common/guards/workflow-guard/workflow-auth.decorator';

import { ConsentDto } from './consent.dto';
import { VerificationService } from './verification.service';

/** What the verification page calls with the token of its link. */
@ApiExcludeController()
@common.Controller('collection-flow')
export class VerificationController {
  constructor(private readonly verificationService: VerificationService) {}

  // Not behind the token guard: the guard turns away a link that was used, and this is where
  // the page learns that it was.
  @common.Get('/link')
  @disableDefaultAuth()
  @common.Header('Cache-Control', 'no-store')
  async getLinkState(@common.Req() request: Request) {
    const [scheme, token] = request.headers.authorization?.split(' ') ?? [];

    return await this.verificationService.getLinkState(scheme === 'Bearer' ? token : undefined);
  }

  @common.Post('/consent')
  @UseWorkflowAuthGuard()
  @common.HttpCode(204)
  async consent(
    @TokenScope() tokenScope: ITokenScopeWithEndUserId,
    @common.Body() body: ConsentDto,
  ) {
    await this.verificationService.recordConsent(tokenScope, body.version);
  }

  @common.Post('/submit')
  @UseWorkflowAuthGuard()
  @common.HttpCode(200)
  async submit(@TokenScope() tokenScope: ITokenScopeWithEndUserId) {
    return await this.verificationService.submit(tokenScope);
  }
}
