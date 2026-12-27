import { CommonWorkflowStates, StateTag } from '@ballerine/common';
import type { Prisma } from '@prisma/client';
import { Type } from '@sinclair/typebox';

import {
  AUTOMATIC_CHECKS_STATE,
  AWAITING_CAPTURE_STATE,
  CHECKS_DONE_EVENT,
  KYC_LINK_WORKFLOW_ID,
  KYC_LINK_WORKFLOW_NAME,
  SUBMIT_EVENT,
} from './verification.consts';

export const DOCUMENT_KINDS = ['id_card', 'passport', 'drivers_license', 'voter_id'];

const everyDocumentDecided =
  'length(documents[?decision.status]) == length(documents) && length(documents) > `0`';

const whenDocuments = (rule: string) => ({
  type: 'jmespath',
  options: { rule: `${everyDocumentDecided} && ${rule}` },
});

/**
 * The workflow behind a verification link.
 *
 *   awaiting_capture --SUBMIT--> automatic_checks --CHECKS_DONE--> manual_review
 *   manual_review --> approved | rejected | revision
 *   revision --SUBMIT--> automatic_checks
 *
 * A case waits in awaiting_capture until the person hands it in, so a reviewer never decides on
 * photos that can still change: the person's uploads are accepted only in awaiting_capture and
 * revision. In automatic_checks the photos are read and the selfie is compared with the
 * portrait (see checks/verification-checks.service.ts); the case reaches review with the
 * result. A reviewer decides document by document; the case follows once every document has a
 * decision. Where the findings allow, the checks store that decision themselves (see
 * checks/automatic-decision.ts), and the case passes through review without stopping.
 */
export const buildKycLinkWorkflowDefinition = (projectId: string) =>
  ({
    id: KYC_LINK_WORKFLOW_ID,
    name: KYC_LINK_WORKFLOW_NAME,
    version: 1,
    definitionType: 'statechart-json',
    config: {
      workflowLevelResolution: false,
      availableDocuments: DOCUMENT_KINDS.map(kind => ({ category: kind, type: kind })),
    },
    definition: {
      id: KYC_LINK_WORKFLOW_NAME,
      predictableActionArguments: true,
      initial: AWAITING_CAPTURE_STATE,
      context: { documents: [] },
      states: {
        [AWAITING_CAPTURE_STATE]: {
          tags: [StateTag.COLLECTION_FLOW],
          on: { [SUBMIT_EVENT]: AUTOMATIC_CHECKS_STATE },
        },
        [AUTOMATIC_CHECKS_STATE]: {
          tags: [StateTag.PENDING_PROCESS],
          on: { [CHECKS_DONE_EVENT]: CommonWorkflowStates.MANUAL_REVIEW },
        },
        [CommonWorkflowStates.MANUAL_REVIEW]: {
          tags: [StateTag.MANUAL_REVIEW],
          always: [
            {
              target: CommonWorkflowStates.APPROVED,
              cond: whenDocuments(
                "length(documents[?decision.status == 'approved']) == length(documents)",
              ),
            },
            {
              target: CommonWorkflowStates.REJECTED,
              cond: whenDocuments("length(documents[?decision.status == 'rejected']) > `0`"),
            },
            {
              target: CommonWorkflowStates.REVISION,
              cond: whenDocuments("length(documents[?decision.status == 'revision']) > `0`"),
            },
          ],
        },
        [CommonWorkflowStates.REVISION]: {
          tags: [StateTag.REVISION],
          on: { [SUBMIT_EVENT]: AUTOMATIC_CHECKS_STATE },
        },
        [CommonWorkflowStates.APPROVED]: { tags: [StateTag.APPROVED], type: 'final' },
        [CommonWorkflowStates.REJECTED]: { tags: [StateTag.REJECTED], type: 'final' },
      },
    },
    // What a reviewer sees on each document in the back office. The automatic checks fill these
    // in; a reviewer can correct what was read, but not what the checks found.
    documentsSchema: DOCUMENT_KINDS.map(kind => ({
      category: kind,
      type: kind,
      issuer: { country: 'ZZ' },
      issuingVersion: 1,
      version: 1,
      propertiesSchema: Type.Object({
        firstName: Type.Optional(Type.String()),
        lastName: Type.Optional(Type.String()),
        documentNumber: Type.Optional(Type.String()),
        dateOfBirth: Type.Optional(Type.String({ format: 'date' })),
        expirationDate: Type.Optional(Type.String({ format: 'date' })),
        sex: Type.Optional(Type.String()),
        nationality: Type.Optional(Type.String()),
        issuingCountry: Type.Optional(Type.String()),
        isFaceMatching: Type.Optional(Type.Boolean({ isEditable: false })),
        automaticChecks: Type.Optional(Type.String({ isEditable: false })),
      }),
    })),
    persistStates: [],
    submitStates: [],
    projectId,
  } satisfies Prisma.WorkflowDefinitionUncheckedCreateInput);
