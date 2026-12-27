import * as common from '@nestjs/common';
import * as swagger from '@nestjs/swagger';
import type { Response } from 'express';

import { CurrentApiKeyId } from '@/common/decorators/current-api-key-id.decorator';
import { CurrentProject } from '@/common/decorators/current-project.decorator';
import { UseCustomerAuthGuard } from '@/common/decorators/use-customer-auth-guard.decorator';
import type { TProjectId } from '@/types';

import { ActorType, type IActor } from './audit/verification-audit.service';
import { CreateVerificationDto, LinkOptionsDto, UserIdQueryDto } from './create-verification.dto';
import { TooManyDetailsReadsException } from './details-read-limit';
import { VerificationErasureService } from './erasure/verification-erasure.service';
import { VerificationService } from './verification.service';

/** The product's backend, as the audit log names it: by the API key it used. */
const toProductActor = (apiKeyId: string | undefined): IActor => ({
  type: ActorType.PRODUCT,
  ...(apiKeyId && { id: apiKeyId }),
});

/**
 * What a product's backend calls, with its API key, to verify one of its users: create a
 * verification and get the link to open in the app or send to the user.
 */
@swagger.ApiBearerAuth()
@swagger.ApiTags('Verifications')
@common.Controller('external/verifications')
export class VerificationControllerExternal {
  constructor(
    private readonly verificationService: VerificationService,
    private readonly erasureService: VerificationErasureService,
  ) {}

  @common.Post()
  @UseCustomerAuthGuard()
  @swagger.ApiOperation({
    summary:
      'Creates an identity verification for one of your users and returns the link that opens it. While the user has a verification they have not handed in, the same verification is returned with a new link (200 instead of 201) and the earlier link stops working.',
  })
  @swagger.ApiCreatedResponse({ description: 'A new verification and its link.' })
  @swagger.ApiOkResponse({ description: 'The open verification of this user, with a new link.' })
  @swagger.ApiConflictResponse({
    description: 'The user has a verification that is waiting for a decision.',
  })
  async create(
    @common.Body() body: CreateVerificationDto,
    @CurrentProject() projectId: TProjectId,
    @common.Res({ passthrough: true }) response: Response,
  ) {
    const { created, ...verification } = await this.verificationService.create(
      {
        userId: body.userId,
        firstName: body.firstName,
        lastName: body.lastName,
        email: body.email,
        returnUrl: body.returnUrl,
        linkTtlMinutes: body.linkTtlMinutes,
      },
      projectId,
    );

    response.status(created ? common.HttpStatus.CREATED : common.HttpStatus.OK);

    return verification;
  }

  @common.Get()
  @UseCustomerAuthGuard()
  @swagger.ApiOperation({
    summary:
      'The verifications of one of your users, the newest first, each as GET /:id gives it: its id, where it stands and when it was created. For a server that kept its own id of the person and not the id of the verification; one taken over from an earlier provider is in the list like any other. A user without a verification has an empty list. At most the newest 50.',
  })
  @swagger.ApiOkResponse({ description: 'The verifications of this user; none is an empty list.' })
  async list(@common.Query() query: UserIdQueryDto, @CurrentProject() projectId: TProjectId) {
    return await this.verificationService.listForUser(query.userId, projectId);
  }

  @common.Get(':id')
  @UseCustomerAuthGuard()
  @swagger.ApiOkResponse({ description: 'The verification and where it stands.' })
  @swagger.ApiNotFoundResponse()
  async get(@common.Param('id') id: string, @CurrentProject() projectId: TProjectId) {
    return await this.verificationService.get(id, projectId);
  }

  @common.Get(':id/details')
  @UseCustomerAuthGuard()
  // Data about a person: nothing between here and the product's server keeps a copy.
  @common.Header('Cache-Control', 'no-store')
  @swagger.ApiOperation({
    summary:
      'Where the verification stands and what it holds about the person: the name, date of birth and document data read from their document, their consent, what was decided and what the checks found, with the fields a reviewer corrected named. Without the photos. The document is read after it is handed in: until then, and for photos the checks have not seen yet, the values and checks are null. Only an approved verification says the data belongs to the person who handed it in. A verification taken over from an earlier provider names it in importedFrom; its decision and values come from that provider, and its checks are null. Each read that is given out is recorded in the audit log with the API key that made it; one verification is given out about 60 times an hour, after which the answer is 429.',
  })
  @swagger.ApiOkResponse({ description: 'The verification with the data about the person.' })
  @swagger.ApiNotFoundResponse({ description: 'No such verification, or it was deleted.' })
  @swagger.ApiTooManyRequestsResponse({
    description:
      'This verification was read 60 times within an hour. Retry-After says in how many seconds the next read is allowed.',
  })
  async getDetails(
    @common.Param('id') id: string,
    @CurrentProject() projectId: TProjectId,
    @CurrentApiKeyId() apiKeyId: string | undefined,
    @common.Res({ passthrough: true }) response: Response,
  ) {
    try {
      return await this.verificationService.getDetails(id, projectId, toProductActor(apiKeyId));
    } catch (error) {
      if (error instanceof TooManyDetailsReadsException) {
        response.setHeader('Retry-After', String(error.retryAfterSeconds));
      }

      throw error;
    }
  }

  @common.Post(':id/link')
  @UseCustomerAuthGuard()
  @common.HttpCode(200)
  @swagger.ApiOperation({
    summary:
      'A new link for a verification the user has not handed in yet, for example after the earlier link expired. Earlier links stop working.',
  })
  @swagger.ApiOkResponse({ description: 'The new link.' })
  @swagger.ApiNotFoundResponse()
  @swagger.ApiConflictResponse({ description: 'The verification does not wait for the user.' })
  async createLink(
    @common.Param('id') id: string,
    @common.Body() body: LinkOptionsDto,
    @CurrentProject() projectId: TProjectId,
  ) {
    return await this.verificationService.createLink(id, body.linkTtlMinutes, projectId);
  }

  @common.Delete(':id')
  @UseCustomerAuthGuard()
  @common.HttpCode(204)
  @swagger.ApiOperation({
    summary:
      'Deletes a verification: its photos, what was read from them, its links and status messages, and the record of the person once no other verification of theirs is left. It cannot be undone. Only an audit entry with ids remains.',
  })
  @swagger.ApiNoContentResponse({ description: 'Deleted.' })
  @swagger.ApiNotFoundResponse({ description: 'No such verification, or it was deleted already.' })
  @swagger.ApiServiceUnavailableResponse({
    description: 'The photos could not all be deleted, and nothing else was. Try again later.',
  })
  async delete(
    @common.Param('id') id: string,
    @CurrentProject() projectId: TProjectId,
    @CurrentApiKeyId() apiKeyId: string | undefined,
  ) {
    await this.erasureService.eraseVerification(id, projectId, toProductActor(apiKeyId));
  }

  @common.Delete()
  @UseCustomerAuthGuard()
  @common.HttpCode(200)
  @swagger.ApiOperation({
    summary:
      'Deletes everything kept about one of your users: each of their verifications, as DELETE /:id does, and their record. For a request to erase a person. It cannot be undone.',
  })
  @swagger.ApiOkResponse({ description: 'Deleted; says how many verifications there were.' })
  @swagger.ApiNotFoundResponse({ description: 'Nothing is kept about this user.' })
  @swagger.ApiServiceUnavailableResponse({
    description: 'The photos could not all be deleted. Try again later.',
  })
  async deleteUser(
    @common.Query() query: UserIdQueryDto,
    @CurrentProject() projectId: TProjectId,
    @CurrentApiKeyId() apiKeyId: string | undefined,
  ) {
    return await this.erasureService.eraseUser(query.userId, projectId, toProductActor(apiKeyId));
  }
}
