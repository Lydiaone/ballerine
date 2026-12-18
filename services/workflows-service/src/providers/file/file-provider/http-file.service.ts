import { HttpService } from '@nestjs/axios';
import { TLocalFilePath, TRemoteFileConfig, TRemoteUri } from '@/providers/file/types/files-types';
import { promises as fsPromises } from 'fs';
import axios, { AxiosInstance, AxiosResponse } from 'axios';
import { Readable } from 'stream';
import { IStreamableFileProvider } from '../types/interfaces';
import { LoggerService } from '@nestjs/common';
import { interceptAxiosRequests } from '@/common/http-service/utils';
import {
  isLocalDestinationAllowed,
  publicOnlyLookup,
  toDestination,
} from '@/collection-flow/verification/notifications/webhook-destination';
import { FILE_MAX_SIZE_IN_BYTE } from '@/storage/file-filter';
import http from 'http';
import https from 'https';

export class HttpFileService implements IStreamableFileProvider {
  protected logger: LoggerService;
  protected client: AxiosInstance;
  constructor({ client, logger }: { client: HttpService; logger: LoggerService }) {
    this.logger = logger;
    this.client = client.axiosRef;

    interceptAxiosRequests(this.logger, this.client, HttpFileService.name);
  }

  /**
   * A file at an address that a request named: https on the public internet only (as for status
   * messages, see webhook-destination.ts), so that a request cannot make this server fetch from
   * its own network, and within the size limit for uploads.
   */
  async fetchContent(uri: TRemoteUri): Promise<Buffer> {
    const allowLocal = isLocalDestinationAllowed();
    const url = toDestination(uri, allowLocal);
    const agentOptions = allowLocal ? {} : { lookup: publicOnlyLookup };
    const response = await this.client.get(url.toString(), {
      responseType: 'arraybuffer',
      maxContentLength: FILE_MAX_SIZE_IN_BYTE,
      timeout: 30_000,
      // `timeout` starts again with each piece that arrives; this ends the download as a whole.
      signal: AbortSignal.timeout(30_000),
      // A redirect could lead to an address that was not checked.
      maxRedirects: 0,
      httpAgent: new http.Agent(agentOptions),
      httpsAgent: new https.Agent(agentOptions),
    });

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Error downloading file: ${response.statusText}`);
    }

    return Buffer.from(response.data);
  }

  async download(
    remoteFileConfig: TRemoteFileConfig,
    localFilePath: TLocalFilePath,
  ): Promise<TLocalFilePath> {
    await fsPromises.writeFile(
      localFilePath,
      await this.fetchContent(remoteFileConfig as TRemoteUri),
    );

    return localFilePath;
  }

  async isRemoteExists(remoteFileConfig: TRemoteUri): Promise<boolean> {
    const response = await this.client.head(remoteFileConfig);

    return response.status >= 200 && response.status < 300;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async upload(...any: any): Promise<TRemoteFileConfig> {
    throw new Error('Unable to use upload to uri client');
  }

  async fetchRemoteDownStream(remoteFileConfig: TRemoteFileConfig): Promise<Readable> {
    const remoteUri = remoteFileConfig as TRemoteUri;

    const response: AxiosResponse<Readable> = await axios.get(remoteUri, {
      responseType: 'stream',
    });

    return response.data;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async uploadStream(
    fileStream: Readable,
    remoteFileConfig: TRemoteFileConfig,
  ): Promise<TRemoteFileConfig> {
    throw new Error('Unable to use upload to uri client');
  }

  generateRemotePath({
    fileName,
    customerName,
    directory,
  }: {
    fileName: string;
    customerName: string;
    directory?: string;
  }): string {
    throw new Error('Unable to use upload to uri client');
  }
}
