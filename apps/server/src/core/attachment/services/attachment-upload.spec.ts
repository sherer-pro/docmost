import multipart from '@fastify/multipart';
import fastify from 'fastify';
import { PassThrough, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { AttachmentFileAccessService } from './attachment-file-access.service';
import { AttachmentService } from './attachment.service';

const pageId = '00000000-0000-4000-8000-000000000001';
const attachmentId = '00000000-0000-4000-8000-000000000002';
const previous = {
  id: attachmentId,
  pageId,
  workspaceId: 'w',
  spaceId: 's',
  fileExt: '.txt',
  filePath: `w/files/${attachmentId}/sample.txt`,
};

function fixture() {
  const objects = new Map([[previous.filePath, Buffer.from('original')]]);
  const storage = {
    upload: jest.fn(async (path: string, stream: Readable) => {
      objects.set(path, await buffer(stream));
    }),
    delete: jest.fn(async (path: string) => objects.delete(path)),
  };
  const repo = {
    findById: jest.fn().mockResolvedValue(previous),
    insertAttachment: jest.fn(async (row) => row),
    updateAttachment: jest.fn(async (row) => ({ ...previous, ...row })),
    deleteAttachmentByFilePath: jest.fn(),
  };
  const queue = { add: jest.fn() };
  const service = new AttachmentService(
    storage as any,
    repo as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    queue as any,
    queue as any,
  );
  const access = new AttachmentFileAccessService(
    service,
    { assertCanWritePage: async () => undefined } as any,
    {
      findById: async () => ({ id: pageId, spaceId: previous.spaceId }),
    } as any,
    repo as any,
    { getFileUploadSizeLimit: () => '32B' } as any,
    {} as any,
    storage as any,
    {} as any,
    {} as any,
  );

  async function upload(size: number, replace: boolean) {
    const app = fastify();
    await app.register(multipart);
    app.post('/upload', (request, reply) =>
      access.uploadFile(request, reply, { id: 'u' } as any, { id: 'w' } as any),
    );
    const field = (name: string, value: string) =>
      `--fixture\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
    try {
      return await app.inject({
        method: 'POST',
        url: '/upload',
        headers: { 'content-type': 'multipart/form-data; boundary=fixture' },
        payload:
          (replace ? field('attachmentId', attachmentId) : '') +
          field('pageId', pageId) +
          '--fixture\r\nContent-Disposition: form-data; name="file"; filename="sample.txt"\r\n' +
          'Content-Type: text/plain\r\n\r\n' +
          'x'.repeat(size) +
          '\r\n--fixture--\r\n',
      });
    } finally {
      await app.close();
    }
  }
  return { upload, objects, repo, storage, queue, service };
}

describe('streaming attachment upload', () => {
  it.each([31, 32])('persists all %i bytes within the limit', async (size) => {
    const { upload, objects, repo } = fixture();
    const response = await upload(size, false);
    expect(response.statusCode).toBe(200);
    const [row] = repo.insertAttachment.mock.calls[0];
    expect(row.fileSize).toBe(size);
    expect(objects.get(row.filePath)).toEqual(Buffer.alloc(size, 'x'));
  });

  it.each([false, true])(
    'rejects truncated data before publication (replace %s)',
    async (replace) => {
      const { upload, objects, repo, queue } = fixture();
      const response = await upload(33, replace);
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain('File too large');
      expect(objects).toEqual(
        new Map([[previous.filePath, Buffer.from('original')]]),
      );
      expect(repo.insertAttachment).not.toHaveBeenCalled();
      expect(repo.updateAttachment).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    },
  );

  it('switches paths only after a conditional same-name replacement', async () => {
    const { upload, objects, repo } = fixture();
    expect((await upload(32, true)).statusCode).toBe(200);
    const [row] = repo.updateAttachment.mock.calls[0];
    expect(row.filePath).not.toBe(previous.filePath);
    expect(repo.updateAttachment).toHaveBeenCalledWith(
      row,
      attachmentId,
      previous,
    );
    expect(objects).toEqual(new Map([[row.filePath, Buffer.alloc(32, 'x')]]));
  });

  it('discards the candidate when another update wins', async () => {
    const { upload, objects, repo, queue } = fixture();
    const winner = 'w/files/winner.txt';
    repo.updateAttachment.mockImplementationOnce(async () => {
      objects.delete(previous.filePath);
      objects.set(winner, Buffer.from('new'));
      return undefined;
    });
    expect((await upload(32, true)).statusCode).toBe(409);
    expect(objects).toEqual(new Map([[winner, Buffer.from('new')]]));
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('keeps the published bytes after an ambiguous commit', async () => {
    const { upload, objects, repo, storage } = fixture();
    repo.updateAttachment.mockImplementationOnce(async (row) => {
      repo.findById.mockResolvedValue({ ...previous, ...row });
      throw new Error('lost commit acknowledgement');
    });

    expect((await upload(31, true)).statusCode).toBe(400);
    const [row] = repo.updateAttachment.mock.calls[0];
    expect(objects.get(row.filePath)).toEqual(Buffer.alloc(31, 'x'));
    expect(storage.delete).not.toHaveBeenCalled();
    expect(repo.deleteAttachmentByFilePath).not.toHaveBeenCalled();
  });

  it('cleans the candidate after a premature multipart close', async () => {
    const { service, repo, storage, queue, objects } = fixture();
    const file = new PassThrough();
    file.write(Buffer.from('partial'));
    storage.upload.mockImplementationOnce(async (path, stream) => {
      objects.set(path, Buffer.from('partial'));
      file.destroy();
      await buffer(stream);
    });
    await expect(
      service.uploadFile({
        filePromise: Promise.resolve({
          filename: 'sample.txt',
          mimetype: 'text/plain',
          file,
        } as any),
        pageId,
        attachmentId,
        userId: 'u',
        spaceId: previous.spaceId,
        workspaceId: previous.workspaceId,
      }),
    ).rejects.toThrow('Error uploading file');
    expect(objects).toEqual(
      new Map([[previous.filePath, Buffer.from('original')]]),
    );
    expect(repo.updateAttachment).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('cleans a partial write without touching the old object', async () => {
    const { upload, objects, storage, repo, queue } = fixture();
    storage.upload.mockImplementationOnce(async (path, stream) => {
      objects.set(path, (await buffer(stream)).subarray(0, 3));
      throw new Error('partial write');
    });
    expect((await upload(32, true)).statusCode).toBe(400);
    expect(objects).toEqual(
      new Map([[previous.filePath, Buffer.from('original')]]),
    );
    expect(repo.updateAttachment).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });
});
