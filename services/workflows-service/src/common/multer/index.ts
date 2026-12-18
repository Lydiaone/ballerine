import { ConfigService } from '@nestjs/config';
import { MulterModuleOptions } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { AwsS3FileConfig } from '@/providers/file/file-provider/aws-s3-file.config';
import os from 'os';
import { BucketStorage } from '@/storage/bucket-storage';
import { getFileName } from '@/storage/get-file-name';

export const multerFactory = (configService: ConfigService): MulterModuleOptions => {
  const processEnv = process.env;

  const options: MulterModuleOptions = {
    limits: {
      fileSize: 1024 * 1024 * 10, // 10MB
      files: 10,
    },
  };

  // TODO: init storage by env var: if S3 env var exists
  if (AwsS3FileConfig.isConfigured(processEnv)) {
    options.storage = new BucketStorage();
  } else {
    options.storage = diskStorage({
      destination: os.tmpdir,
      filename: getFileName,
    });
  }

  return options;
};
