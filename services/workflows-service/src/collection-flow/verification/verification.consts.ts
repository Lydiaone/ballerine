import { CommonWorkflowStates } from '@ballerine/common';

// The identity verification a person completes on the hosted page (sdks/web-ui-sdk/src/hosted),
// opened through a link. Every version of the workflow has this name; the first one has this id.
export const KYC_LINK_WORKFLOW_ID = 'kyc-link';
export const KYC_LINK_WORKFLOW_NAME = 'kyc_link';

export const AWAITING_CAPTURE_STATE = 'awaiting_capture';

/** Sent when the person has uploaded everything and hands the verification in. */
export const SUBMIT_EVENT = 'SUBMIT';

/** Where a case waits while its photos are read and compared, before anything is decided. */
export const AUTOMATIC_CHECKS_STATE = 'automatic_checks';

/** Sent when the automatic checks are finished, whatever they found. */
export const CHECKS_DONE_EVENT = 'CHECKS_DONE';

/** The states in which the person is expected to act, and the only ones a link works in. */
export const AWAITING_USER_STATES: readonly string[] = [
  AWAITING_CAPTURE_STATE,
  CommonWorkflowStates.REVISION,
];

export const VerificationStatus = {
  /** Created; the person has not handed it in yet. */
  PENDING: 'pending',
  /** Handed in and waiting for a decision. */
  SUBMITTED: 'submitted',
  /** A reviewer or the automatic checks asked for new photos; the person needs a new link. */
  RESUBMISSION_REQUESTED: 'resubmission_requested',
  APPROVED: 'approved',
  REJECTED: 'rejected',
} as const;

export type TVerificationStatus = (typeof VerificationStatus)[keyof typeof VerificationStatus];

const STATUS_BY_STATE: Record<string, TVerificationStatus> = {
  [AWAITING_CAPTURE_STATE]: VerificationStatus.PENDING,
  [CommonWorkflowStates.REVISION]: VerificationStatus.RESUBMISSION_REQUESTED,
  [CommonWorkflowStates.APPROVED]: VerificationStatus.APPROVED,
  [CommonWorkflowStates.REJECTED]: VerificationStatus.REJECTED,
};

/** Every state between handing in and a decision counts as submitted. */
export const toVerificationStatus = (state: string | null): TVerificationStatus =>
  (state && STATUS_BY_STATE[state]) || VerificationStatus.SUBMITTED;

export const DEFAULT_LINK_TTL_MINUTES = 24 * 60;
export const MIN_LINK_TTL_MINUTES = 5;
export const MAX_LINK_TTL_MINUTES = 7 * 24 * 60;
