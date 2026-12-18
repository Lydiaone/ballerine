import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import request from 'supertest';
import axios, { AxiosRequestConfig } from 'axios';
import { HttpService } from '@nestjs/axios';

import { publicOnlyLookup } from '@/collection-flow/verification/notifications/webhook-destination';

import { deleteStoredFile } from '@/collection-flow/verification/erasure/stored-file';
import {
  getBucketClient,
  putInBucket,
  readFromBucket,
} from '@/providers/file/file-provider/bucket';
import { FileService } from '@/providers/file/file.service';
import { BucketStorage } from '@/storage/bucket-storage';
import { StorageService } from '@/storage/storage.service';
import { startFakeBucket } from '@/test/helpers/fake-bucket';

const PHOTO = Buffer.concat([Buffer.from('photo of a person'), randomBytes(200_000)]);
const ENV_NAMES = [
  'AWS_S3_BUCKET_NAME',
  'AWS_S3_BUCKET_KEY',
  'AWS_S3_BUCKET_SECRET',
  'AWS_REGION',
  'AWS_S3_ENDPOINT',
  'FILE_ENCRYPTION_KEYS',
  'AWS_S3_KMS_KEY_ID',
  'KYC_WEBHOOK_ALLOW_LOCAL',
];

describe('files in a bucket of an S3-compatible storage', () => {
  let bucket: Awaited<ReturnType<typeof startFakeBucket>>;
  let folder: string;
  let before: Record<string, string | undefined>;

  const keys = `2026a:${randomBytes(32).toString('base64')}`;
  const logger = { error: jest.fn(), log: jest.fn() } as any;

  beforeAll(async () => {
    before = Object.fromEntries(ENV_NAMES.map(name => [name, process.env[name]]));
    bucket = await startFakeBucket();
    folder = await mkdtemp(path.join(os.tmpdir(), 'bucket-'));

    delete process.env.AWS_S3_KMS_KEY_ID;
    Object.assign(process.env, {
      AWS_S3_BUCKET_NAME: 'photos',
      AWS_S3_BUCKET_KEY: 'id',
      AWS_S3_BUCKET_SECRET: 'secret',
      AWS_REGION: 'us-east-1',
      AWS_S3_ENDPOINT: bucket.endpoint,
      KYC_WEBHOOK_ALLOW_LOCAL: 'false',
    });
  });

  beforeEach(() => {
    process.env.FILE_ENCRYPTION_KEYS = keys;
    bucket.objects.clear();
    bucket.requests.length = 0;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await bucket.stop();
    await rm(folder, { recursive: true, force: true });

    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const uploadPhoto = (fileNameInBucket: string) =>
    putInBucket(getBucketClient(), {
      bucketName: 'photos',
      fileNameInBucket,
      content: PHOTO,
      mimeType: 'image/jpeg',
    });

  const readThrough = (fileNameInBucket: string) =>
    readFromBucket(getBucketClient(), { bucketName: 'photos', fileNameInBucket });

  it("keeps a person's photo encrypted, and reads it back", async () => {
    await uploadPhoto('customer/document-1/photo.jpg');

    const stored = bucket.objects.get('photos/customer/document-1/photo.jpg')!;

    expect(stored.content.includes(PHOTO.subarray(0, 17))).toBe(false);
    expect(stored.contentType).toBe('application/octet-stream');
    // Amazon's own encryption settings are not sent to another provider.
    expect(
      bucket.requests.flatMap(({ headers }) =>
        Object.keys(headers).filter(name => name.includes('server-side-encryption')),
      ),
    ).toEqual([]);

    expect((await readThrough('customer/document-1/photo.jpg')).equals(PHOTO)).toBe(true);
  });

  it('does not serve photos that were swapped or replaced in the bucket', async () => {
    await uploadPhoto('customer/document-1/photo.jpg');

    const stored = bucket.objects.get('photos/customer/document-1/photo.jpg')!;

    bucket.objects.set('photos/customer/document-2/photo.jpg', stored);
    bucket.objects.set('photos/customer/document-3/photo.jpg', { content: PHOTO });

    await expect(readThrough('customer/document-2/photo.jpg')).rejects.toThrow('changed or moved');
    await expect(readThrough('customer/document-3/photo.jpg')).rejects.toThrow('not encrypted');
  });

  it('deletes a photo, and counts one that is gone as deleted', async () => {
    await uploadPhoto('customer/document-1/photo.jpg');

    const file = {
      id: 'file-1',
      fileNameOnDisk: 'customer/document-1/photo.jpg',
      fileNameInBucket: 'customer/document-1/photo.jpg',
    };

    await deleteStoredFile(file);
    expect(bucket.objects.size).toBe(0);
    await expect(deleteStoredFile(file)).resolves.toBeUndefined();
  });

  describe('taking an upload', () => {
    const app = express();

    app.post(
      '/',
      multer({ storage: new BucketStorage(), limits: { fileSize: 1024 * 1024 } }).single('file'),
      (req, res) => void res.json(req.file),
    );
    app.use(
      ((_error, _req, res, _next) => void res.status(413).end()) as express.ErrorRequestHandler,
    );

    it('encrypts it on the way in, under a name that tells nothing', async () => {
      const { body } = await request(app).post('/').attach('file', PHOTO, 'passport-jane.jpg');

      expect(body).toMatchObject({
        size: PHOTO.length,
        key: expect.stringMatching(/^[0-9a-f]{32}$/),
      });
      expect([...bucket.objects.keys()]).toEqual([`photos/${body.key}`]);
      expect(
        bucket.objects.get(`photos/${body.key}`)!.content.includes(PHOTO.subarray(0, 17)),
      ).toBe(false);
      expect((await readThrough(body.key)).equals(PHOTO)).toBe(true);
    });

    it('stores nothing of a file over the limit', async () => {
      const { status } = await request(app)
        .post('/')
        .attach('file', randomBytes(1024 * 1024 + 1), 'big.jpg');

      expect(status).toBe(413);
      expect(bucket.objects.size).toBe(0);
    });
  });

  describe('storing a file', () => {
    const create = jest.fn();
    const log = jest.fn();
    const fetched: AxiosRequestConfig[] = [];
    // Answers every request with the photo, and keeps what was asked.
    const web = new HttpService(
      axios.create({
        adapter: config => {
          fetched.push(config);

          return Promise.resolve({
            status: 200,
            statusText: 'OK',
            data: PHOTO,
            headers: {},
            config,
          });
        },
      }),
    );
    const files = new FileService(
      new StorageService({ create } as any, {} as any, logger),
      { log, error: jest.fn() } as any,
      web,
      { getByProjectId: () => Promise.resolve({ name: 'customer' }) } as any,
    );
    const upload = { buffer: PHOTO, originalname: 'passport-jane-doe.jpg' } as Express.Multer.File;
    const send = (provider: string, uri: string) =>
      files.copyToDestinationAndCreate(
        { id: 'page-1', provider, uri, fileName: 'photo.jpg' },
        'person-1',
        'project-1',
        'customer',
      );

    beforeEach(() => {
      fetched.length = 0;
      log.mockReset();
      create.mockReset().mockResolvedValue({ id: 'file-1', mimeType: 'image/jpeg' });
    });

    it('stores an upload encrypted, under a name that does not say whose it is', async () => {
      await files.uploadNewFile('project-1', 'document-1', upload);

      const [name] = [...bucket.objects.keys()];

      expect(name).toMatch(/^photos\/customer\/document-1\/[0-9a-f-]{36}\.jpg$/);
      expect(bucket.objects.get(name!)!.content.includes(PHOTO.subarray(0, 17))).toBe(false);

      const { data } = create.mock.calls[0][0];

      expect(`photos/${data.fileNameInBucket}`).toBe(name);
      expect(data.fileName).toBe('passport-jane-doe.jpg');
      expect((await readThrough(data.fileNameInBucket)).equals(PHOTO)).toBe(true);
    });

    it('keeps nothing in the bucket when it cannot be recorded', async () => {
      create.mockRejectedValue(new Error('database is away'));

      await expect(files.uploadNewFile('project-1', 'document-1', upload)).rejects.toThrow(
        'database is away',
      );
      expect(bucket.requests.map(({ method }) => method)).toEqual(['PUT', 'DELETE']);
      expect(bucket.objects.size).toBe(0);
    });

    it('stores a photo sent as base64', async () => {
      await send('base64', PHOTO.toString('base64'));

      const { data } = create.mock.calls[0][0];

      expect((await readThrough(data.fileNameInBucket)).equals(PHOTO)).toBe(true);
    });

    it('does not repeat a photo sent as base64 when it cannot be used', async () => {
      const error = await send('base64', `*${PHOTO.toString('base64')}`).catch(
        (error: Error) => error,
      );

      expect((error as Error).message).toContain('Unable to download file');
      expect((error as Error).message.length).toBeLessThan(200);
      expect(log).not.toHaveBeenCalled();
    });

    it('fetches a file from a public https address, within limits', async () => {
      await send('http', 'https://files.example.com/photo.jpg');

      const [config] = fetched;

      expect(config).toMatchObject({ maxRedirects: 0, maxContentLength: 10 * 1024 * 1024 });
      expect(config!.timeout).toBeGreaterThan(0);
      expect(config!.signal).toBeDefined();
      // The host name is checked when it is resolved, so it cannot lead to a private address.
      expect((config!.httpsAgent as any).options.lookup).toBe(publicOnlyLookup);
      expect((config!.httpAgent as any).options.lookup).toBe(publicOnlyLookup);
      expect(create).toHaveBeenCalled();
    });

    it.each([
      ['passport-jane', 'JaneDoe'],
      [undefined, 'https://clinic.example/patients/jane-doe'],
      ['notes.tar.gz/../../x', 'notes'],
    ])('keeps the stored name to a plain extension (%s)', async (fileName, uri) => {
      const content = Buffer.from('plain text, a type that is not found from the content');

      await (files as any).store({
        content,
        fileName: fileName ?? uri,
        recordedFileName: fileName,
        entityId: 'person-1',
        projectId: 'project-1',
        customerName: 'customer',
      });

      expect([...bucket.objects.keys()][0]).toMatch(
        /^photos\/customer\/person-1\/[0-9a-f-]{36}(\.[a-z0-9]{1,8})?$/,
      );
    });

    it.each([
      ['http', 'http://169.254.169.254/latest/meta-data'],
      ['http', 'https://127.0.0.1/photo.jpg'],
      ['http', 'https://10.0.0.5/photo.jpg'],
      ['http', 'http://files.example.com/photo.jpg'],
      ['http', 'https://user:secret@example.com/photo.jpg'],
      ['file-system', '/app/.env'],
      ['file-system', 'file:///app/.env'],
      ['aws_s3', 'customer/document-1/photo.jpg'],
      ['something-else', '/app/.env'],
    ])('reads nothing a request may not name: %s %s', async (provider, uri) => {
      await uploadPhoto('customer/document-1/photo.jpg');

      await expect(send(provider, uri)).rejects.toThrow('Unable to download file');
      expect(fetched).toEqual([]);
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('opening a file', () => {
    const record = {
      id: 'file-1',
      mimeType: 'image/jpeg',
      fileName: 'photo.jpg',
      uri: 'customer/document-1/photo.jpg',
      fileNameOnDisk: 'customer/document-1/photo.jpg',
      fileNameInBucket: 'customer/document-1/photo.jpg',
    };
    const service = new StorageService(
      { findById: () => Promise.resolve(record) } as any,
      {} as any,
      logger,
    );
    const which = { id: 'file-1', projectIds: ['project-1'] };

    it('gives the photo itself instead of a link, kept in memory', async () => {
      await uploadPhoto('customer/document-1/photo.jpg');

      const opened = await service.fetchFileContent({ ...which, format: 'signed-url' });

      expect(opened).not.toHaveProperty('signedUrl');
      expect(opened).not.toHaveProperty('filePath');
      expect(opened.content?.equals(PHOTO)).toBe(true);
    });

    it("tells a file's type without reading the file", async () => {
      expect(await service.getFileAddress(which)).toEqual({
        mimeType: 'image/jpeg',
        signedUrl: undefined,
      });
      expect(bucket.requests).toEqual([]);
    });

    it('still gives links to files that are not encrypted', async () => {
      process.env.FILE_ENCRYPTION_KEYS = '';

      const opened = await service.fetchFileContent({ ...which, format: 'signed-url' });

      expect('signedUrl' in opened && opened.signedUrl).toContain(
        `${bucket.endpoint}/photos/customer/document-1/photo.jpg?`,
      );
    });
  });
});
