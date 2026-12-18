import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { deleteStoredFile, getLocalStorageRoot } from './stored-file';

describe('deleteStoredFile', () => {
  let home: string;
  let homedir: jest.SpyInstance;

  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'home-'));
    homedir = jest.spyOn(os, 'homedir').mockReturnValue(home);
  });

  afterEach(async () => {
    homedir.mockRestore();
    await rm(home, { recursive: true, force: true });
  });

  const stored = async (relative: string) => {
    const filePath = path.join(getLocalStorageRoot(), relative);

    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, 'photo');

    return filePath;
  };

  const file = (fileNameOnDisk: string) => ({
    id: 'file-1',
    fileNameOnDisk,
    fileNameInBucket: null,
  });

  it('deletes a photo kept on this disk, and its folder once empty', async () => {
    const filePath = await stored('customer-1/document-1/photo.png');

    await deleteStoredFile(file(filePath));

    await expect(stat(filePath)).rejects.toThrow();
    expect(await readdir(path.join(getLocalStorageRoot(), 'customer-1'))).toEqual([]);
  });

  it('keeps the folder while other photos are in it', async () => {
    const first = await stored('customer-1/document-1/one.png');
    const second = await stored('customer-1/document-1/two.png');

    await deleteStoredFile(file(first));

    expect((await stat(second)).isFile()).toBe(true);
  });

  it('counts a photo that is gone already as deleted', async () => {
    await expect(
      deleteStoredFile(file(path.join(getLocalStorageRoot(), 'customer-1/x/gone.png'))),
    ).resolves.toBeUndefined();
  });

  it('touches nothing outside its storage folder, whatever the record says', async () => {
    const outside = path.join(home, 'elsewhere.txt');

    await writeFile(outside, 'not a photo of ours');

    await deleteStoredFile(file(outside));
    await deleteStoredFile(file(path.join(getLocalStorageRoot(), '..', 'elsewhere.txt')));
    await deleteStoredFile(file('https://example.com/photo.png'));

    expect((await stat(outside)).isFile()).toBe(true);
  });

  it('refuses a photo in a bucket when no bucket is configured', async () => {
    const bucket = process.env.AWS_S3_BUCKET_NAME;

    delete process.env.AWS_S3_BUCKET_NAME;

    try {
      await expect(
        deleteStoredFile({ id: 'file-1', fileNameOnDisk: 'x', fileNameInBucket: 'customer/x.png' }),
      ).rejects.toThrow('no bucket is configured');
    } finally {
      if (bucket !== undefined) process.env.AWS_S3_BUCKET_NAME = bucket;
    }
  });
});
