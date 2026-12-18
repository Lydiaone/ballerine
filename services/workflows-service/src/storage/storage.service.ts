import { Injectable } from '@nestjs/common';
import { FileRepository } from './storage.repository';
import { IFileIds } from './types';
import { File, Prisma } from '@prisma/client';
import type { TProjectId, TProjectIds } from '@/types';
import * as errors from '@/errors';
import mime from 'mime';
import { createPresignedUrlWithClient } from '@/storage/get-file-storage-manager';
import { getBucketClient, readFromBucket } from '@/providers/file/file-provider/bucket';
import { deleteStoredFile } from '@/collection-flow/verification/erasure/stored-file';
import { isFileEncryptionOn } from '@/providers/file/file-encryption';
import { AwsS3FileConfig } from '@/providers/file/file-provider/aws-s3-file.config';
import { isBase64 } from '@/common/utils/is-base64/is-base64';
import path from 'path';
import os from 'os';
import { HttpFileService } from '@/providers/file/file-provider/http-file.service';
import { z } from 'zod';
import { HttpService } from '@nestjs/axios';
import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { readFileSync } from 'fs';

@Injectable()
export class StorageService {
  constructor(
    protected readonly fileRepository: FileRepository,
    protected readonly httpService: HttpService,
    protected readonly logger: AppLoggerService,
  ) {}

  /**
   * Records a file that was just stored. When that fails the file is deleted again: without a
   * record, nothing would find it to delete it later.
   */
  async createFileLink({
    uri,
    fileNameOnDisk,
    fileName,
    userId,
    fileNameInBucket,
    projectId,
    mimeType,
  }: Pick<
    Prisma.FileCreateInput,
    'uri' | 'fileNameOnDisk' | 'userId' | 'fileNameInBucket' | 'mimeType' | 'fileName'
  > & {
    projectId: TProjectId;
  }) {
    const data = {
      uri,
      fileNameOnDisk,
      fileName,
      userId,
      fileNameInBucket,
      mimeType,
      projectId,
    };

    try {
      return await this.fileRepository.create({ data, select: { id: true, mimeType: true } });
    } catch (error) {
      await deleteStoredFile({
        id: '',
        fileNameOnDisk,
        fileNameInBucket: fileNameInBucket ?? null,
      }).catch(() => this.logger.error('A stored file without a record could not be deleted'));

      throw error;
    }
  }

  async getFileById({ id }: IFileIds, projectIds: TProjectIds, args?: Prisma.FileFindFirstArgs) {
    return await this.fileRepository.findById({ id }, args || {}, projectIds);
  }

  async fetchFileContent({
    id,
    projectIds,
    format,
  }: {
    id: string;
    projectIds: TProjectIds;
    format?: string;
  }) {
    const persistedFile = await this.getFileById({ id }, projectIds, {});

    if (!persistedFile) {
      throw new errors.NotFoundException('file not found');
    }

    const mimeType = this.getMimeType(persistedFile);

    if (format === 'signed-url') {
      const signedUrl = await this.createSignedUrl(persistedFile, mimeType);

      if (signedUrl) return { signedUrl, mimeType };
    }

    if (persistedFile.fileNameInBucket) {
      // Kept in memory: decrypted, it is not written to this server's disk.
      const content = await readFromBucket(getBucketClient(), {
        bucketName: AwsS3FileConfig.getBucketName(process.env) as string,
        fileNameInBucket: persistedFile.fileNameInBucket,
      });

      return { content, mimeType };
    }

    if (!isBase64(persistedFile.uri) && this._isUri(persistedFile)) {
      const downloadFilePath = await this.__downloadFileFromRemote(persistedFile);

      const filePath = this.__getAbsoluteFilePAth(downloadFilePath);

      return { filePath: filePath, mimeType, isTemporaryCopy: true };
    }

    const filePath = this.__getAbsoluteFilePAth(persistedFile.fileNameOnDisk);

    return { filePath: filePath, mimeType };
  }

  /** A file's type, and the address it can be opened at if it has one. Does not read the file. */
  async getFileAddress({ id, projectIds }: { id: string; projectIds: TProjectIds }) {
    const persistedFile = await this.getFileById({ id }, projectIds, {});

    if (!persistedFile) {
      throw new errors.NotFoundException('file not found');
    }

    const mimeType = this.getMimeType(persistedFile);

    return { mimeType, signedUrl: await this.createSignedUrl(persistedFile, mimeType) };
  }

  private getMimeType({ mimeType, fileName, uri }: File) {
    return mimeType || mime.getType(fileName || uri || '') || 'image/jpeg';
  }

  /**
   * An address that opens a file straight from the bucket. An encrypted file has none, since only
   * this service can read it: it is sent by the content route instead.
   */
  private async createSignedUrl({ fileNameInBucket }: File, mimeType: string) {
    if (!fileNameInBucket || isFileEncryptionOn(process.env)) return undefined;

    return await createPresignedUrlWithClient({
      bucketName: AwsS3FileConfig.getBucketName(process.env) as string,
      fileNameInBucket,
      mimeType,
    });
  }

  private __getAbsoluteFilePAth(filePath: string) {
    if (!path.isAbsolute(filePath)) {
      return filePath;
    }

    const rootDir = path.parse(os.homedir()).root;

    return path.join(rootDir, filePath);
  }

  private async __downloadFileFromRemote(persistedFile: File) {
    const localeFilePath = `${os.tmpdir()}/${persistedFile.id}`;
    const downloadedFilePath = await new HttpFileService({
      client: this.httpService,
      logger: this.logger,
    }).download(persistedFile.uri, localeFilePath);

    return downloadedFilePath;
  }

  _isUri(persistedFile: File) {
    return z.string().url().safeParse(persistedFile.uri).success;
  }

  fileToBase64(filepath: string): string {
    const fileBuffer = readFileSync(filepath);

    const base64String = fileBuffer.toString('base64');

    return base64String;
  }
}
