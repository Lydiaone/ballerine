import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { UnprocessableEntityException } from '@nestjs/common';

import { toCheckedUpload } from './uploaded-file';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const PDF = Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj\n');
const HTML = Buffer.from('<!doctype html><html><script src="/api/v1/x"></script></html>');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');

describe('toCheckedUpload', () => {
  let folder: string;

  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'upload-'));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  const stored = async (content: Buffer, originalname: string, mimetype: string) => {
    const filePath = path.join(folder, `${Math.random()}`);

    await writeFile(filePath, content);

    return { path: filePath, originalname, mimetype, size: content.length };
  };

  it('takes the type from the content, whatever the sender declared', async () => {
    const upload = await toCheckedUpload(await stored(JPEG, 'passport_front.jpeg', 'text/html'));

    expect(upload).toMatchObject({ mimetype: 'image/jpeg', originalname: 'passport_front.jpg' });
    expect(upload.size).toBe(JPEG.length);
  });

  it.each([
    ['a PNG', PNG, 'image/png', 'photo.png'],
    ['a PDF', PDF, 'application/pdf', 'photo.pdf'],
  ])('takes %s', async (_name, content, mimetype, originalname) => {
    expect(await toCheckedUpload(await stored(content, 'photo.bin', 'x/y'))).toMatchObject({
      mimetype,
      originalname,
    });
  });

  it.each([
    ['a page of markup named as a photo', HTML, 'x.jpg', 'image/jpeg'],
    ['a page of markup declared as one', HTML, 'x.jpg', 'text/html'],
    ['a drawing that can hold script', SVG, 'x.png', 'image/png'],
    ['a script', Buffer.from('fetch("/api/v1/internal/users")'), 'y.txt', 'application/javascript'],
    ['an empty file', Buffer.alloc(0), 'x.jpg', 'image/jpeg'],
    ['a file that ends inside its header', PNG.subarray(0, 8), 'x.png', 'image/png'],
  ])('refuses %s', async (_name, content, originalname, mimetype) => {
    await expect(toCheckedUpload(await stored(content, originalname, mimetype))).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('keeps only plain characters of the name', async () => {
    const upload = await toCheckedUpload(
      await stored(JPEG, '../../<img src=x onerror=alert(1)>.html.jpg', 'image/jpeg'),
    );

    expect(upload.originalname).toBe('imgsrcxonerroralert1html.jpg');
  });

  it('gives a file a name when nothing of its own is left', async () => {
    expect((await toCheckedUpload(await stored(JPEG, '...', 'image/jpeg'))).originalname).toBe(
      'upload.jpg',
    );
  });

  it('reads a file held in memory', async () => {
    expect(
      await toCheckedUpload({ buffer: JPEG, originalname: 'a.jpg', mimetype: 'image/jpeg' }),
    ).toMatchObject({ mimetype: 'image/jpeg' });
  });
});
