import { diskStorage, memoryStorage } from 'multer';
import { getFileName } from '@/storage/get-file-name';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { AwsS3FileConfig } from '@/providers/file/file-provider/aws-s3-file.config';
import { getBucketClient } from '@/providers/file/file-provider/bucket';
import { BucketStorage } from '@/storage/bucket-storage';
import { FILE_MAX_SIZE_IN_BYTE, fileFilter } from '@/storage/file-filter';
import { TLocalFile } from '@/storage/types';
import path from 'path';
import os from 'os';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getSignedUrl as getSignedUrlCF } from 'aws-cloudfront-sign';

export const getDiskStorage = () => {
  const root = path.parse(os.homedir()).root;

  return diskStorage({
    destination: `${root}/tmp`,
    filename: getFileName,
  });
};

/**
 * How a person's photo is received: in memory, up to the size limit. On this server's disk, an
 * upload that breaks off half way would stay behind unencrypted, with nothing pointing to it.
 */
export const photoUpload = {
  storage: memoryStorage(),
  limits: { files: 1, fileSize: FILE_MAX_SIZE_IN_BYTE },
  fileFilter,
};

export const manageFileByProvider = (processEnv: NodeJS.ProcessEnv) => {
  if (AwsS3FileConfig.isConfigured(processEnv)) {
    return new BucketStorage();
  } else {
    return getDiskStorage();
  }
};

export const createPresignedUrlWithClient = async ({
  bucketName,
  fileNameInBucket,
  mimeType,
  service = 'cloudfront',
}: {
  bucketName: string;
  fileNameInBucket: string;
  mimeType?: string;
  service?: 's3' | 'cloudfront';
}): Promise<TLocalFile> => {
  if (
    service === 'cloudfront' &&
    process.env.AWS_S3_CF_URL &&
    process.env.AWS_S3_CF_KEYPAIR_ID &&
    (process.env.AWS_S3_CF_PRIVATE_KEY_BASE64 || process.env.AWS_S3_CF_PRIVATE_KEY)
  ) {
    return cloudfrontPresignedUrl({
      fileNameInBucket,
    });
  }

  return s3PresignedUrl({
    bucketName,
    fileNameInBucket,
    mimeType,
  });
};

export const s3PresignedUrl = async ({
  bucketName,
  fileNameInBucket,
  mimeType,
}: {
  bucketName: string;
  fileNameInBucket: string;
  mimeType?: string;
}) => {
  const command = new GetObjectCommand({
    Bucket: bucketName,
    Key: fileNameInBucket,
    ResponseContentType: mimeType ? mimeType : undefined,
  });

  return getSignedUrl(getBucketClient(), command, { expiresIn: 1800 });
};

export const cloudfrontPresignedUrl = ({ fileNameInBucket }: { fileNameInBucket: string }) => {
  const cfPrivateKey =
    decodeFromBase64(process.env.AWS_S3_CF_PRIVATE_KEY_BASE64) ||
    (process.env.AWS_S3_CF_PRIVATE_KEY as string);

  return getSignedUrlCF(`${process.env.AWS_S3_CF_URL as string}/${fileNameInBucket}`, {
    keypairId: process.env.AWS_S3_CF_KEYPAIR_ID as string,
    expireTime: Date.now() + 1800 * 1000,
    privateKeyString: cfPrivateKey,
  });
};

const decodeFromBase64 = (encodedPrivateKey?: string): string | undefined => {
  if (!encodedPrivateKey) {
    return;
  }

  return Buffer.from(encodedPrivateKey, 'base64').toString('utf-8');
};
