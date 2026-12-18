import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@/prisma/prisma.service';

import { KYC_LINK_WORKFLOW_NAME } from './verification.consts';

const MAX_ID_LENGTH = 256;
const isVerification = { workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME } };

/**
 * Documents that are not part of a verification. The general-purpose document routes list a
 * project's documents with download links; a verification's photos are not among them.
 */
export const OUTSIDE_VERIFICATIONS: Prisma.DocumentWhereInput = {
  OR: [
    { workflowRuntimeDataId: null },
    { workflowRuntimeData: { workflowDefinition: { name: { not: KYC_LINK_WORKFLOW_NAME } } } },
  ],
};

export interface IDocumentRouteTargets {
  caseIds?: unknown[];
  documentIds?: unknown[];
  documentFileIds?: unknown[];
}

const toIds = (values: unknown[] | undefined) =>
  (values ?? []).filter(
    (value): value is string =>
      typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH,
  );

/**
 * Keeps the general-purpose document routes (/external/documents) away from verifications.
 *
 * Those routes read, add, replace, decide on and delete documents of any case. A verification's
 * documents are reached only through its own routes: the person's, which need their consent and
 * check each photo, and the Back Office's case routes, which keep a record of who looked at them
 * and follow the workflow. Deleting is done by the deletion routes, which also remove the photos.
 *
 * Called by each route with the ids it was given: an upload's fields are read only after the
 * file, so a guard, which runs before that, could not see them.
 */
@Injectable()
export class VerificationDocumentsGuard {
  constructor(private readonly prismaService: PrismaService) {}

  async assertOutsideVerifications(targets: IDocumentRouteTargets) {
    const caseIds = toIds(targets.caseIds);
    const documentIds = toIds(targets.documentIds);
    const documentFileIds = toIds(targets.documentFileIds);

    const [cases, documents, documentFiles] = await Promise.all([
      caseIds.length
        ? this.prismaService.workflowRuntimeData.count({
            where: { id: { in: caseIds }, ...isVerification },
          })
        : 0,
      documentIds.length
        ? this.prismaService.document.count({
            where: { id: { in: documentIds }, workflowRuntimeData: isVerification },
          })
        : 0,
      documentFileIds.length
        ? this.prismaService.documentFile.count({
            where: {
              id: { in: documentFileIds },
              document: { workflowRuntimeData: isVerification },
            },
          })
        : 0,
    ]);

    if (cases || documents || documentFiles) {
      throw new ForbiddenException(
        "A verification's documents are reached only through the verification's own routes.",
      );
    }
  }
}
