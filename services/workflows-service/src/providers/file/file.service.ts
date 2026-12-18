import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { getFileMetadata } from '@/common/get-file-metadata/get-file-metadata';
import { CustomerService } from '@/customer/customer.service';
import { AwsS3FileConfig } from '@/providers/file/file-provider/aws-s3-file.config';
import { getBucketClient, putInBucket } from '@/providers/file/file-provider/bucket';
import { HttpFileService } from '@/providers/file/file-provider/http-file.service';
import { LocalFileService } from '@/providers/file/file-provider/local-file.service';
import { StorageService } from '@/storage/storage.service';
import type { TProjectId } from '@/types';
import { HttpService } from '@nestjs/axios';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { readFile, writeFile } from 'fs/promises';
import { Base64 } from 'js-base64';
import mime from 'mime';
import { z } from 'zod';

// What a stored name may end in. A name the file came with could hold anything after its dot.
const EXTENSION = /^[a-z0-9]{1,8}$/i;

@Injectable()
export class FileService {
  constructor(
    private readonly storageService: StorageService,
    protected readonly logger: AppLoggerService,
    protected readonly httpService: HttpService,
    protected readonly customerService: CustomerService,
  ) {}

  /** Stores a file that a request describes: one at a web address, or sent along as base64. */
  async copyToDestinationAndCreate(
    fileDetails: { id: string; uri: string; provider: string; fileName: string },
    entityId: string,
    projectId: TProjectId,
    customerName: string,
  ) {
    const { provider, uri, fileName } = fileDetails;

    return await this.store({
      content: await this.fetchSource({ provider, uri }),
      // A base64 file's address is the file itself, and no name.
      fileName: fileName || (provider === 'base64' ? undefined : uri),
      recordedFileName: fileName,
      entityId,
      projectId,
      customerName,
    });
  }

  async uploadNewFile(projectId: string, entityId: string, file: Express.Multer.File) {
    const customer = await this.customerService.getByProjectId(projectId);

    if (!entityId) {
      throw new NotFoundException("Workflow doesn't exists");
    }

    return await this.store({
      content: file.buffer ?? (await readFile(file.path)),
      fileName: file.originalname,
      recordedFileName: file.originalname,
      entityId,
      projectId,
      customerName: customer.name,
    });
  }

  /**
   * The provider and the address come from a request, so only what a request may name is read: a
   * path on this server or a name in the bucket would open other people's files.
   */
  private async fetchSource({ provider, uri }: { provider: string; uri: string }) {
    if (provider === 'base64' && z.string().refine(Base64.isValid).safeParse(uri).success) {
      return Buffer.from(uri, 'base64');
    }

    if (provider === 'http' && z.string().url().safeParse(uri).success) {
      try {
        return await new HttpFileService({
          client: this.httpService,
          logger: this.logger,
        }).fetchContent(uri);
      } catch (error) {
        this.logger.log('Unable to download a file', {
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    }

    // Says nothing about the file itself: for base64, the address is the photo.
    throw new BadRequestException(
      'Unable to download file, Please check the validity of the file path and access',
    );
  }

  private async store({
    content,
    fileName,
    recordedFileName,
    entityId,
    projectId,
    customerName,
  }: {
    content: Buffer;
    fileName?: string;
    recordedFileName: string;
    entityId: string;
    projectId: TProjectId;
    customerName: string;
  }) {
    const { mimeType, extension: givenExtension } = await getFileMetadata({
      file: content,
      fileName,
    });
    const extension = [givenExtension, mimeType && mime.getExtension(mimeType)].find(
      candidate => candidate && EXTENSION.test(candidate),
    );
    // The name the file came with is not used: it may say whose it is, or what it shows.
    const storedPath = {
      customerName,
      directory: entityId,
      fileName: `${randomUUID()}${extension ? `.${extension}` : ''}`,
    };
    const bucketName = AwsS3FileConfig.getBucketName(process.env);
    let storedName: string;

    if (bucketName) {
      storedName = Object.values(storedPath).filter(Boolean).join('/');

      await putInBucket(getBucketClient(), {
        bucketName,
        fileNameInBucket: storedName,
        content,
        mimeType,
      });
    } else {
      storedName = new LocalFileService().generateRemotePath(storedPath);

      await writeFile(storedName, content);
    }

    return await this.storageService.createFileLink({
      uri: storedName,
      fileNameOnDisk: storedName,
      userId: entityId,
      fileNameInBucket: bucketName ? storedName : undefined,
      projectId,
      mimeType,
      fileName: recordedFileName,
    });
  }
}
