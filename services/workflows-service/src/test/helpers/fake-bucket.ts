import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface IStoredObject {
  content: Buffer;
  contentType?: string;
}

/** A small S3 stand-in on this machine: stores, returns and deletes objects, by "bucket/key". */
export const startFakeBucket = async () => {
  const objects = new Map<string, IStoredObject>();
  const requests: Array<{ method?: string; headers: Record<string, unknown> }> = [];

  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '').split('?')[0]!.slice(1));
    const chunks: Buffer[] = [];

    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      requests.push({ method: req.method, headers: req.headers });

      if (req.method === 'PUT') {
        objects.set(name, {
          content: Buffer.concat(chunks),
          contentType: req.headers['content-type'],
        });

        return res.writeHead(200, { ETag: '"1"' }).end();
      }

      if (req.method === 'DELETE') {
        objects.delete(name);

        return res.writeHead(204).end();
      }

      const object = objects.get(name);

      if (!object) {
        return res
          .writeHead(404, { 'content-type': 'application/xml' })
          .end('<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>');
      }

      return res.writeHead(200, { 'content-length': object.content.length }).end(object.content);
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));

  return {
    objects,
    requests,
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
