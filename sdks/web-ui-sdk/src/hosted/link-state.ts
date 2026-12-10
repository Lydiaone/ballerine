// What a verification link can still be used for, according to the backend.
import { isSubmissionMarker } from '../lib/services/http/submission-marker';

export const LinkStates = {
  /** The link is valid and nothing has been submitted yet. */
  OPEN: 'open',
  /** The flow was completed with this link: every photo is stored and attached to the case. */
  SUBMITTED: 'submitted',
  EXPIRED: 'expired',
  /** No token in the link, or the backend does not know it. */
  INVALID: 'invalid',
  /** The backend could not be reached or answered with an error. */
  UNREACHABLE: 'unreachable',
} as const;

export type TLinkState = (typeof LinkStates)[keyof typeof LinkStates];

export interface ILinkStateRequest {
  currentUserEndpoint: string;
  documentsEndpoint: string;
  authorizationHeader: string;
  fetchFn?: typeof fetch;
}

const EXPIRED_MESSAGE = 'Token has expired';

export const getLinkState = async ({
  currentUserEndpoint,
  documentsEndpoint,
  authorizationHeader,
  fetchFn = fetch,
}: ILinkStateRequest): Promise<TLinkState> => {
  const headers = { Authorization: authorizationHeader };

  try {
    const userResponse = await fetchFn(currentUserEndpoint, { headers });

    if (userResponse.status === 401) {
      const body = (await userResponse.json().catch(() => null)) as { message?: string } | null;

      return body?.message === EXPIRED_MESSAGE ? LinkStates.EXPIRED : LinkStates.INVALID;
    }

    if (!userResponse.ok) return LinkStates.UNREACHABLE;

    const documentsResponse = await fetchFn(documentsEndpoint, { headers });

    if (!documentsResponse.ok) return LinkStates.UNREACHABLE;

    const documents = (await documentsResponse.json()) as unknown;

    return Array.isArray(documents) && documents.some(isSubmissionMarker)
      ? LinkStates.SUBMITTED
      : LinkStates.OPEN;
  } catch {
    return LinkStates.UNREACHABLE;
  }
};
