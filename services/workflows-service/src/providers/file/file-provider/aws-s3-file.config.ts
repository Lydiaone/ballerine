import { S3ClientConfig } from '@aws-sdk/client-s3';
import { z } from 'zod';

import { isFileEncryptionOn } from '@/providers/file/file-encryption';

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

export class AwsS3FileConfig {
  static isConfigured(processEnv: NodeJS.ProcessEnv) {
    return !!this.getBucketName(processEnv) && !!processEnv[`AWS_REGION`];
  }

  static getBucketName(processEnv: NodeJS.ProcessEnv) {
    return processEnv[`AWS_S3_BUCKET_NAME`];
  }

  /**
   * The address of an S3-compatible storage other than Amazon's, such as DigitalOcean Spaces.
   * Without one, files go to Amazon S3.
   */
  static getEndpoint(processEnv: NodeJS.ProcessEnv) {
    const endpoint = processEnv.AWS_S3_ENDPOINT?.trim();

    if (!endpoint) return undefined;

    const url = z.string().url().safeParse(endpoint).success ? new URL(endpoint) : undefined;

    if (
      !url ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.includes(url.hostname)))
    ) {
      throw new Error('AWS_S3_ENDPOINT must be an https address');
    }

    return endpoint;
  }

  /**
   * Refuses settings with which people's photos would end up stored unencrypted, or somewhere
   * else than meant. Checked when the service starts.
   */
  static assertSafe(processEnv: NodeJS.ProcessEnv) {
    const endpoint = this.getEndpoint(processEnv);
    const isEncrypting = isFileEncryptionOn(processEnv);

    if (!isEncrypting && (endpoint || processEnv.ALLOW_UNENCRYPTED_FILES !== 'true')) {
      throw new Error(
        "FILE_ENCRYPTION_KEYS is not set: people's photos would be stored unencrypted. " +
          'ALLOW_UNENCRYPTED_FILES=true allows that on a developer machine, without AWS_S3_ENDPOINT',
      );
    }

    if (processEnv.ALLOW_UNENCRYPTED_FILES === 'true') {
      if (this.getBucketName(processEnv)?.trim()) {
        throw new Error('ALLOW_UNENCRYPTED_FILES is for a developer machine, not with a bucket');
      }

      if (!isEncrypting) {
        console.warn(
          "ALLOW_UNENCRYPTED_FILES: people's photos are stored unencrypted on this disk",
        );
      }
    }

    if (endpoint && processEnv.AWS_S3_KMS_KEY_ID?.trim()) {
      throw new Error('AWS_S3_KMS_KEY_ID works with Amazon S3 only, not with AWS_S3_ENDPOINT');
    }

    if (isEncrypting || this.getBucketName(processEnv)) {
      const missing = [
        'AWS_S3_BUCKET_NAME',
        'AWS_REGION',
        'AWS_S3_BUCKET_KEY',
        'AWS_S3_BUCKET_SECRET',
      ].filter(name => !processEnv[name]?.trim());

      if (missing.length) {
        throw new Error(
          `The bucket for files needs ${missing.join(', ')}: without a bucket, files are kept ` +
            "unencrypted on this server's disk",
        );
      }
    }
  }

  /**
   * How Amazon encrypts a stored file, on top of this service's own encryption (see
   * file-encryption.ts). S3 encrypts every object in any case; with AWS_S3_KMS_KEY_ID set, it does
   * so with that KMS key, and each use of the key is logged in CloudTrail.
   */
  static getEncryption(processEnv: NodeJS.ProcessEnv) {
    const keyId = processEnv.AWS_S3_KMS_KEY_ID?.trim();

    return keyId
      ? { ServerSideEncryption: 'aws:kms' as const, SSEKMSKeyId: keyId, BucketKeyEnabled: true }
      : {};
  }

  static fetchClientConfig = (processEnv: NodeJS.ProcessEnv, prefix = ''): S3ClientConfig => {
    const data = z
      .object({
        region: z.string(),
        credentials: z.object({
          accessKeyId: z.string(),
          secretAccessKey: z.string(),
        }),
      })
      .parse({
        region: processEnv[`${prefix}AWS_REGION`],
        credentials: {
          accessKeyId: processEnv[`${prefix}AWS_S3_BUCKET_KEY`],
          secretAccessKey: processEnv[`${prefix}AWS_S3_BUCKET_SECRET`],
        },
      });

    const endpoint = this.getEndpoint(processEnv);

    return { ...data, ...(endpoint && { endpoint }) };
  };
}
