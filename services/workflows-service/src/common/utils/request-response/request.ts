import path from 'path';
import * as HealhConsts from '@/health/consts';
import { Request } from 'express';

const _IGNORE_URL_PATH = [
  path.join(HealhConsts.CONTROLLER_NAME, HealhConsts.ROUTES.LIVE),
  path.join(HealhConsts.CONTROLLER_NAME, HealhConsts.ROUTES.READY),
];

export const isRelevantRequest = (url: string) => {
  const pathOnlyWithoutVersion: string = url.replace(/\/api\/v\d+\//, '');

  return !_IGNORE_URL_PATH.some(ignorePath => pathOnlyWithoutVersion.startsWith(ignorePath));
};
// The headers that say nothing about who sent the request or with which credentials.
const LOGGED_HEADERS = ['content-type', 'content-length', 'accept', 'user-agent'];

export const removeSensitiveHeaders = (headers: Record<string, unknown>) => ({
  headers: Object.fromEntries(
    LOGGED_HEADERS.filter(name => headers[name] !== undefined).map(name => [name, headers[name]]),
  ),
});

type TLoggedUser = {
  type?: unknown;
  user?: { id?: unknown };
  customer?: { id?: unknown };
};

/** Who made the request, by kind and id: no name, email, settings or projects. */
const toLoggedCaller = (user: unknown) => {
  if (typeof user !== 'object' || user === null) return undefined;

  const { type, user: person, customer } = user as TLoggedUser;

  return { type, id: person?.id ?? customer?.id };
};

/**
 * What a log entry says about a request.
 *
 * Nothing a person sent or that identifies them: no body (only the names of its fields), no
 * query values (a product's user id can be one), no cookies or keys, no profile of the caller.
 * Requests are told apart by their id, route and the ids in the path.
 */
export const getReqMetadataObj = (req: Request<unknown>) => {
  const body: unknown = req.body;

  return {
    startTime: req.startTime ? new Date(req.startTime)?.toISOString() : new Date().toISOString(),
    'X-Request-ID': req.id,
    queryFields: Object.keys(req.query ?? {}),
    params: req.params,
    url: req.originalUrl?.split('?')[0],
    method: req.method,
    headers: removeSensitiveHeaders(req.headers),
    ...(typeof body === 'object' &&
      body !== null &&
      !Array.isArray(body) && { bodyFields: Object.keys(body) }),
    caller: toLoggedCaller(req.user),
    ip: req.ip,
    userAgent: req.get('user-agent'),
  };
};
