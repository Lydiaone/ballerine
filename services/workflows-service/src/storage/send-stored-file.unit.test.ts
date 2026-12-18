import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import type { Response } from 'express';
import { sendStoredFile } from './send-stored-file';

const fakeResponse = (error?: Error & { status?: number }, headersSent = false) => {
  const res = {
    headersSent,
    sendFile: jest.fn((_path: string, done: (error?: Error) => void) => done(error)),
    status: jest.fn(() => res),
    end: jest.fn(),
  };

  return res;
};

describe('sendStoredFile', () => {
  const tempFile = () => {
    const filePath = path.join(mkdtempSync(path.join(tmpdir(), 'send-stored-file-')), 'photo.jpg');

    writeFileSync(filePath, 'photo');

    return filePath;
  };

  it('removes a temporary copy once it is sent', async () => {
    const filePath = tempFile();
    const res = fakeResponse();

    await sendStoredFile(res as unknown as Response, filePath, true);

    expect(res.sendFile).toHaveBeenCalledWith(filePath, expect.any(Function));
    expect(existsSync(filePath)).toBe(false);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('removes it also when sending fails, and answers with an error', async () => {
    const filePath = tempFile();
    const res = fakeResponse(Object.assign(new Error('gone'), { status: 404 }));

    await sendStoredFile(res as unknown as Response, filePath, true);

    expect(existsSync(filePath)).toBe(false);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('leaves an original on the disk in place', async () => {
    const filePath = tempFile();

    await sendStoredFile(fakeResponse() as unknown as Response, filePath, false);

    expect(existsSync(filePath)).toBe(true);
  });

  it('answers nothing more when the reader went away half way', async () => {
    const res = fakeResponse(new Error('aborted'), true);

    await sendStoredFile(res as unknown as Response, tempFile(), true);

    expect(res.status).not.toHaveBeenCalled();
  });
});
