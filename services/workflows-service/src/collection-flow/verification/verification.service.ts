import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { CommonWorkflowStates } from '@ballerine/common';
import { Prisma, WorkflowRuntimeDataStatus } from '@prisma/client';

import { isTokenFormat } from '@/auth/workflow-token/workflow-token.repository';
import { WorkflowTokenService } from '@/auth/workflow-token/workflow-token.service';
import type { ITokenScopeWithEndUserId } from '@/common/decorators/token-scope.decorator';
import { CustomerService } from '@/customer/customer.service';
import { env } from '@/env';
import { PrismaService } from '@/prisma/prisma.service';
import { defaultPrismaTransactionOptions } from '@/prisma/prisma.util';
import type { InputJsonValue, PrismaTransaction, TProjectId } from '@/types';
import { WorkflowDefinitionRepository } from '@/workflow-defintion/workflow-definition.repository';
import { WorkflowRuntimeDataRepository } from '@/workflow/workflow-runtime-data.repository';
import { WorkflowService } from '@/workflow/workflow.service';

import {
  ActorType,
  AuditAction,
  type IActor,
  VerificationAuditService,
} from './audit/verification-audit.service';
import { VerificationChecksService } from './checks/verification-checks.service';
import { getConsent, withConsent } from './consent';
import {
  DETAILS_READ_LIMIT,
  DETAILS_READ_WINDOW_MS,
  getRetryAfterSeconds,
  TooManyDetailsReadsException,
} from './details-read-limit';
import { getRetakes } from './notifications/verification-notification';
import { isAwaitingRetake } from '../submitted-documents';
import { getReturnUrlAllowList, toAllowedReturnUrl } from './return-url';
import { isCompleteSubmission } from './submitted-verification';
import { toVerificationDetails } from './verification-details';
import {
  AWAITING_USER_STATES,
  DEFAULT_LINK_TTL_MINUTES,
  KYC_LINK_WORKFLOW_NAME,
  SUBMIT_EVENT,
  toVerificationStatus,
  VerificationStatus,
} from './verification.consts';

export interface ICreateVerification {
  userId: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  returnUrl?: string;
  linkTtlMinutes?: number;
}

export const LinkState = { OPEN: 'open', SUBMITTED: 'submitted' } as const;

export const EXPIRED_LINK_MESSAGE = 'Token has expired';

/**
 * Where the person can read how their data is handled, shown with the consent: an https address
 * from KYC_PRIVACY_NOTICE_URL, or nothing.
 */
export const getPrivacyNoticeUrl = () => {
  const value = process.env.KYC_PRIVACY_NOTICE_URL?.trim();

  if (!value) return undefined;

  try {
    const url = new URL(value);

    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
};

/** What is read of a case to say where a verification stands. */
const VERIFICATION_SELECT = {
  id: true,
  state: true,
  context: true,
  createdAt: true,
  endUser: { select: { correlationId: true, email: true } },
} satisfies Prisma.WorkflowRuntimeDataSelect;

/** How many of one user's verifications a list holds: the newest. */
export const USER_VERIFICATIONS_LIMIT = 50;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The tags a workflow definition gives one of its states. */
const getStateTags = (definition: unknown, state: string | null) => {
  const states = isRecord(definition) ? definition.states : undefined;
  const stateDefinition = isRecord(states) && state ? states[state] : undefined;
  const tags = isRecord(stateDefinition) ? stateDefinition.tags : undefined;

  return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : [];
};

const getReturnUrl = (context: unknown) => {
  const metadata = isRecord(context) ? context.metadata : undefined;
  const returnUrl = isRecord(metadata) ? metadata.returnUrl : undefined;

  if (typeof returnUrl !== 'string') return null;

  // Checked again on every read: the allow-list may have changed since the address was stored,
  // and the page sends the person wherever this says.
  try {
    return toAllowedReturnUrl(returnUrl, getReturnUrlAllowList());
  } catch {
    return null;
  }
};

const hasDocumentAwaitingRetake = (context: unknown) => {
  const documents = isRecord(context) ? context.documents : undefined;

  return (Array.isArray(documents) ? documents : []).some(isAwaitingRetake);
};

/**
 * Identity verifications as a product's backend and the verification page see them. A
 * verification is a case of the kyc_link workflow together with the link that opens it.
 *
 * A link is a token. It works while its case waits for the person, until it expires, a newer
 * link replaces it, or the person hands the verification in.
 */
@Injectable()
export class VerificationService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly workflowService: WorkflowService,
    private readonly workflowTokenService: WorkflowTokenService,
    private readonly workflowDefinitionRepository: WorkflowDefinitionRepository,
    private readonly workflowRuntimeDataRepository: WorkflowRuntimeDataRepository,
    private readonly customerService: CustomerService,
    private readonly checksService: VerificationChecksService,
    private readonly auditService: VerificationAuditService,
  ) {}

  /**
   * Creates a verification for a person and returns the link that opens it.
   *
   * A person has one open verification. Asking again while it waits for the person returns the
   * same verification with a new link; while it is being reviewed the request is refused.
   */
  async create(input: ICreateVerification, projectId: TProjectId) {
    const pageUrl = this.getPageUrl();
    const returnUrl =
      input.returnUrl === undefined
        ? undefined
        : toAllowedReturnUrl(input.returnUrl, getReturnUrlAllowList());
    const definition = await this.workflowDefinitionRepository
      // The project's own definition: one shared between projects is not installed by this
      // service and does not stand in for it.
      .findByLatestVersion(KYC_LINK_WORKFLOW_NAME, [projectId], { where: { projectId } })
      .catch(() => {
        throw new InternalServerErrorException(
          `The ${KYC_LINK_WORKFLOW_NAME} workflow is not installed for this project.`,
        );
      });

    return await this.prismaService.$transaction(async transaction => {
      // Two requests for the same person wait for each other, so only one case is created.
      const lockKey = `verification:${projectId}:${input.userId}`;

      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text`;

      const endUserId = await this.findOrCreateEndUser(input, projectId, transaction);
      const openCase = await transaction.workflowRuntimeData.findFirst({
        where: {
          projectId,
          endUserId,
          status: { not: WorkflowRuntimeDataStatus.completed },
          workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME },
        },
        select: { id: true },
        orderBy: { createdAt: 'desc' },
      });

      if (openCase) {
        const lockedCase = await this.workflowRuntimeDataRepository.findByIdAndLock(
          openCase.id,
          {},
          [projectId],
          transaction,
        );

        if (!AWAITING_USER_STATES.includes(lockedCase.state ?? '')) {
          throw new ConflictException({
            statusCode: 409,
            message: 'This person has a verification that is waiting for a decision.',
            verificationId: lockedCase.id,
            status: toVerificationStatus(lockedCase.state),
          });
        }

        // The name is compared with the one on the document once the person hands in, so the
        // case holds what the product says now, not what it said when the case was created.
        const name = {
          ...(input.firstName !== undefined && { firstName: input.firstName }),
          ...(input.lastName !== undefined && { lastName: input.lastName }),
        };

        if (returnUrl !== undefined || Object.keys(name).length > 0) {
          await this.updateCase(lockedCase, { returnUrl, name }, projectId, transaction);
        }

        return {
          created: false,
          id: lockedCase.id,
          userId: input.userId,
          status: toVerificationStatus(lockedCase.state),
          ...(await this.issueLink(
            { id: lockedCase.id, endUserId, pageUrl, linkTtlMinutes: input.linkTtlMinutes },
            projectId,
            transaction,
          )),
        };
      }

      const [{ workflowRuntimeData }] = await this.workflowService.createOrUpdateWorkflowRuntime(
        {
          workflowDefinitionId: definition.id,
          context: {
            entity: {
              type: 'individual',
              id: input.userId,
              // Names the person the case is about, so no second record of them is created.
              ballerineEntityId: endUserId,
              data: {
                ...(input.firstName !== undefined && { firstName: input.firstName }),
                ...(input.lastName !== undefined && { lastName: input.lastName }),
                ...(input.email !== undefined && { email: input.email }),
              },
            },
            documents: [],
          } as never,
          projectIds: [projectId],
          currentProjectId: projectId,
        },
        transaction,
      );

      // The workflow stores a state's tags only when an event arrives. Until then a new case
      // would show no status in the back office.
      await this.updateCase(
        workflowRuntimeData,
        { returnUrl, tags: getStateTags(definition.definition, workflowRuntimeData.state) },
        projectId,
        transaction,
      );

      return {
        created: true,
        id: workflowRuntimeData.id,
        userId: input.userId,
        status: toVerificationStatus(workflowRuntimeData.state),
        ...(await this.issueLink(
          { id: workflowRuntimeData.id, endUserId, pageUrl, linkTtlMinutes: input.linkTtlMinutes },
          projectId,
          transaction,
        )),
      };
    }, defaultPrismaTransactionOptions);
  }

  /** A new link for a verification that waits for the person. Earlier links stop working. */
  async createLink(id: string, linkTtlMinutes: number | undefined, projectId: TProjectId) {
    const pageUrl = this.getPageUrl();

    return await this.prismaService.$transaction(async transaction => {
      await this.findVerification(id, projectId, transaction);

      const lockedCase = await this.workflowRuntimeDataRepository.findByIdAndLock(
        id,
        {},
        [projectId],
        transaction,
      );
      const status = toVerificationStatus(lockedCase.state);

      if (!AWAITING_USER_STATES.includes(lockedCase.state ?? '') || !lockedCase.endUserId) {
        throw new ConflictException({
          statusCode: 409,
          message: 'This verification does not wait for the person, so it takes no new link.',
          verificationId: id,
          status,
        });
      }

      return {
        id,
        status,
        ...(await this.issueLink(
          { id, endUserId: lockedCase.endUserId, pageUrl, linkTtlMinutes },
          projectId,
          transaction,
        )),
      };
    }, defaultPrismaTransactionOptions);
  }

  async get(id: string, projectId: TProjectId) {
    return await this.toSummary(
      await this.findVerification(id, projectId, this.prismaService),
      projectId,
    );
  }

  /**
   * Every verification of one of the product's users, the newest first, each as `get` gives it.
   * For a product that kept the person's id and not the verification's, as after an import from
   * an earlier provider. A user without one has an empty list: nothing says whether the person
   * is known here under another workflow.
   */
  async listForUser(userId: string, projectId: TProjectId) {
    // Without a project there is nothing to look in: an empty filter would look everywhere.
    if (!projectId) return [];

    const verifications = await this.prismaService.workflowRuntimeData.findMany({
      where: {
        projectId,
        endUser: { correlationId: userId, projectId },
        workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME },
      },
      select: VERIFICATION_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: USER_VERIFICATIONS_LIMIT,
    });
    const summaries: Array<Awaited<ReturnType<VerificationService['toSummary']>>> = [];

    // One after the other: a list is rarely longer than a few, and never a burst of queries.
    for (const verification of verifications) {
      summaries.push(await this.toSummary(verification, projectId));
    }

    return summaries;
  }

  /**
   * Where a verification stands, and what it holds about the person: their consent, what was
   * read from their document, what was decided and what the checks found. For the product's
   * backend, which is recorded as having read it, with the API key it used.
   *
   * One verification is given out a limited number of times an hour (see details-read-limit.ts).
   * The reads are counted in the audit log itself, so the count holds across restarts and
   * instances. Counting and recording are two steps, so requests that arrive at the same moment
   * can pass together and go over the limit by as many: it stops a server that asks in a loop,
   * and is not an exact quota.
   */
  async getDetails(id: string, projectId: TProjectId, actor: IActor = { type: ActorType.PRODUCT }) {
    const verification = await this.findVerification(id, projectId, this.prismaService);
    const retryAfterSeconds = getRetryAfterSeconds(
      await this.auditService.findTimes({
        projectId,
        verificationId: id,
        action: AuditAction.DETAILS_READ,
        since: new Date(Date.now() - DETAILS_READ_WINDOW_MS),
        take: DETAILS_READ_LIMIT,
      }),
    );

    // Refused reads are not recorded: they give nothing out, and would fill the log all the same.
    if (retryAfterSeconds) throw new TooManyDetailsReadsException(retryAfterSeconds);

    // Recorded first: data about a person that cannot be recorded as read is not given out.
    await this.auditService.record([
      { projectId, verificationId: id, action: AuditAction.DETAILS_READ, actor },
    ]);

    return {
      ...(await this.toSummary(verification, projectId)),
      email: verification.endUser?.email ?? null,
      ...toVerificationDetails(verification.context),
    };
  }

  private async toSummary(
    verification: Awaited<ReturnType<VerificationService['findVerification']>>,
    projectId: TProjectId,
  ) {
    const { id } = verification;
    const [link, used] = await Promise.all([
      this.prismaService.workflowRuntimeDataToken.findFirst({
        where: {
          workflowRuntimeDataId: id,
          projectId,
          deletedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { expiresAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prismaService.workflowRuntimeDataToken.findFirst({
        where: { workflowRuntimeDataId: id, projectId, usedAt: { not: null } },
        select: { usedAt: true },
        orderBy: { usedAt: 'desc' },
      }),
    ]);

    const status = toVerificationStatus(verification.state);

    return {
      id: verification.id,
      userId: verification.endUser?.correlationId ?? null,
      status,
      createdAt: verification.createdAt,
      submittedAt: used?.usedAt ?? null,
      linkExpiresAt: link?.expiresAt ?? null,
      // What a reviewer asked the person to photograph again, and why.
      ...(status === VerificationStatus.RESUBMISSION_REQUESTED && {
        retake: getRetakes(verification.context),
      }),
    };
  }

  /**
   * The person hands in their verification: the case moves on to its automatic checks and then
   * to review, and every link to it stops working, so nothing can be changed or read through a
   * link afterwards.
   */
  /** Keeps the person's consent, given on the page before the camera starts. */
  async recordConsent(tokenScope: ITokenScopeWithEndUserId, version: string) {
    const { workflowRuntimeDataId, projectId } = tokenScope;

    await this.prismaService.$transaction(async transaction => {
      await this.findVerification(workflowRuntimeDataId, projectId, transaction);

      const lockedCase = await this.workflowRuntimeDataRepository.findByIdAndLock(
        workflowRuntimeDataId,
        {},
        [projectId],
        transaction,
      );

      if (
        lockedCase.status !== WorkflowRuntimeDataStatus.active ||
        !AWAITING_USER_STATES.includes(lockedCase.state ?? '')
      ) {
        throw new ConflictException('This verification takes no photos.');
      }

      // Given once is enough for this verification, unless the wording changed since.
      if (getConsent(lockedCase.context)?.version === version) return;

      const customer = await this.customerService.getByProjectId(projectId);

      await this.workflowRuntimeDataRepository.updateStateById(
        customer,
        workflowRuntimeDataId,
        {
          data: {
            context: withConsent(lockedCase.context, {
              givenAt: new Date().toISOString(),
              version,
            }) as InputJsonValue,
            projectId,
          },
        },
        transaction,
      );
    }, defaultPrismaTransactionOptions);
  }

  async submit(tokenScope: ITokenScopeWithEndUserId) {
    const { workflowRuntimeDataId, projectId } = tokenScope;
    const result = await this.submitCase(tokenScope);

    // Started once the hand-in is stored, and not waited for: the person gets their answer now.
    this.checksService.start(workflowRuntimeDataId, projectId);

    return result;
  }

  private async submitCase(tokenScope: ITokenScopeWithEndUserId) {
    const { workflowRuntimeDataId, projectId } = tokenScope;

    return await this.prismaService.$transaction(async transaction => {
      // A link to a case of another workflow hands nothing in here.
      await this.findVerification(workflowRuntimeDataId, projectId, transaction);

      const lockedCase = await this.workflowRuntimeDataRepository.findByIdAndLock(
        workflowRuntimeDataId,
        {},
        [projectId],
        transaction,
      );
      const now = new Date();

      // The link is used up here, while the case is locked. A link that a newer one replaced
      // after this request was let in hands nothing in.
      const { count } = await transaction.workflowRuntimeDataToken.updateMany({
        where: {
          id: tokenScope.id,
          workflowRuntimeDataId,
          projectId,
          deletedAt: null,
          expiresAt: { gt: now },
        },
        data: { deletedAt: now, usedAt: now },
      });

      if (count !== 1) throw new UnauthorizedException('Unauthorized');

      if (
        lockedCase.status !== WorkflowRuntimeDataStatus.active ||
        !AWAITING_USER_STATES.includes(lockedCase.state ?? '')
      ) {
        throw new ConflictException('This verification cannot be handed in.');
      }

      if (!isCompleteSubmission((lockedCase.context as { documents?: unknown })?.documents)) {
        throw new BadRequestException(
          'The verification is incomplete: a photo of the identity document and one selfie are needed.',
        );
      }

      // Handing in ends the link. With the photo a reviewer sent back still in place, the person
      // would lose the link and the reviewer would get the same photo again.
      if (hasDocumentAwaitingRetake(lockedCase.context)) {
        throw new BadRequestException(
          'The verification is incomplete: a document the reviewer sent back needs a new photo.',
        );
      }

      await this.workflowService.event(
        { id: workflowRuntimeDataId, name: SUBMIT_EVENT },
        [projectId],
        projectId,
        transaction,
      );

      await transaction.workflowRuntimeDataToken.updateMany({
        where: { workflowRuntimeDataId, projectId, deletedAt: null },
        data: { deletedAt: now, usedAt: now },
      });

      return { status: VerificationStatus.SUBMITTED, returnUrl: getReturnUrl(lockedCase.context) };
    }, defaultPrismaTransactionOptions);
  }

  /**
   * What the page holding a link may still do with it. Unlike every other request of the page,
   * this one also answers for a link that was used to hand in a verification, so the page, or a
   * second device showing the same link, can tell "handed in" from "never valid". It says
   * nothing else about the case.
   */
  async getLinkState(token: string | undefined) {
    if (!isTokenFormat(token)) throw new UnauthorizedException('Unauthorized');

    const link = await this.prismaService.workflowRuntimeDataToken.findFirst({
      where: { token },
      select: {
        deletedAt: true,
        usedAt: true,
        expiresAt: true,
        endUserId: true,
        projectId: true,
        workflowRuntimeData: { select: { context: true, projectId: true, state: true } },
      },
    });

    if (
      !link ||
      !link.endUserId ||
      (link.deletedAt && !link.usedAt) ||
      link.projectId !== link.workflowRuntimeData.projectId
    ) {
      throw new UnauthorizedException('Unauthorized');
    }

    const returnUrl = getReturnUrl(link.workflowRuntimeData.context);

    if (link.usedAt) return { state: LinkState.SUBMITTED, returnUrl };

    if (link.expiresAt < new Date()) throw new UnauthorizedException(EXPIRED_LINK_MESSAGE);

    // After a reviewer asked for new photos, the page tells the person which and why.
    const retake =
      link.workflowRuntimeData.state === CommonWorkflowStates.REVISION
        ? getRetakes(link.workflowRuntimeData.context)
        : [];

    const privacyNoticeUrl = getPrivacyNoticeUrl();
    const consent = getConsent(link.workflowRuntimeData.context);

    return {
      state: LinkState.OPEN,
      returnUrl,
      ...(retake.length > 0 && { retake }),
      // Whether the person agreed already, and to which wording: the page asks again when its
      // wording is another.
      consent: Boolean(consent),
      ...(consent && { consentVersion: consent.version }),
      ...(privacyNoticeUrl && { privacyNoticeUrl }),
    };
  }

  private getPageUrl() {
    if (!env.WEB_UI_SDK_URL) {
      throw new InternalServerErrorException(
        'The address of the verification page is not configured (WEB_UI_SDK_URL).',
      );
    }

    return env.WEB_UI_SDK_URL.replace(/\/+$/, '');
  }

  /** A case of the verification workflow in this project; anything else does not exist here. */
  private async findVerification(
    id: string,
    projectId: TProjectId,
    transaction: PrismaTransaction | PrismaService,
  ) {
    // Without a project there is nothing to look in: an empty filter would look everywhere.
    if (!projectId) throw new NotFoundException('Verification not found');

    const verification = await transaction.workflowRuntimeData.findFirst({
      where: { id, projectId, workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME } },
      select: VERIFICATION_SELECT,
    });

    if (!verification) throw new NotFoundException('Verification not found');

    return verification;
  }

  private async findOrCreateEndUser(
    { userId, firstName, lastName, email }: ICreateVerification,
    projectId: TProjectId,
    transaction: PrismaTransaction,
  ) {
    const endUser = await transaction.endUser.findFirst({
      where: { correlationId: userId, projectId },
      select: { id: true },
    });

    if (!endUser) {
      const created = await transaction.endUser.create({
        data: {
          correlationId: userId,
          firstName: firstName ?? '',
          lastName: lastName ?? '',
          email,
          projectId,
        },
        select: { id: true },
      });

      return created.id;
    }

    // What the product says about its user is kept current.
    const changes: Prisma.EndUserUncheckedUpdateInput = {
      ...(firstName !== undefined && { firstName }),
      ...(lastName !== undefined && { lastName }),
      ...(email !== undefined && { email }),
    };

    if (Object.keys(changes).length) {
      await transaction.endUser.update({ where: { id: endUser.id }, data: changes });
    }

    return endUser.id;
  }

  private async updateCase(
    verification: { id: string; context: unknown },
    {
      returnUrl,
      name = {},
      tags,
    }: { returnUrl?: string; name?: { firstName?: string; lastName?: string }; tags?: string[] },
    projectId: TProjectId,
    transaction: PrismaTransaction,
  ) {
    const context = isRecord(verification.context) ? verification.context : {};
    const metadata = isRecord(context.metadata) ? context.metadata : {};
    const entity = isRecord(context.entity) ? context.entity : {};
    const changes = {
      ...(returnUrl !== undefined && { metadata: { ...metadata, returnUrl } }),
      ...(Object.keys(name).length > 0 && {
        entity: { ...entity, data: { ...(isRecord(entity.data) ? entity.data : {}), ...name } },
      }),
    };
    const customer = await this.customerService.getByProjectId(projectId);

    await this.workflowRuntimeDataRepository.updateStateById(
      customer,
      verification.id,
      {
        data: {
          ...(Object.keys(changes).length > 0 && {
            context: { ...context, ...changes } as InputJsonValue,
          }),
          ...(tags && { tags }),
          projectId,
        },
      },
      transaction,
    );
  }

  private async issueLink(
    {
      id,
      endUserId,
      pageUrl,
      linkTtlMinutes = DEFAULT_LINK_TTL_MINUTES,
    }: { id: string; endUserId: string; pageUrl: string; linkTtlMinutes?: number },
    projectId: TProjectId,
    transaction: PrismaTransaction,
  ) {
    await transaction.workflowRuntimeDataToken.updateMany({
      where: { workflowRuntimeDataId: id, projectId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    const linkExpiresAt = new Date(Date.now() + linkTtlMinutes * 60 * 1000);
    const { token } = await this.workflowTokenService.create(
      projectId,
      { workflowRuntimeDataId: id, endUserId, expiresAt: linkExpiresAt },
      transaction,
    );

    return { link: `${pageUrl}/#t=${token}`, linkExpiresAt };
  }
}
