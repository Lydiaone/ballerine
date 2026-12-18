import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

import { decryptFile, encryptFile, isFileEncryptionOn } from '@/providers/file/file-encryption';
import { AwsS3FileConfig } from '@/providers/file/file-provider/aws-s3-file.config';

/**
 * The only way files get into the bucket and out of it. Encryption happens here, so whatever
 * stores or reads a file must come through these functions.
 */
interface IObject {
  bucketName: string;
  fileNameInBucket: string;
}

let client: S3Client | undefined;

/** One client for the service: each keeps its own connections. */
export const getBucketClient = () =>
  (client ??= new S3Client(AwsS3FileConfig.fetchClientConfig(process.env)));

export const putInBucket = async (
  s3Client: S3Client,
  {
    bucketName,
    fileNameInBucket,
    content,
    mimeType,
  }: IObject & { content: Buffer; mimeType?: string },
) => {
  await s3Client.send(
    new PutObjectCommand({
      Bucket: bucketName,
      Key: fileNameInBucket,
      Body: encryptFile(content, fileNameInBucket, process.env),
      ContentType: isFileEncryptionOn(process.env) ? 'application/octet-stream' : mimeType,
      ...AwsS3FileConfig.getEncryption(process.env),
    }),
  );
};

export const readFromBucket = async (
  s3Client: S3Client,
  { bucketName, fileNameInBucket }: IObject,
): Promise<Buffer> => {
  const { Body } = await s3Client.send(
    new GetObjectCommand({ Bucket: bucketName, Key: fileNameInBucket }),
  );

  if (!Body) throw new Error('The bucket returned a file without content.');

  return decryptFile(Buffer.from(await Body.transformToByteArray()), fileNameInBucket, process.env);
};

/** A file that does not exist counts as deleted. */
export const deleteFromBucket = async (
  s3Client: S3Client,
  { bucketName, fileNameInBucket }: IObject,
) => {
  try {
    await s3Client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: fileNameInBucket }));
  } catch (error) {
    // S3 answers a missing file like one it deleted; another provider may say it is missing.
    if (!(error instanceof Error && error.name === 'NoSuchKey')) throw error;
  }
};
