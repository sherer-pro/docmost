import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Readable } from 'stream';
import { AttachmentType } from '../attachment.constants';
import { AttachmentService } from './attachment.service';
import * as attachmentUtils from '../attachment.utils';
import * as fileValidation from '../../../common/helpers/file-validation';

describe('AttachmentService spoof validation', () => {
  const storageService = { upload: jest.fn(), delete: jest.fn() };
  const attachmentRepo = {
    findById: jest.fn(),
    updateAttachment: jest.fn(),
    insertAttachment: jest.fn(),
    deleteAttachmentByFilePath: jest.fn(),
    findBySpaceId: jest.fn(),
    deleteAttachmentById: jest.fn(),
  };
  const userRepo = { findById: jest.fn(), updateUser: jest.fn() };
  const workspaceRepo = {
    findById: jest.fn(),
    updateWorkspace: jest.fn(),
  };
  const spaceRepo = { findById: jest.fn(), updateSpace: jest.fn() };
  const db = {
    selectFrom: jest.fn(),
  };
  const attachmentQueue = { add: jest.fn() };
  const searchQueue = { add: jest.fn() };

  const service = new AttachmentService(
    storageService as any,
    attachmentRepo as any,
    userRepo as any,
    workspaceRepo as any,
    spaceRepo as any,
    db as any,
    attachmentQueue as any,
    searchQueue as any,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uploadImage rejects png extension with zip signature', async () => {
    const zipBuffer = Buffer.from('504b0304140000000800', 'hex');

    const filePromise = Promise.resolve({
      filename: 'avatar.png',
      mimetype: 'image/png',
      toBuffer: jest.fn().mockResolvedValue(zipBuffer),
      file: Readable.from(zipBuffer),
    });

    await expect(
      service.uploadImage(
        filePromise as any,
        AttachmentType.Avatar,
        'user-id',
        'workspace-id',
      ),
    ).rejects.toThrow(BadRequestException);

    expect(storageService.upload).not.toHaveBeenCalled();
  });

  it('uploadFile rejects pdf extension with png signature', async () => {
    const pngBuffer = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

    const filePromise = Promise.resolve({
      filename: 'document.pdf',
      mimetype: 'application/pdf',
      file: Readable.from(pngBuffer),
      fields: {},
    });

    await expect(
      service.uploadFile({
        filePromise: filePromise as any,
        pageId: 'page-id',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(storageService.upload).not.toHaveBeenCalled();
  });

  it('uploadFile rejects mp4 extension with html payload', async () => {
    const htmlBuffer = Buffer.from('<!doctype html><script>alert(1)</script>');

    const filePromise = Promise.resolve({
      filename: 'clip.mp4',
      mimetype: 'text/html',
      file: Readable.from(htmlBuffer),
      fields: {},
    });

    await expect(
      service.uploadFile({
        filePromise: filePromise as any,
        pageId: 'page-id',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(storageService.upload).not.toHaveBeenCalled();
  });
});

describe('AttachmentService uploadFile attachment overwrite validation', () => {
  const storageService = { upload: jest.fn(), delete: jest.fn() };
  const attachmentRepo = {
    findById: jest.fn(),
    updateAttachment: jest.fn(),
    insertAttachment: jest.fn(),
    deleteAttachmentByFilePath: jest.fn(),
    findBySpaceId: jest.fn(),
    deleteAttachmentById: jest.fn(),
  };
  const userRepo = { findById: jest.fn(), updateUser: jest.fn() };
  const workspaceRepo = {
    findById: jest.fn(),
    updateWorkspace: jest.fn(),
  };
  const spaceRepo = { findById: jest.fn(), updateSpace: jest.fn() };
  const db = {
    selectFrom: jest.fn(),
  };
  const attachmentQueue = { add: jest.fn() };
  const searchQueue = { add: jest.fn() };

  const service = new AttachmentService(
    storageService as any,
    attachmentRepo as any,
    userRepo as any,
    workspaceRepo as any,
    spaceRepo as any,
    db as any,
    attachmentQueue as any,
    searchQueue as any,
  );

  const createPreparedFile = () => ({
    fileName: 'diagram.drawio',
    fileExtension: '.drawio',
    fileSize: 128,
    mimeType: 'application/xml',
    multiPartFile: {
      file: Readable.from(Buffer.from('safe-content')),
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();

    // Prepare stable and safe input for uploadFile without real multipart parsing.
    jest
      .spyOn(attachmentUtils, 'prepareFile')
      .mockResolvedValue(createPreparedFile() as any);
    jest
      .spyOn(fileValidation, 'readMagicBytesFromStream')
      .mockResolvedValue(Buffer.from('73616665', 'hex'));
    jest
      .spyOn(fileValidation, 'validateFileExtensionAndSignature')
      .mockResolvedValue();

    storageService.upload.mockResolvedValue(undefined);
    attachmentRepo.updateAttachment.mockResolvedValue({
      id: 'attachment-id',
      fileExt: '.drawio',
    });
  });

  /**
   * Verifies that workspace mismatch blocks overwriting an existing attachment.
   */
  it('throws ForbiddenException when only workspaceId mismatches', async () => {
    attachmentRepo.findById.mockResolvedValue({
      id: 'attachment-id',
      workspaceId: 'workspace-old',
      pageId: 'page-id',
      fileExt: '.drawio',
    });

    await expect(
      service.uploadFile({
        filePromise: Promise.resolve({} as any),
        attachmentId: 'attachment-id',
        pageId: 'page-id',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-new',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  /**
   * Verifies that page mismatch blocks overwrite even when workspace and extension match.
   */
  it('throws ForbiddenException when only pageId mismatches', async () => {
    attachmentRepo.findById.mockResolvedValue({
      id: 'attachment-id',
      workspaceId: 'workspace-id',
      pageId: 'page-old',
      fileExt: '.drawio',
    });

    await expect(
      service.uploadFile({
        filePromise: Promise.resolve({} as any),
        attachmentId: 'attachment-id',
        pageId: 'page-new',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  /**
   * Verifies extension invariant: overwrite is forbidden for a different fileExt.
   */
  it('throws ForbiddenException when only extension mismatches', async () => {
    attachmentRepo.findById.mockResolvedValue({
      id: 'attachment-id',
      workspaceId: 'workspace-id',
      pageId: 'page-id',
      fileExt: '.png',
    });

    await expect(
      service.uploadFile({
        filePromise: Promise.resolve({} as any),
        attachmentId: 'attachment-id',
        pageId: 'page-id',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  /**
   * Full match of all invariants must allow overwrite.
   */
  it('updates existing attachment when workspaceId, pageId and extension match', async () => {
    attachmentRepo.findById.mockResolvedValue({
      id: 'attachment-id',
      workspaceId: 'workspace-id',
      pageId: 'page-id',
      fileExt: '.drawio',
      filePath: 'workspace-id/files/attachment-id/old.drawio',
    });

    await expect(
      service.uploadFile({
        filePromise: Promise.resolve({} as any),
        attachmentId: 'attachment-id',
        pageId: 'page-id',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
      }),
    ).resolves.toMatchObject({ id: 'attachment-id', fileExt: '.drawio' });

    expect(attachmentRepo.updateAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: expect.stringMatching(/^workspace-id\/files\/attachment-id\/[^/]+\/diagram\.drawio$/),
        fileName: 'diagram.drawio',
        mimeType: 'application/xml',
        fileExt: '.drawio',
      }),
      'attachment-id',
      expect.objectContaining({ filePath: 'workspace-id/files/attachment-id/old.drawio' }),
    );
    expect(storageService.delete).toHaveBeenCalledWith(
      'workspace-id/files/attachment-id/old.drawio',
    );
  });

  it('deletes the uploaded file and rejects when metadata insert fails', async () => {
    attachmentRepo.insertAttachment.mockRejectedValue(new Error('db failed'));

    await expect(
      service.uploadFile({
        filePromise: Promise.resolve({} as any),
        pageId: 'page-id',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(storageService.delete).toHaveBeenCalledWith(
      expect.stringMatching(/^workspace-id\/files\/[^/]+\/diagram\.drawio$/),
    );
    expect(attachmentRepo.findById).toHaveBeenCalledWith(
      attachmentRepo.insertAttachment.mock.calls[0][0].id,
    );
    expect(attachmentRepo.deleteAttachmentByFilePath).not.toHaveBeenCalled();
  });

  it('cleans the newly uploaded path when concurrent removal wins the metadata update', async () => {
    attachmentRepo.findById.mockResolvedValue({
      id: 'attachment-id',
      workspaceId: 'workspace-id',
      pageId: 'page-id',
      fileExt: '.drawio',
      filePath: 'workspace-id/files/attachment-id/old.drawio',
    });
    attachmentRepo.updateAttachment.mockResolvedValueOnce(undefined);
    await expect(
      service.uploadFile({
        filePromise: Promise.resolve({} as any),
        attachmentId: 'attachment-id',
        pageId: 'page-id',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
      }),
    ).rejects.toThrow(ConflictException);
    expect(storageService.delete).toHaveBeenCalledWith(
      expect.stringMatching(/^workspace-id\/files\/attachment-id\/[^/]+\/diagram\.drawio$/),
    );
    expect(searchQueue.add).not.toHaveBeenCalled();
  });

  it('keeps a persisted upload when indexing queueing fails', async () => {
    const persistedAttachment = {
      id: 'attachment-id',
      fileExt: '.pdf',
      filePath: 'workspace-id/files/attachment-id/report.pdf',
    };

    jest.spyOn(attachmentUtils, 'prepareFile').mockResolvedValueOnce({
      ...createPreparedFile(),
      fileName: 'report.pdf',
      fileExtension: '.pdf',
      mimeType: 'application/pdf',
    } as any);
    attachmentRepo.insertAttachment.mockResolvedValue(persistedAttachment);
    attachmentQueue.add.mockRejectedValue(new Error('queue unavailable'));

    await expect(
      service.uploadFile({
        filePromise: Promise.resolve({} as any),
        pageId: 'page-id',
        userId: 'user-id',
        spaceId: 'space-id',
        workspaceId: 'workspace-id',
      }),
    ).resolves.toBe(persistedAttachment);

    expect(storageService.delete).not.toHaveBeenCalled();
  });
});
