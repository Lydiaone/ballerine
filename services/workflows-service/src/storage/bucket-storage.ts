import { randomBytes } from 'node:crypto';
import type { Request } from 'express';
import type { StorageEngine } from 'multer';

import { AwsS3FileConfig } from '@/providers/file/file-provider/aws-s3-file.config';
import {
  deleteFromBucket,
  getBucketClient,
  putInBucket,
} from '@/providers/file/file-provider/bucket';

const getBucketName = () => {
  const bucketName = AwsS3FileConfig.getBucketName(process.env);

  if (!bucketName) throw new Error('No bucket is configured.');

  return bucketName;
};

/**
 * Takes an upload straight into the bucket, encrypted, without a copy on this server's disk. The
 * file is held in memory on the way: use it with a `limits.fileSize`.
 */
export class BucketStorage implements StorageEngine {
  _handleFile(
    _req: Request,
    file: Express.Multer.File,
    callback: (error?: unknown, info?: Partial<Express.MulterS3.File>) => void,
  ) {
    this.store(file).then(
      info => callback(null, info),
      error => callback(error),
    );
  }

  _removeFile(_req: Request, file: Express.Multer.File, callback: (error: Error | null) => void) {
    const { key } = file as Express.MulterS3.File;

    if (!key) return callback(null);

    deleteFromBucket(getBucketClient(), {
      bucketName: getBucketName(),
      fileNameInBucket: key,
    }).then(() => callback(null), callback);
  }

  private async store(file: Express.Multer.File) {
    const chunks: Buffer[] = [];

    for await (const chunk of file.stream) chunks.push(chunk as Buffer);

    // Cut off at the size limit: multer refuses the request, and half a file is not stored.
    if ((file.stream as { truncated?: boolean }).truncated) {
      throw new Error('The file is over the size limit.');
    }

    const content = Buffer.concat(chunks);
    const key = randomBytes(16).toString('hex');

    await putInBucket(getBucketClient(), {
      bucketName: getBucketName(),
      fileNameInBucket: key,
      content,
      mimeType: file.mimetype,
    });

    return { key, path: key, location: key, size: content.length };
  }
}
