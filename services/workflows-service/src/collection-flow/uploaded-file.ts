import { UnprocessableEntityException } from '@nestjs/common';
import * as FileType from 'file-type';

// What a person uploads: photos, and scans as PDF. The value is the extension the file gets.
const ACCEPTED_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};
const MAX_NAME_LENGTH = 64;

interface IUpload {
  path?: string;
  buffer?: Buffer;
  mimetype: string;
  originalname: string;
}

/**
 * An upload with its type worked out from its content and a plain name.
 *
 * The type and the name a browser sends with a file are whatever its sender says. Stored as
 * sent, a page of markup named photo.jpg and declared as text/html would later be served as
 * such to the reviewer who opens it, from the back office's own address. A file that is not a
 * photo or a PDF by its content is refused.
 */
export const toCheckedUpload = async <TFile extends IUpload>(file: TFile): Promise<TFile> => {
  // A file that breaks off inside its own header makes the detection throw.
  const detected = await (file.path
    ? FileType.fromFile(file.path)
    : file.buffer
    ? FileType.fromBuffer(file.buffer)
    : Promise.resolve(undefined)
  ).catch(() => undefined);
  const extension = detected && ACCEPTED_TYPES[detected.mime];

  if (!detected || !extension) {
    throw new UnprocessableEntityException(
      'File type not supported: a JPEG, PNG or WebP photo or a PDF is expected.',
    );
  }

  const name =
    file.originalname
      .replace(/\.[^.]*$/, '')
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, MAX_NAME_LENGTH) || 'upload';

  return { ...file, mimetype: detected.mime, originalname: `${name}.${extension}` };
};
