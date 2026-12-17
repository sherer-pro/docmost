import {
  ATTACHMENT_CONTENT_INDEX_VERSION,
  AttachmentContentService,
} from './attachment-content.service';

describe('AttachmentContentService', () => {
  const createDb = (
    attachment: Record<string, unknown>,
    opts: { claim?: boolean } = {},
  ) => {
    const selectQuery: any = {
      select: jest.fn(() => selectQuery),
      where: jest.fn(() => selectQuery),
      executeTakeFirst: jest.fn().mockResolvedValue(attachment),
    };
    const updates: Array<Record<string, unknown>> = [];
    const updateQuery: any = {
      set: jest.fn((value: Record<string, unknown>) => {
        updates.push(value);
        return updateQuery;
      }),
      where: jest.fn(() => updateQuery),
      returning: jest.fn(() => updateQuery),
      execute: jest.fn().mockResolvedValue([]),
      executeTakeFirst: jest
        .fn()
        .mockResolvedValue(
          opts.claim === false ? undefined : { id: attachment.id },
        ),
    };

    return {
      db: {
        selectFrom: jest.fn(() => selectQuery),
        updateTable: jest.fn(() => updateQuery),
      },
      updates,
      updateQuery,
    };
  };

  const createService = (
    attachment: Record<string, unknown>,
    storage = { read: jest.fn() },
    opts: { claim?: boolean } = {},
  ) => {
    const { db, updates, updateQuery } = createDb(attachment, opts);
    const storageWithExists = {
      exists: jest.fn().mockResolvedValue(true),
      ...storage,
    };
    const service = new AttachmentContentService(
      storageWithExists as any,
      db as any,
      { add: jest.fn() } as any,
      { add: jest.fn() } as any,
    );
    return { service, updates, updateQuery };
  };

  it('normalizes extracted text and enforces the character cap', () => {
    const { service } = createService({});
    const nul = String.fromCharCode(0);
    const input = `  first${nul}   line\r\n\r\n\r\nsecond ${'x'.repeat(
      1_000_100,
    )}`;

    const result = (service as any).normalizeText(input);

    expect(result).toHaveLength(1_000_000);
    expect(result.startsWith('first line\n\nsecond ')).toBe(true);
    expect(result).not.toContain(nul);
  });

  it('skips unsupported attachment formats without reading them', async () => {
    const storage = { read: jest.fn() };
    const { service, updates } = createService(
      {
        id: 'attachment-1',
        filePath: 'files/data.bin',
        fileName: 'data.bin',
        fileExt: '.bin',
        fileSize: 100,
        updatedAt: new Date(),
      },
      storage,
    );

    await service.indexAttachment('attachment-1');

    expect(storage.read).not.toHaveBeenCalled();
    expect(updates).toContainEqual(
      expect.objectContaining({
        contentIndexStatus: 'skipped',
        contentIndexError: 'unsupported_type',
      }),
    );
  });

  it.each(['.md', '.txt'])(
    'indexes UTF-8 content from %s attachments',
    async (fileExt) => {
      const storage = {
        read: jest
          .fn()
          .mockResolvedValue(
            Buffer.from('\ufeff# Terms\n\nMinimum term: 6 months.'),
          ),
      };
      const { service } = createService(
        {
          id: 'attachment-1',
          filePath: `files/document${fileExt}`,
          fileName: `document${fileExt}`,
          fileExt,
          fileSize: 80,
          contentIndexStatus: 'pending',
        },
        storage,
      );
      const save = jest
        .spyOn(service as any, 'saveExtractedText')
        .mockResolvedValue(undefined);

      await service.indexAttachment('attachment-1');

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'attachment-1' }),
        '# Terms\n\nMinimum term: 6 months.',
        expect.any(Date),
      );
    },
  );

  it.each([Buffer.from([0xff, 0xfe]), Buffer.from('binary\0data')])(
    'rejects invalid or binary text without indexing replacement characters',
    async (buffer) => {
      const { service, updates } = createService(
        {
          id: 'attachment-1',
          filePath: 'files/data.txt',
          fileName: 'data.txt',
          fileExt: '.txt',
          fileSize: buffer.length,
          contentIndexStatus: 'pending',
        },
        { read: jest.fn().mockResolvedValue(buffer) },
      );
      const save = jest.spyOn(service as any, 'saveExtractedText');

      await service.indexAttachment('attachment-1');

      expect(save).not.toHaveBeenCalled();
      expect(updates).toContainEqual(
        expect.objectContaining({
          contentIndexStatus: 'skipped',
          contentIndexError: 'invalid_utf8_text',
        }),
      );
    },
  );

  it('marks oversized supported files as skipped without reading them', async () => {
    const storage = { read: jest.fn() };
    const { service, updates } = createService(
      {
        id: 'attachment-1',
        filePath: 'files/large.pdf',
        fileName: 'large.pdf',
        fileExt: '.pdf',
        fileSize: 50 * 1024 * 1024 + 1,
        contentIndexStatus: 'pending',
        updatedAt: new Date(),
      },
      storage,
    );

    await service.indexAttachment('attachment-1');

    expect(storage.read).not.toHaveBeenCalled();
    expect(updates).toContainEqual(
      expect.objectContaining({
        contentIndexStatus: 'skipped',
        contentIndexError: 'file_too_large',
      }),
    );
  });

  it('never retries an attachment that already failed permanently', async () => {
    const storage = { read: jest.fn() };
    const { service, updates } = createService(
      {
        id: 'attachment-1',
        filePath: 'files/broken.pdf',
        fileName: 'broken.pdf',
        fileExt: '.pdf',
        fileSize: 100,
        contentIndexStatus: 'failed',
        updatedAt: new Date(),
      },
      storage,
    );

    await service.indexAttachment('attachment-1');

    expect(storage.read).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it('re-runs a failed attachment when a retry is requested', async () => {
    const storage = {
      read: jest.fn().mockRejectedValue(new Error('bucket unreachable')),
    };
    const { service, updates } = createService(
      {
        id: 'attachment-1',
        filePath: 'files/broken.pdf',
        fileName: 'broken.pdf',
        fileExt: '.pdf',
        fileSize: 100,
        contentIndexStatus: 'failed',
        updatedAt: new Date(),
      },
      storage,
    );

    await expect(
      service.indexAttachment('attachment-1', { retryFailed: true }),
    ).rejects.toThrow('bucket unreachable');

    expect(storage.read).toHaveBeenCalled();
    // A storage outage must not become a terminal state.
    expect(updates).toContainEqual(
      expect.objectContaining({
        contentIndexStatus: 'pending',
        contentIndexError: 'storage_unavailable',
      }),
    );
  });

  it('releases the claim when storage disappears between exists and read', async () => {
    const storage = {
      exists: jest.fn().mockResolvedValue(true),
      read: jest
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('file disappeared'), { code: 'ENOENT' }),
        ),
    };
    const { service, updates } = createService(
      {
        id: 'attachment-1',
        filePath: 'files/disappearing.pdf',
        fileName: 'disappearing.pdf',
        fileExt: '.pdf',
        fileSize: 100,
        contentIndexStatus: 'pending',
      },
      storage,
    );

    await expect(service.indexAttachment('attachment-1')).rejects.toThrow(
      'file disappeared',
    );

    expect(storage.exists).toHaveBeenCalledWith('files/disappearing.pdf');
    expect(storage.read).toHaveBeenCalledWith('files/disappearing.pdf');
    expect(updates).toContainEqual(
      expect.objectContaining({
        contentIndexStatus: 'pending',
        contentIndexError: 'storage_unavailable',
      }),
    );
  });

  it('releases only the current claim and retries a failed index transaction', async () => {
    const file = {
      id: 'attachment-1',
      filePath: 'files/document.txt',
      fileExt: '.txt',
      fileSize: 5,
      contentIndexStatus: 'pending',
    };
    const { db, updates, updateQuery } = createDb(file);
    const failure = new Error('transaction unavailable');
    const execute = jest
      .fn()
      .mockRejectedValueOnce(failure)
      .mockImplementation((callback) => callback(db));
    const search = { add: jest.fn() };
    const service = new AttachmentContentService(
      {
        exists: async () => true,
        read: async () => Buffer.from('hello'),
      } as any,
      { ...db, transaction: () => ({ execute }) } as any,
      {} as any,
      search as any,
    );

    await expect(service.indexAttachment(file.id)).rejects.toBe(failure);
    expect(updates.at(-1)).toMatchObject({
      contentIndexStatus: 'pending',
      contentIndexError: 'index_write_failed',
      contentIndexStartedAt: null,
    });
    expect(updateQuery.where).toHaveBeenCalledWith(
      'contentIndexStartedAt',
      '=',
      updates[0].contentIndexStartedAt,
    );
    expect(updateQuery.where).toHaveBeenCalledWith(
      'contentIndexStatus',
      '=',
      'processing',
    );
    expect(search.add).not.toHaveBeenCalled();

    await service.indexAttachment(file.id);
    expect(updates.at(-1)).toMatchObject({
      contentIndexStatus: 'ready',
      textContent: 'hello',
    });
    expect(search.add).toHaveBeenCalledTimes(1);
  });

  it('does not re-extract content that is already at the current version', async () => {
    const storage = { read: jest.fn() };
    const { service, updates } = createService(
      {
        id: 'attachment-1',
        filePath: 'files/document.pdf',
        fileName: 'document.pdf',
        fileExt: '.pdf',
        fileSize: 100,
        contentIndexStatus: 'ready',
        contentIndexVersion: ATTACHMENT_CONTENT_INDEX_VERSION,
        updatedAt: new Date(),
      },
      storage,
    );

    await service.indexAttachment('attachment-1');

    expect(storage.read).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it('claims ready content again when its extraction version is stale', async () => {
    const storage = { read: jest.fn().mockResolvedValue(Buffer.from('pdf')) };
    const { service, updateQuery } = createService(
      {
        id: 'attachment-1',
        filePath: 'files/document.pdf',
        fileName: 'document.pdf',
        fileExt: '.pdf',
        fileSize: 100,
        contentIndexStatus: 'ready',
        contentIndexVersion: ATTACHMENT_CONTENT_INDEX_VERSION - 1,
      },
      storage,
    );
    jest
      .spyOn(service as any, 'extractPdfText')
      .mockResolvedValue('fresh content');
    jest
      .spyOn(service as any, 'saveExtractedText')
      .mockResolvedValue(undefined);

    await service.indexAttachment('attachment-1');

    const statusPredicate = updateQuery.where.mock.calls.find(
      ([predicate]: [unknown]) => typeof predicate === 'function',
    )?.[0] as ((eb: any) => unknown) | undefined;
    const eb: any = (column: string, operator: string, value: unknown) => ({
      column,
      operator,
      value,
    });
    eb.and = (expressions: unknown[]) => expressions;
    eb.or = (expressions: unknown[]) => expressions;
    expect(statusPredicate).toBeDefined();
    expect(JSON.stringify(statusPredicate?.(eb))).toContain('ready');
    expect(storage.read).toHaveBeenCalled();
  });

  it('aborts extraction work that outlives the deadline', async () => {
    const { service } = createService({});
    const neverSettles = new Promise(() => undefined);

    await expect(
      (service as any).withDeadline(neverSettles, Date.now() + 20),
    ).rejects.toThrow('Attachment text extraction timed out');
  });

  it('stores derived text without changing the attachment business timestamp', async () => {
    const set = jest.fn();
    const updateQuery: any = {
      set: jest.fn((value) => {
        set(value);
        return updateQuery;
      }),
      where: jest.fn(() => updateQuery),
      returning: jest.fn(() => updateQuery),
      executeTakeFirst: jest.fn().mockResolvedValue({ id: 'attachment-1' }),
    };
    const searchQueue = { add: jest.fn().mockResolvedValue(undefined) };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (trx: unknown) => unknown) =>
          callback({ updateTable: jest.fn(() => updateQuery) }),
      })),
    };
    const service = new AttachmentContentService(
      {} as any,
      db as any,
      {} as any,
      searchQueue as any,
    );

    await (service as any).saveExtractedText(
      {
        id: 'attachment-1',
        filePath: 'files/document.pdf',
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      },
      'indexed content',
      new Date('2026-01-01T00:00:01Z'),
    );

    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        textContent: 'indexed content',
        contentIndexStatus: 'ready',
        contentIndexVersion: ATTACHMENT_CONTENT_INDEX_VERSION,
      }),
    );
    expect(set.mock.calls[0][0]).not.toHaveProperty('updatedAt');
    expect(searchQueue.add).toHaveBeenCalledWith(
      'search-index-attachment',
      { attachmentIds: ['attachment-1'] },
      expect.objectContaining({ attempts: 3 }),
    );
  });

  it('keeps successfully extracted text ready when search queueing is unavailable', async () => {
    const updateQuery: any = {
      set: jest.fn(() => updateQuery),
      where: jest.fn(() => updateQuery),
      returning: jest.fn(() => updateQuery),
      executeTakeFirst: jest.fn().mockResolvedValue({ id: 'attachment-1' }),
    };
    const searchQueue = {
      add: jest.fn().mockRejectedValue(new Error('synthetic Redis outage')),
    };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (trx: unknown) => unknown) =>
          callback({ updateTable: jest.fn(() => updateQuery) }),
      })),
    };
    const service = new AttachmentContentService(
      {} as any,
      db as any,
      {} as any,
      searchQueue as any,
    );

    await expect(
      (service as any).saveExtractedText(
        {
          id: 'attachment-1',
          filePath: 'files/document.pdf',
        },
        'indexed content',
        new Date('2026-01-01T00:00:01Z'),
      ),
    ).resolves.toBeUndefined();

    expect(updateQuery.set).toHaveBeenCalledWith(
      expect.objectContaining({
        textContent: 'indexed content',
        contentIndexStatus: 'ready',
      }),
    );
  });

  it('does not publish extracted text after the attachment is deleted', async () => {
    const updateQuery: any = {
      set: jest.fn(() => updateQuery),
      where: jest.fn(() => updateQuery),
      returning: jest.fn(() => updateQuery),
      executeTakeFirst: jest.fn().mockResolvedValue(undefined),
    };
    const searchQueue = { add: jest.fn() };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (trx: unknown) => unknown) =>
          callback({ updateTable: jest.fn(() => updateQuery) }),
      })),
    };
    const service = new AttachmentContentService(
      {} as any,
      db as any,
      {} as any,
      searchQueue as any,
    );

    await (service as any).saveExtractedText(
      {
        id: 'attachment-1',
        filePath: 'files/deleted.pdf',
      },
      'must not be published',
      new Date('2026-01-01T00:00:01Z'),
    );

    expect(searchQueue.add).not.toHaveBeenCalled();
    expect(updateQuery.where).toHaveBeenCalledWith('deletedAt', 'is', null);
    expect(updateQuery.where).toHaveBeenCalledWith(
      'contentIndexStatus',
      '=',
      'processing',
    );
  });
});
