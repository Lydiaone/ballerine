import * as common from '@nestjs/common';
import { Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import * as swagger from '@nestjs/swagger';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import type { Response } from 'express';
// import * as nestAccessControl from 'nest-access-control';
import { StorageService } from './storage.service';
import * as errors from '../errors';
import { FILE_MAX_SIZE_IN_BYTE, fileFilter } from './file-filter';
import { manageFileByProvider } from '@/storage/get-file-storage-manager';
import { ProjectIds } from '@/common/decorators/project-ids.decorator';
import type { TProjectId, TProjectIds } from '@/types';
import { CurrentProject } from '@/common/decorators/current-project.decorator';
import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { HttpService } from '@nestjs/axios';
import { getFileMetadata } from '@/common/get-file-metadata/get-file-metadata';
import { sendStoredFile } from '@/storage/send-stored-file';

// Temporarily identical to StorageControllerExternal
const INLINE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];

@swagger.ApiExcludeController()
@swagger.ApiTags('Storage')
@common.Controller('internal/storage')
export class StorageControllerInternal {
  constructor(
    protected readonly service: StorageService,
    // @nestAccessControl.InjectRolesBuilder()
    // protected readonly rolesBuilder: nestAccessControl.RolesBuilder,
    protected readonly logger: AppLoggerService,
    protected readonly httpService: HttpService,
  ) {}

  // curl -v -F "file=@a.jpg" http://localhost:3000/api/v1/internal/storage
  // TODO: - update file to be multi-tenant to the specific s3 bucket
  /**
   * @deprecated
   */
  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      storage: manageFileByProvider(process.env),
      fileFilter,
      limits: { fileSize: FILE_MAX_SIZE_IN_BYTE },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  async uploadFile(
    @UploadedFile() file: Partial<Express.MulterS3.File>,
    @CurrentProject() currentProjectId: TProjectId,
  ) {
    return await this.service.createFileLink({
      uri: file.location || String(file.path),
      fileNameOnDisk: String(file.path),
      fileNameInBucket: file.key,
      fileName: file.originalname,
      // Probably wrong. Would require adding a relationship (Prisma) and using connect.
      userId: '',
      projectId: currentProjectId,
      mimeType:
        file.mimetype ||
        (
          await getFileMetadata({
            file: file.originalname || '',
            fileName: file.originalname || '',
          })
        )?.mimeType,
    });
  }

  // curl -v http://localhost:3000/api/v1/internal/storage/1679322938093
  @common.Get('/:id')
  async getFileById(@ProjectIds() projectIds: TProjectIds, @Param('id') id: string) {
    try {
      // currently ignoring user id due to no user info
      const persistedFile = await this.service.getFileById({ id }, projectIds, {});

      if (!persistedFile) {
        throw new errors.NotFoundException('file not found');
      }

      return persistedFile;
    } catch (error) {
      this.logger.error('Coudlnt get file from remote', { error });
      throw new errors.NotFoundException('file not found');
    }
  }

  // curl -v http://localhost:3000/api/v1/storage/content/1679322938093
  @common.Get('/content/:id')
  async fetchFileContent(
    @ProjectIds() projectIds: TProjectIds,
    @Param('id') id: string,
    @Res() res: Response,
    @Query('format') format: string,
  ) {
    if (format === 'signed-url') {
      const { signedUrl, mimeType } = await this.service.getFileAddress({ id, projectIds });

      // None for an encrypted file: the back office then asks for the file itself.
      return res.json({ signedUrl: signedUrl ?? null, mimeType });
    }

    const fetched = await this.service.fetchFileContent({ id, projectIds });
    const { mimeType } = fetched;

    // Shown in the browser only as what it is: a photo or a PDF. Anything else, such as a
    // page of markup someone uploaded, is handed over as a download and never opened under
    // this address, where it would act with the reviewer's login.
    const isShown = INLINE_TYPES.includes(mimeType ?? '');

    res.set('Content-Type', isShown ? (mimeType as string) : 'application/octet-stream');
    res.set('X-Content-Type-Options', 'nosniff');
    // A person's photo is not kept in the reviewer's browser or along the way.
    res.set('Cache-Control', 'no-store');

    if (!isShown) res.set('Content-Disposition', 'attachment');

    if (fetched.content) return res.send(fetched.content);

    return await sendStoredFile(
      res,
      fetched.filePath!,
      Boolean('isTemporaryCopy' in fetched && fetched.isTemporaryCopy),
    );
  }
}
