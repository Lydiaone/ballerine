import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import { CustomerAuthGuard } from '@/common/guards/customer-auth.guard';
import { PrismaService } from '@/prisma/prisma.service';

import { KYC_LINK_WORKFLOW_NAME } from './verification.consts';

const OPEN_TO_VERIFICATION_CASES = 'openToVerificationCases';

/** Marks a route that may change a verification; it has to apply the workflow's rules itself. */
export const OpenToVerificationCases = () => SetMetadata(OPEN_TO_VERIFICATION_CASES, true);

const READING_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const MAX_ID_LENGTH = 256;

/**
 * Keeps the general-purpose workflow routes away from verifications.
 *
 * Ballerine's workflow API lets its caller write a case directly: set its state, send it any
 * event, replace its context, start one from any definition. A verification is trusted because
 * it moves only the way its workflow says: the person hands in, the automatic checks run, a
 * reviewer decides on each document while the case is in review. So on a controller with this
 * guard, a request that changes something and names a verification, or the verification
 * workflow itself, is refused unless its route is marked @OpenToVerificationCases().
 *
 * The same holds for the workflow's definition, which says what those moves are: it is
 * installed with the service and not changed, added to or replaced through the API.
 *
 * Reading is not affected, nor is anything about other workflows.
 */
@Injectable()
export class VerificationCaseGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prismaService: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();

    if (READING_METHODS.includes(request.method)) return true;

    // Left to the route's own API-key check, which comes after this guard and refuses: otherwise
    // a caller without a key could tell from the answer whether an id is a verification. Not so
    // on a route that takes no key, such as a signed hook: it is checked here like any other.
    if (
      !request.user &&
      (this.reflector.get<unknown[]>(GUARDS_METADATA, context.getHandler()) ?? []).includes(
        CustomerAuthGuard,
      )
    ) {
      return true;
    }

    if (this.reflector.get<boolean>(OPEN_TO_VERIFICATION_CASES, context.getHandler())) return true;

    const body: Record<string, unknown> =
      typeof request.body === 'object' && request.body !== null ? request.body : {};
    const refused = new ForbiddenException(
      'A verification is changed only by the person, the automatic checks and document decisions.',
    );

    // A definition created or copied under the workflow's name would take its place.
    if (body.name === KYC_LINK_WORKFLOW_NAME) throw refused;

    // Where these routes name a case or a workflow definition.
    const ids = [
      request.params?.id,
      request.params?.workflowId,
      request.params?.workflowRuntimeDataId,
      request.params?.workflow_definition_id,
      body.id,
      body.workflowRuntimeDataId,
      body.workflowId,
      body.workflowDefinitionId,
    ].filter(
      (id): id is string => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH,
    );

    if (!ids.length) return true;

    const [cases, definitions] = await Promise.all([
      this.prismaService.workflowRuntimeData.count({
        where: { id: { in: ids }, workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME } },
      }),
      this.prismaService.workflowDefinition.count({
        where: { id: { in: ids }, name: KYC_LINK_WORKFLOW_NAME },
      }),
    ]);

    if (cases || definitions) throw refused;

    return true;
  }
}
