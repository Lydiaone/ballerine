import { Injectable } from '@nestjs/common';

import { PrismaService } from '@/prisma/prisma.service';
import type { PrismaTransaction } from '@/types';

export const AuditAction = {
  /** A reviewer opened the case. */
  VIEWED: 'verification.viewed',
  /** A reviewer opened one of its photos. */
  PHOTO_VIEWED: 'verification.photo_viewed',
  /** A reviewer opened the record of the person it is about. */
  PERSON_VIEWED: 'verification.person_viewed',
  /** The verification and everything about the person in it was deleted. */
  DELETED: 'verification.deleted',
  /** The product's backend read what the verification holds about the person. */
  DETAILS_READ: 'verification.details_read',
  /** The automatic checks settled the case, or left it to a reviewer. */
  DECIDED: 'verification.decided_automatically',
  /** Taken over, decision included, from the provider that verified the person before. */
  IMPORTED: 'verification.imported',
} as const;

export type TAuditAction = (typeof AuditAction)[keyof typeof AuditAction];

export const ActorType = {
  REVIEWER: 'reviewer',
  /** The product's backend, with its API key. */
  PRODUCT: 'product',
  /** The service itself, such as the rule that deletes verifications nobody finished. */
  SYSTEM: 'system',
} as const;

export interface IActor {
  type: (typeof ActorType)[keyof typeof ActorType];
  /** The reviewer's user id, or the id of the API key the product's backend used. */
  id?: string;
}

export interface IAuditEvent {
  projectId: string;
  verificationId: string;
  action: TAuditAction;
  actor: IActor;
  /** Ids and codes only: nothing that says who the person is. */
  detail?: Record<string, string | number | boolean>;
}

/**
 * Keeps the record of who looked at or deleted a verification, of a product's backend reading the
 * person's data from it, and of what the service decided about it on its own.
 *
 * Writing an entry is part of what is recorded: a reviewer's request that cannot be recorded is
 * not served, and a deletion that cannot be recorded does not happen.
 */
@Injectable()
export class VerificationAuditService {
  constructor(private readonly prismaService: PrismaService) {}

  async record(
    events: IAuditEvent[],
    client: PrismaTransaction | PrismaService = this.prismaService,
  ) {
    if (!events.length) return;

    await client.verificationAuditEvent.createMany({
      data: events.map(({ projectId, verificationId, action, actor, detail }) => ({
        projectId,
        verificationId,
        action,
        actorType: actor.type,
        actorId: actor.id ?? null,
        ...(detail && { detail }),
      })),
    });
  }

  /** When an action was recorded for a verification since a moment: the latest, newest first. */
  async findTimes({
    projectId,
    verificationId,
    action,
    since,
    take,
  }: {
    projectId: string;
    verificationId: string;
    action: TAuditAction;
    since: Date;
    take: number;
  }) {
    const events = await this.prismaService.verificationAuditEvent.findMany({
      where: { projectId, verificationId, action, createdAt: { gt: since } },
      select: { createdAt: true },
      orderBy: { createdAt: 'desc' },
      take,
    });

    return events.map(({ createdAt }) => createdAt);
  }
}
