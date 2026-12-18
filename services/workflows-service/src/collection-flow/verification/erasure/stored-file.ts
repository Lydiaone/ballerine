import { rmdir, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AwsS3FileConfig } from '@/providers/file/file-provider/aws-s3-file.config';
import { deleteFromBucket, getBucketClient } from '@/providers/file/file-provider/bucket';

export interface IStoredFile {
  id: string;
  fileNameOnDisk: string;
  fileNameInBucket: string | null;
}

/** Where files are kept when no bucket is configured (see LocalFileService). */
export const getLocalStorageRoot = () => path.join(os.homedir(), '.ballerine');

const isMissing = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';

/**
 * Deletes what is stored of a file: the object in the bucket, or the file on this server's disk.
 * A file that is already gone counts as deleted. Throws when it could not be deleted.
 *
 * Only files this service stored are touched: on the disk, nothing outside its storage folder,
 * whatever a file record says. A record of a file kept elsewhere, such as at a web address, has
 * nothing here to delete.
 */
export const deleteStoredFile = async ({ fileNameOnDisk, fileNameInBucket }: IStoredFile) => {
  if (fileNameInBucket) {
    const bucket = AwsS3FileConfig.getBucketName(process.env);

    if (!bucket) throw new Error('A photo is kept in a bucket, but no bucket is configured.');

    await deleteFromBucket(getBucketClient(), { bucketName: bucket, fileNameInBucket });

    return;
  }

  const root = getLocalStorageRoot();
  const filePath = path.resolve(fileNameOnDisk.replace(/^file:\/\//, ''));

  if (!filePath.startsWith(`${root}${path.sep}`)) return;

  await unlink(filePath).catch(error => {
    if (!isMissing(error)) throw error;
  });

  // The folder is named after the document or person; it goes once it is empty.
  await rmdir(path.dirname(filePath)).catch(() => undefined);
};
