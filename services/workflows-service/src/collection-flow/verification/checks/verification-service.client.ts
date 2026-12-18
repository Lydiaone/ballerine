import { Injectable } from '@nestjs/common';

/** A photo to check, as stored for the case. */
export interface ICheckImage {
  content: Buffer;
  mimeType: string;
}

export type TCheckResult = 'pass' | 'fail' | 'unknown';

/** What services/verification-service reads from the photos of an identity document. */
export interface IDocumentReading {
  identity: {
    /** Where the fields were read from; null when the document has neither. */
    source: 'mrz' | 'barcode' | null;
    surname?: string | null;
    givenNames?: string | null;
    birthDate?: string | null;
    sex?: string | null;
    documentNumber?: string | null;
    expiryDate?: string | null;
    issuingCountry?: string | null;
    nationality?: string | null;
  };
  checks: Array<{ name: string; result: TCheckResult; detail: string | null }>;
  mrz: { found: boolean; valid: boolean; problem?: string | null };
  portrait: { faces: number };
}

export type TFaceDecision = 'match' | 'review' | 'no-match' | 'unusable';

/** How the selfie compares with the portrait on the document. */
export interface IFaceMatch {
  decision: TFaceDecision;
  similarity: number | null;
  issues: string[];
  thresholds: { match: number; review: number; calibrated: boolean };
  model: string;
}

/**
 * `unavailable`: the service could not be reached or failed; trying again later may work.
 * `refused`: the service will not take these photos (not an image, too large); trying again
 * with the same photos gives the same answer.
 */
export class VerificationServiceError extends Error {
  constructor(readonly kind: 'unavailable' | 'refused', message: string) {
    super(message);
  }
}

const REQUEST_TIMEOUT_MS = 60_000;
const MAX_DETAIL_LENGTH = 200;

const getSettings = () => ({
  url: (process.env.VERIFICATION_SERVICE_URL ?? '').replace(/\/+$/, ''),
  token: process.env.VERIFICATION_SERVICE_TOKEN ?? '',
});

const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Calls services/verification-service, which reads identity documents and compares faces.
 * The photos go to it over the private network, with a shared token; it keeps nothing.
 */
@Injectable()
export class VerificationServiceClient {
  /** Without an address and a token no check can run, and cases go to a reviewer unchecked. */
  isConfigured() {
    const { url, token } = getSettings();

    return Boolean(url && token);
  }

  async readDocument(front: ICheckImage, back?: ICheckImage) {
    return await this.post<IDocumentReading>('/v1/documents/read', { image: front, back });
  }

  async matchFaces(selfie: ICheckImage, document: ICheckImage) {
    return await this.post<IFaceMatch>('/v1/faces/match', { selfie, document });
  }

  private async post<TResult>(path: string, images: Record<string, ICheckImage | undefined>) {
    const { url, token } = getSettings();
    const form = new FormData();

    Object.entries(images).forEach(([field, image]) => {
      if (!image) return;

      const extension = EXTENSION_BY_MIME_TYPE[image.mimeType] ?? 'bin';

      form.append(
        field,
        new Blob([image.content], { type: image.mimeType }),
        `${field}.${extension}`,
      );
    });

    let response: Response;

    try {
      response = await fetch(`${url}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        // The service answers itself; an answer that points elsewhere is not followed with
        // the photos and the token.
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // The cause is a network error or a timeout; neither says anything about the photos.
      throw new VerificationServiceError(
        'unavailable',
        `The verification service did not answer ${path}: ${
          error instanceof Error ? error.name : 'error'
        }.`,
      );
    }

    if (response.ok) {
      try {
        return (await response.json()) as TResult;
      } catch {
        throw new VerificationServiceError(
          'unavailable',
          `The verification service gave no readable answer to ${path}.`,
        );
      }
    }

    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;

    // 413 and 422 with a text are about the photos themselves. The text names the field and
    // the problem ("selfie: not an image"), never what a photo shows. A 422 without one is the
    // service refusing the request's form, which is a fault here and not in the photos.
    if ((response.status === 413 || response.status === 422) && typeof body?.detail === 'string') {
      throw new VerificationServiceError('refused', body.detail.slice(0, MAX_DETAIL_LENGTH));
    }

    throw new VerificationServiceError(
      'unavailable',
      `The verification service answered ${path} with status ${response.status}.`,
    );
  }
}
