import { Prisma, PrismaClient } from '@prisma/client';
import { Injectable } from '@nestjs/common';
import type { PrismaTransaction, TProjectId } from '@/types';
import { PrismaService } from '@/prisma/prisma.service';

// Tokens are UUIDs, and the database refuses to compare the column with anything else. Text
// that cannot be a token is answered as "no such token" before it gets there; otherwise any
// request with a made-up Authorization value would end in a server error.
const TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isTokenFormat = (token: unknown): token is string =>
  typeof token === 'string' && TOKEN_PATTERN.test(token);

@Injectable()
export class WorkflowTokenRepository {
  constructor(private readonly prismaService: PrismaService) {}

  async create(
    projectId: TProjectId,
    data: Pick<
      Prisma.WorkflowRuntimeDataTokenUncheckedCreateInput,
      'workflowRuntimeDataId' | 'endUserId' | 'expiresAt'
    >,
    transaction: PrismaTransaction | PrismaService = this.prismaService,
  ) {
    return await transaction.workflowRuntimeDataToken.create({
      data: {
        ...data,
        projectId,
      },
    });
  }

  async count(args: Prisma.WorkflowRuntimeDataTokenCountArgs, projectId: TProjectId) {
    return await this.prismaService.workflowRuntimeDataToken.count({
      ...args,
      where: { ...args.where, projectId },
    });
  }

  async findFirstByWorkflowRuntimeDataIdUnscoped(workflowRuntimeDataId: string) {
    return await this.prismaService.workflowRuntimeDataToken.findFirst({
      where: {
        workflowRuntimeDataId,
        deletedAt: null,
        expiresAt: { gt: new Date() },
      },
      take: 1,
      orderBy: {
        createdAt: 'asc',
      },
    });
  }

  async findByTokenUnscoped(token: string) {
    if (!isTokenFormat(token)) return null;

    return await this.prismaService.workflowRuntimeDataToken.findFirst({
      where: {
        token,
        AND: [{ expiresAt: { gt: new Date() } }, { deletedAt: null }],
      },
    });
  }

  async findByTokenWithExpiredUnscoped(token: string) {
    if (!isTokenFormat(token)) return null;

    return await this.prismaService.workflowRuntimeDataToken.findFirst({
      where: {
        token,
        deletedAt: null,
      },
    });
  }

  async deleteByTokenUnscoped(token: string) {
    if (!isTokenFormat(token)) return { count: 0 };

    return await this.prismaService.workflowRuntimeDataToken.updateMany({
      data: {
        deletedAt: new Date(),
      },
      where: {
        token,
        AND: [{ expiresAt: { gt: new Date() } }, { deletedAt: null }],
      },
    });
  }

  async updateByToken(
    token: string,
    data: Prisma.WorkflowRuntimeDataTokenUpdateInput,
    transaction: PrismaTransaction | PrismaClient = this.prismaService,
  ) {
    return await transaction.workflowRuntimeDataToken.update({
      where: {
        token,
      },
      data,
    });
  }
}
