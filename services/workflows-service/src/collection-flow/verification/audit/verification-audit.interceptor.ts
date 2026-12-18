import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';

import { PrismaService } from '@/prisma/prisma.service';
import type { AuthenticatedEntityWithProjects } from '@/types';

import { KYC_LINK_WORKFLOW_NAME } from '../verification.consts';
import {
  ActorType,
  AuditAction,
  IAuditEvent,
  TAuditAction,
  VerificationAuditService,
} from './verification-audit.service';

type TViewed = 'case' | 'photo' | 'person' | 'people';

// The Back Office's reads that show a verification, one of its photos or its person, by the
// method and the end of the route they match (the global prefix and version come before).
const VIEWS: Array<{ method: string; route: RegExp; viewed: TViewed; action: TAuditAction }> = [
  {
    method: 'GET',
    route: /\/internal\/workflows\/:id$/,
    viewed: 'case',
    action: AuditAction.VIEWED,
  },
  // A reviewer's change to a document is answered with the whole case.
  {
    method: 'PATCH',
    route: /\/internal\/workflows\/:id\/(documents|decision)\/:documentId$/,
    viewed: 'case',
    action: AuditAction.VIEWED,
  },
  {
    method: 'GET',
    route: /\/internal\/storage\/:id$/,
    viewed: 'photo',
    action: AuditAction.PHOTO_VIEWED,
  },
  {
    method: 'GET',
    route: /\/internal\/storage\/content\/:id$/,
    viewed: 'photo',
    action: AuditAction.PHOTO_VIEWED,
  },
  {
    method: 'GET',
    route: /\/internal\/end-users\/:id$/,
    viewed: 'person',
    action: AuditAction.PERSON_VIEWED,
  },
  // Several people's records at once, by the ids in the body.
  {
    method: 'POST',
    route: /\/external\/end-users\/by-ids$/,
    viewed: 'people',
    action: AuditAction.PERSON_VIEWED,
  },
];
// More people than this in one request are refused rather than recorded in part.
const MAX_PEOPLE = 200;

const isVerification = { workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME } };
// More verifications than this of one person are not expected; the record names the first ones.
const MAX_PERSON_VERIFICATIONS = 50;

/**
 * Records each time a reviewer opens a verification, one of its photos or the person's record.
 *
 * Recorded before the request is served, and the request is not served if that fails: a photo
 * is sent as it is read, so there is no later point at which a failure could still stop it.
 * Requests about anything other than a verification pass without a record.
 */
@Injectable()
export class VerificationAuditInterceptor implements NestInterceptor {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: VerificationAuditService,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest<Request>();
    const routePath: unknown = request.route?.path;
    const view =
      typeof routePath === 'string'
        ? VIEWS.find(({ method, route }) => method === request.method && route.test(routePath))
        : undefined;
    const user = request.user as AuthenticatedEntityWithProjects | undefined;

    if (!view || user?.type !== 'user' || !user.user?.id) return next.handle();

    const ids = this.getIds(view.viewed, request);

    if (!ids.length) return next.handle();

    const actor = { type: ActorType.REVIEWER, id: String(user.user.id) };
    const views = await this.findViews(view, ids, user.projectIds ?? []);

    if (!views.length) return next.handle();

    await this.auditService.record(views.map((entry): IAuditEvent => ({ ...entry, actor })));

    return next.handle();
  }

  /** What the request reads: the id in its address, or for several people the ids it sends. */
  private getIds(viewed: TViewed, request: Request) {
    if (viewed !== 'people') {
      const id = request.params?.id;

      return typeof id === 'string' && id ? [id] : [];
    }

    const ids: unknown = (request.body as { ids?: unknown } | undefined)?.ids;

    if (!Array.isArray(ids)) return [];

    const strings = ids.filter((id): id is string => typeof id === 'string' && id.length > 0);

    if (strings.length > MAX_PEOPLE) {
      throw new BadRequestException(`At most ${MAX_PEOPLE} people can be read at once.`);
    }

    return strings;
  }

  /** The entries to record: one for each verification the thing being read is part of. */
  private async findViews(
    view: (typeof VIEWS)[number],
    ids: string[],
    projectIds: Array<string | null>,
  ): Promise<Array<Omit<IAuditEvent, 'actor'>>> {
    const projectId = { in: projectIds.filter((value): value is string => Boolean(value)) };
    const select = { id: true, projectId: true, endUserId: true } as const;
    const id = ids[0] as string;
    const entry = (
      verification: { id: string; projectId: string },
      action: TAuditAction,
      detail?: IAuditEvent['detail'],
    ) => ({
      projectId: verification.projectId,
      verificationId: verification.id,
      action,
      ...(detail && { detail }),
    });
    const ofPeople = async (endUserIds: string[], viaCaseId?: string) =>
      (
        await this.prismaService.workflowRuntimeData.findMany({
          where: { endUserId: { in: endUserIds }, projectId, ...isVerification },
          select,
          take: MAX_PERSON_VERIFICATIONS * endUserIds.length,
        })
      ).map(verification =>
        entry(verification, AuditAction.PERSON_VIEWED, {
          endUserId: verification.endUserId as string,
          ...(viaCaseId && { viaCaseId }),
        }),
      );

    if (view.viewed === 'case') {
      const opened = await this.prismaService.workflowRuntimeData.findFirst({
        where: { id, projectId },
        select: { ...select, workflowDefinition: { select: { name: true } } },
      });

      if (!opened) return [];

      if (opened.workflowDefinition?.name === KYC_LINK_WORKFLOW_NAME) {
        return [entry(opened, view.action)];
      }

      // A case of another workflow shows its person's record too: when that is a person who was
      // verified, it is recorded as their record being opened, naming the case it was seen in.
      return opened.endUserId ? await ofPeople([opened.endUserId], opened.id) : [];
    }

    if (view.viewed === 'person' || view.viewed === 'people') return await ofPeople(ids);

    // A photo of a verification is a file of one of its documents. One that was replaced is no
    // longer linked to the document, but is still kept under the document's id; uploads before
    // that kept a copy under the person's id.
    const file = await this.prismaService.file.findFirst({
      where: { id, projectId },
      select: {
        userId: true,
        documentFiles: { select: { document: { select: { workflowRuntimeDataId: true } } } },
      },
    });

    if (!file) return [];

    const caseIds = file.documentFiles
      .map(({ document }) => document.workflowRuntimeDataId)
      .filter((caseId): caseId is string => Boolean(caseId));
    const verifications = await this.prismaService.workflowRuntimeData.findMany({
      where: {
        projectId,
        ...isVerification,
        OR: [
          { id: { in: caseIds } },
          { documents: { some: { id: file.userId } } },
          ...(file.userId ? [{ endUserId: file.userId }] : []),
        ],
      },
      select,
      take: MAX_PERSON_VERIFICATIONS,
    });

    return verifications.map(verification => entry(verification, view.action, { fileId: id }));
  }
}
