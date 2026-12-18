import type { Breadcrumb, Event, Handlers } from '@sentry/node';

// What Sentry may be told about a request: how it was made and where to, nothing it carried.
// Requests carry the reviewer's session cookie, the person's link token or the product's API key
// in their headers, and people's data in their bodies and queries.
export const SENTRY_REQUEST_DATA: Parameters<typeof Handlers.requestHandler>[0] = {
  include: { request: ['method', 'url'], user: ['id'], ip: false },
};

const withoutQuery = (url: unknown) => (typeof url === 'string' ? url.split(/[?#]/)[0] : undefined);

const MAX_EXTRA_LENGTH = 200;
// Extras this service sets itself (see SentryService): ids and names only.
const ALLOWED_EXTRAS = [
  'reqId',
  'assigneeId',
  'workflowId',
  'origin',
  'action',
  'bodyFields',
  'errorName',
];

/**
 * Removes from an event, or a transaction, what would say who a person is or let someone act as
 * them: the request's headers, cookies, body and query, any user field but the id, extras this
 * service did not set, and the query of every address in it.
 */
export const scrubSentryEvent = <T extends Event>(event: T): T => {
  if (event.request) {
    const { method, url } = event.request;

    event.request = { method, url: withoutQuery(url) };
  }

  if (event.user) event.user = event.user.id === undefined ? {} : { id: event.user.id };

  if (event.extra) {
    event.extra = Object.fromEntries(
      Object.entries(event.extra)
        .filter(([key]) => ALLOWED_EXTRAS.includes(key))
        .map(([key, value]) => [
          key,
          typeof value === 'string' ? value.slice(0, MAX_EXTRA_LENGTH) : value,
        ]),
    );
  }

  event.breadcrumbs = event.breadcrumbs?.map(scrubBreadcrumb);
  event.spans?.forEach(span => {
    span.description = withoutQuery(span.description);

    if (span.data) {
      for (const key of Object.keys(span.data)) {
        if (/query|body|header|cookie/i.test(key)) delete span.data[key];
        else if (key === 'url' || key === 'http.url') span.data[key] = withoutQuery(span.data[key]);
      }
    }
  });

  return event;
};

/** An address in a breadcrumb loses its query: presigned links and ids are carried there. */
export const scrubBreadcrumb = (breadcrumb: Breadcrumb): Breadcrumb => {
  if (!breadcrumb.data) return breadcrumb;

  const data = { ...breadcrumb.data };

  for (const key of Object.keys(data)) {
    if (/query|body|header|cookie/i.test(key)) delete data[key];
    else if (key === 'url' || key === 'from' || key === 'to') data[key] = withoutQuery(data[key]);
  }

  return { ...breadcrumb, data };
};
