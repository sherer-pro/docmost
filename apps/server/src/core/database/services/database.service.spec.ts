jest.mock('lib0/decoding.js', () => ({ readVarString: jest.fn() }));
jest.mock('../../../integrations/export/utils', () => {
  const actual = jest.requireActual('../../../integrations/export/utils');

  return {
    ...actual,
    replaceInternalLinks: jest.fn((content: unknown) => content),
  };
});
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from './database.service';
import { DatabaseExportService } from './database-export.service';
import { DatabaseViewQueryService } from './database-view-query.service';
import * as JSZip from 'jszip';
import { DatabaseExportFormat } from '../dto/database.dto';
import { ExportFormat } from '../../../integrations/export/dto/export-dto';

describe('DatabaseService mixed tree flows', () => {
  const databaseRepo = {
    lockForMutation: jest.fn(async () => ({ keyPropertyIds: null })),
    insertDatabase: jest.fn(),
    findById: jest.fn(),
    softDeleteDatabase: jest.fn(),
    updateDatabase: jest.fn(),
  };
  const databaseRowRepo = {
    insertRow: jest.fn(),
    findByDatabaseAndPage: jest.fn(),
    findByDatabaseId: jest.fn(),
    findReadableRowPageIds: jest.fn(),
    archiveByPageIds: jest.fn(),
    archiveByDatabaseId: jest.fn(),
    softDetachRowLink: jest.fn(),
  };
  const databaseCellRepo = {
    insertCell: jest.fn(),
    findByDatabaseAndPage: jest.fn(),
    upsertCell: jest.fn(),
    updateCell: jest.fn(),
    softDeleteByDatabaseId: jest.fn(),
  };
  const databasePropertyRepo = {
    findById: jest.fn(),
    findByDatabaseId: jest.fn(),
    insertProperty: jest.fn(),
    updateProperty: jest.fn(),
    softDeleteProperty: jest.fn(),
  };
  const databaseViewRepo = {
    findById: jest.fn(),
    findByDatabaseId: jest.fn(),
    insertView: jest.fn(),
    updateView: jest.fn(),
    softDeleteView: jest.fn(),
    softDeleteByDatabaseId: jest.fn(),
  };
  const pageRepo = {
    findById: jest.fn(),
    updatePage: jest.fn(),
    getPageAndDescendants: jest.fn(),
    removePage: jest.fn(),
  };
  const pageService = { create: jest.fn(), finalizeCreatedPage: jest.fn() };
  const searchProjection = { refreshRow: jest.fn() };
  const exportService = {
    exportDatabaseArchive: jest.fn(),
    exportPages: jest.fn(),
    prepareProsemirrorForExport: jest.fn(),
    turnPageMentionsToLinks: jest.fn(),
    buildPagePdfBody: jest.fn(),
    renderPdfFromHtmlDocument: jest.fn(),
  };
  const userRepo = { findById: jest.fn(), findByIds: jest.fn() };
  const spaceAbility = {
    createForUser: jest.fn(async () => ({ cannot: () => false })),
    assertHasFullSpaceAccess: jest.fn(async () => undefined),
  };
  // Default fixture grants full page access; the access-filtering behaviour is
  // asserted separately in database.service.page-access.spec.ts.
  const allowAllPageIds = new Set<string>();
  const pageAccessService = {
    assertCanReadPage: jest.fn(async () => undefined),
    assertCanWritePage: jest.fn(async () => undefined),
    assertCanCreateChild: jest.fn(async () => undefined),
    getAssignableSpaceUserIds: jest.fn(async (ids: string[]) => new Set(ids)),
    getSidebarAccessSnapshot: jest.fn(async () => ({
      readablePageIds: allowAllPageIds,
      visiblePageIds: allowAllPageIds,
      writablePageIds: allowAllPageIds,
    })),
  };
  const pageHistoryRecorder = {
    recordPageEvent: jest.fn(),
    recordPageEvents: jest.fn(),
    enqueuePageEvents: jest.fn(),
  };
  const notificationOutbox = { enqueueNotificationDispatch: jest.fn() };
  const notificationQueue = {
    add: jest.fn(),
  };

  const updateQuery: any = {};
  updateQuery.set = jest.fn(() => updateQuery);
  updateQuery.where = jest.fn(() => updateQuery);
  updateQuery.execute = jest.fn(async () => []);
  const trx = { updateTable: jest.fn(() => updateQuery) };

  const db = {
    transaction: jest.fn(() => ({
      execute: jest.fn(async (cb) => cb(trx)),
    })),
  };

  const viewQuery = new DatabaseViewQueryService(
    db as any,
    databaseRowRepo as any,
  );
  const listViewRows = jest.spyOn(viewQuery, 'list');
  function givenViewRows(
    items: Array<{ pageId?: string; [key: string]: unknown }>,
  ) {
    for (const row of items) {
      if (row.pageId) allowAllPageIds.add(row.pageId);
    }
    listViewRows.mockResolvedValue({ items, nextCursor: null, hasMore: false });
  }

  const service = new DatabaseService(
    databaseRepo as any,
    databaseRowRepo as any,
    databaseCellRepo as any,
    databasePropertyRepo as any,
    databaseViewRepo as any,
    pageRepo as any,
    pageService as any,
    new DatabaseExportService(exportService as any, pageRepo as any),
    userRepo as any,
    spaceAbility as any,
    pageAccessService as any,
    pageHistoryRecorder as any,
    notificationQueue as any,
    db as any,
    viewQuery,
    searchProjection as any,
    undefined,
    notificationOutbox as any,
  );

  const user = {
    id: '794c4fdd-593f-5179-9391-85a7e55d9ad2',
    locale: 'ru-RU',
    workspaceId: 'ws-1',
  } as any;

  const streamToBuffer = async (
    stream: NodeJS.ReadableStream,
  ): Promise<Buffer> => {
    const chunks: Buffer[] = [];

    return new Promise<Buffer>((resolve, reject) => {
      stream.on('data', (chunk) => {
        if (Buffer.isBuffer(chunk)) {
          chunks.push(chunk);
          return;
        }

        chunks.push(Buffer.from(chunk));
      });
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  };

  beforeEach(() => {
    jest.clearAllMocks();

    const createDefaultPagesZip = (format: ExportFormat) => {
      const extension =
        format === ExportFormat.HTML
          ? 'html'
          : format === ExportFormat.Markdown
            ? 'md'
            : 'pdf';
      const rootPath = `Root.${extension}`;
      const rootContent =
        format === ExportFormat.HTML
          ? '<html><body><article>Root content</article></body></html>'
          : format === ExportFormat.Markdown
            ? '# Root\n\n> **Synced block**\n>\n> Materialized shared text\n\nRoot content'
            : 'root-pdf-original';
      const zip = new JSZip();
      zip.file(rootPath, Buffer.from(rootContent));
      zip.file(
        'docmost-metadata.json',
        JSON.stringify({
          pages: {
            [rootPath]: {
              pageId: 'db-root-page',
              slugId: 'root-slug',
              parentPath: null,
              icon: null,
              position: 'a1',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          },
        }),
      );
      return zip;
    };

    exportService.exportPages.mockImplementation(
      async (_pageId: string, format: ExportFormat) =>
        createDefaultPagesZip(format).generateNodeStream({
          type: 'nodebuffer',
          streamFiles: true,
          compression: 'DEFLATE',
        }),
    );
    const defaultPagesZip = createDefaultPagesZip(ExportFormat.PDF);
    exportService.exportDatabaseArchive.mockResolvedValue({
      fileName: 'database-docmost-archive.zip',
      fileStream: defaultPagesZip.generateNodeStream({
        type: 'nodebuffer',
        streamFiles: true,
      }),
    });
    exportService.turnPageMentionsToLinks.mockImplementation(
      async (content: unknown) => content,
    );
    exportService.prepareProsemirrorForExport.mockImplementation(
      async (content: unknown) => content,
    );
    exportService.buildPagePdfBody.mockResolvedValue({
      title: 'Root',
      bodyHtml: '<article>Root content</article>',
      attachmentTokens: {},
    });
    exportService.renderPdfFromHtmlDocument.mockResolvedValue(
      Buffer.from('%PDF-1.7 mock'),
    );
    databaseRowRepo.findByDatabaseId.mockResolvedValue([]);
    allowAllPageIds.clear();
    allowAllPageIds.add('db-root-page');
    givenViewRows([]);
    databaseRowRepo.findReadableRowPageIds.mockResolvedValue([]);
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([]);
    userRepo.findById.mockResolvedValue(null);
    userRepo.findByIds.mockResolvedValue([]);
    spaceAbility.assertHasFullSpaceAccess.mockResolvedValue(undefined);
    databaseRepo.findById.mockResolvedValue({
      id: 'db-1',
      name: 'Database',
      spaceId: 'space-1',
      workspaceId: 'ws-1',
      pageId: 'db-root-page',
      creatorId: '794c4fdd-593f-5179-9391-85a7e55d9ad2',
      lastUpdatedById: '84423bb3-fd06-5a18-91ce-0badb5da1139',
    });
    pageRepo.findById.mockResolvedValue({
      id: 'db-root-page',
      title: 'Root',
      slugId: 'root-slug',
      content: { type: 'doc', content: [] },
      spaceId: 'space-1',
      workspaceId: 'ws-1',
      parentPageId: null,
      deletedAt: null,
    });
  });

  it('checks manage permission before creating the database page', async () => {
    spaceAbility.createForUser.mockResolvedValueOnce({
      cannot: jest.fn(() => true),
    } as any);

    await expect(
      service.createDatabase(
        { name: 'Blocked database', spaceId: 'space-1' } as any,
        user,
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(pageService.create).not.toHaveBeenCalled();
    expect(databaseRepo.insertDatabase).not.toHaveBeenCalled();
  });

  describe('creating a row in a board column', () => {
    const group = { propertyId: 'status', value: 'todo' };
    const status = {
      id: group.propertyId,
      databaseId: 'db-1',
      workspaceId: 'ws-1',
      type: 'select',
      settings: { options: [{ label: 'Planning', value: 'todo' }] },
    };
    const page = { id: 'new-page', slugId: 'new-slug', title: 'Review' };
    const row = { id: 'new-row', pageId: page.id };
    const createCard = () =>
      service.createRow(
        'db-1',
        { title: page.title, initialGroup: group },
        user,
        'ws-1',
      );

    beforeEach(() => {
      databasePropertyRepo.findById.mockResolvedValue(status);
      pageService.create.mockResolvedValue(page);
      databaseRowRepo.insertRow.mockResolvedValue(row);
    });

    it('creates page, row, initial select and search projection in one transaction', async () => {
      await expect(createCard()).resolves.toEqual({
        ...row,
        slugId: 'new-slug',
      });
      expect(db.transaction).toHaveBeenCalledTimes(1);
      expect(databaseRepo.lockForMutation).toHaveBeenCalledWith('db-1', trx);
      expect(databasePropertyRepo.findById).toHaveBeenCalledWith('status', trx);
      expect(pageService.create).toHaveBeenCalledWith(
        user.id,
        'ws-1',
        expect.objectContaining({
          parentPageId: 'db-root-page',
          title: 'Review',
        }),
        { trx, deferSideEffects: true },
      );
      expect(databaseRowRepo.insertRow).toHaveBeenCalledWith(
        expect.objectContaining({ databaseId: 'db-1', pageId: page.id }),
        trx,
      );
      expect(databaseCellRepo.insertCell).toHaveBeenCalledWith(
        expect.objectContaining({
          databaseId: 'db-1',
          pageId: page.id,
          workspaceId: 'ws-1',
          ...group,
        }),
        trx,
      );
      expect(searchProjection.refreshRow).toHaveBeenCalledWith(
        page.id,
        'ws-1',
        trx,
      );
      expect(pageService.finalizeCreatedPage).toHaveBeenCalledWith(
        page,
        user.id,
      );
      expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenCalledWith(
        expect.objectContaining({
          pageIds: ['db-root-page'],
          changeData: {
            databaseId: 'db-1',
            rowContext: { rowPageId: page.id },
          },
        }),
      );
    });

    it('creates an ordinary row or unassigned card without a status cell', async () => {
      await expect(
        service.createRow('db-1', {}, user, 'ws-1'),
      ).resolves.toEqual({ ...row, slugId: page.slugId });
      expect(databaseCellRepo.insertCell).not.toHaveBeenCalled();
      expect(pageService.finalizeCreatedPage).toHaveBeenCalledTimes(1);
    });

    it.each([
      null,
      { ...status, databaseId: 'another-base' },
      { ...status, workspaceId: 'another-workspace' },
      { ...status, type: 'multi_select' },
      { ...status, settings: { options: [] } },
    ])(
      'rejects a stale or unrelated group before creating a page %#',
      async (property) => {
        databasePropertyRepo.findById.mockResolvedValueOnce(property);
        await expect(createCard()).rejects.toBeInstanceOf(BadRequestException);
        expect(pageService.create).not.toHaveBeenCalled();
        expect(databaseRowRepo.insertRow).not.toHaveBeenCalled();
      },
    );

    it('checks write and child creation permissions before reading the group', async () => {
      pageAccessService.assertCanCreateChild.mockRejectedValueOnce(
        new ForbiddenException(),
      );
      await expect(createCard()).rejects.toBeInstanceOf(ForbiddenException);
      expect(pageAccessService.assertCanWritePage).toHaveBeenCalled();
      expect(databasePropertyRepo.findById).not.toHaveBeenCalled();
      expect(pageService.create).not.toHaveBeenCalled();
    });

    it('aborts the transaction and publishes nothing when the initial cell fails', async () => {
      databaseCellRepo.insertCell.mockRejectedValueOnce(
        new Error('write failed'),
      );
      await expect(createCard()).rejects.toThrow('write failed');
      expect(pageService.finalizeCreatedPage).not.toHaveBeenCalled();
      expect(pageHistoryRecorder.enqueuePageEvents).not.toHaveBeenCalled();
      expect(searchProjection.refreshRow).not.toHaveBeenCalled();
    });
  });

  it('checks read permission before returning database metadata', async () => {
    spaceAbility.createForUser.mockResolvedValueOnce({
      cannot: jest.fn(() => true),
    } as any);

    await expect(
      service.getDatabase('db-1', user, 'ws-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('checks manage permission before mutating database properties', async () => {
    spaceAbility.createForUser.mockResolvedValueOnce({
      cannot: jest.fn(() => true),
    } as any);

    await expect(
      service.createProperty(
        'db-1',
        { name: 'Status', type: 'select' } as any,
        user,
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(databasePropertyRepo.insertProperty).not.toHaveBeenCalled();
  });

  it('reorders database properties with contiguous positions', async () => {
    const properties = [
      {
        id: 'prop-a',
        databaseId: 'db-1',
        name: 'A',
        type: 'multiline_text',
        position: 0,
      },
      {
        id: 'prop-b',
        databaseId: 'db-1',
        name: 'B',
        type: 'multiline_text',
        position: 1,
      },
      {
        id: 'prop-c',
        databaseId: 'db-1',
        name: 'C',
        type: 'multiline_text',
        position: 2,
      },
    ];

    databasePropertyRepo.findById.mockResolvedValue(properties[2]);
    databasePropertyRepo.findByDatabaseId.mockResolvedValue(properties);
    databasePropertyRepo.updateProperty
      .mockResolvedValueOnce({ ...properties[2], position: 0 })
      .mockResolvedValueOnce({ ...properties[0], position: 1 })
      .mockResolvedValueOnce({ ...properties[1], position: 2 });

    const result = await service.updateProperty(
      'db-1',
      'prop-c',
      { position: 0 } as any,
      user,
      'ws-1',
    );
    expect(result).toMatchObject({ id: 'prop-c', position: 0 });
    expect(
      databasePropertyRepo.updateProperty.mock.calls.map(
        ([propertyId, payload, transaction]) => ({
          propertyId,
          payload,
          transaction,
        }),
      ),
    ).toEqual([
      {
        propertyId: 'prop-c',
        payload: { position: 0 },
        transaction: trx,
      },
      {
        propertyId: 'prop-a',
        payload: { position: 1 },
        transaction: trx,
      },
      {
        propertyId: 'prop-b',
        payload: { position: 2 },
        transaction: trx,
      },
    ]);
    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        changeType: 'database.property.updated',
        changeData: expect.objectContaining({
          changes: [
            {
              field: 'position',
              oldValue: 2,
              newValue: 0,
            },
          ],
        }),
      }),
    );
  });

  it('soft-detaches descendants row links and removes descendants pages on row delete', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    pageRepo.getPageAndDescendants.mockResolvedValue([
      { id: 'row-page-1' },
      { id: 'row-page-1-child' },
    ]);

    await service.deleteRow('db-1', 'row-page-1', user, 'ws-1');

    expect(databaseRowRepo.softDetachRowLink).toHaveBeenCalledTimes(2);
    expect(databaseRowRepo.softDetachRowLink).toHaveBeenNthCalledWith(
      1,
      'db-1',
      'row-page-1',
      'ws-1',
    );
    expect(databaseRowRepo.softDetachRowLink).toHaveBeenNthCalledWith(
      2,
      'db-1',
      'row-page-1-child',
      'ws-1',
    );
    expect(pageRepo.removePage).toHaveBeenCalledWith(
      'row-page-1',
      '794c4fdd-593f-5179-9391-85a7e55d9ad2',
      'ws-1',
    );
  });

  it('exports database pdf as zip with merged root pdf only', async () => {
    const exported = await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.PDF,
      user,
      'ws-1',
      false,
    );

    expect(exported.contentType).toBe('application/zip');
    expect(exported.fileName).toBe('database.zip');
    expect(exportService.exportPages).toHaveBeenCalledWith(
      'db-root-page',
      ExportFormat.PDF,
      false,
      false,
      'ru-RU',
      undefined,
      // Descendant pages must be filtered by page access rules.
      user,
    );
    expect(exportService.buildPagePdfBody).toHaveBeenCalledWith(
      expect.objectContaining({
        page: expect.objectContaining({
          id: 'db-root-page',
        }),
        locale: 'ru-RU',
        authorizedUser: user,
      }),
    );
    expect(exportService.renderPdfFromHtmlDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Root',
        bodyHtml: expect.stringContaining('<table>'),
      }),
    );
    expect(exported.fileStream).toBeDefined();

    const zipBuffer = await streamToBuffer(
      exported.fileStream as NodeJS.ReadableStream,
    );
    const zip = await JSZip.loadAsync(zipBuffer);
    const rootPdfEntry = zip.file('Root.pdf');
    const tablePdfEntry = zip.file('database-table.pdf');

    expect(rootPdfEntry).toBeDefined();
    expect(tablePdfEntry).toBeNull();
    if (!rootPdfEntry) {
      throw new Error('Root PDF entry is missing');
    }
    const rootPdfBuffer = await rootPdfEntry.async('nodebuffer');
    expect(rootPdfBuffer.toString('utf8')).toContain('%PDF-1.7 mock');
  }, 15_000);

  it.each([
    DatabaseExportFormat.Docmost,
    DatabaseExportFormat.Markdown,
    DatabaseExportFormat.HTML,
    DatabaseExportFormat.PDF,
  ])(
    'rejects top-level %s export without full space access',
    async (format) => {
      spaceAbility.assertHasFullSpaceAccess.mockRejectedValueOnce(
        new ForbiddenException(),
      );

      await expect(
        service.exportDatabase('db-1', format, user, 'ws-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(exportService.exportPages).not.toHaveBeenCalled();
    },
  );

  it('uses the lossless archive pipeline for Docmost export', async () => {
    const exported = await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.Docmost,
      user,
      'ws-1',
    );

    expect(exportService.exportDatabaseArchive).toHaveBeenCalledWith(
      'db-1',
      user,
    );
    expect(exportService.exportPages).not.toHaveBeenCalled();
    expect(exported.fileName).toBe('database-docmost-archive.zip');
  });

  it('passes the HTTP abort signal to Docmost database archive export', async () => {
    const controller = new AbortController();

    await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.Docmost,
      user,
      'ws-1',
      false,
      false,
      undefined,
      controller.signal,
    );

    expect(exportService.exportDatabaseArchive).toHaveBeenCalledWith(
      'db-1',
      user,
      controller.signal,
    );
  });

  it('allows a writer to export a readable nested database', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'db-root-page',
      title: 'Nested database',
      slugId: 'nested-database',
      content: { type: 'doc', content: [] },
      spaceId: 'space-1',
      workspaceId: 'ws-1',
      parentPageId: 'parent-page',
      deletedAt: null,
    });

    await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.Markdown,
      user,
      'ws-1',
    );

    expect(spaceAbility.assertHasFullSpaceAccess).not.toHaveBeenCalled();
    expect(exportService.exportPages).toHaveBeenCalledWith(
      'db-root-page',
      ExportFormat.Markdown,
      false,
      false,
      'ru-RU',
      undefined,
      // Descendant pages must be filtered by page access rules.
      user,
    );
  });

  it('rejects nested database export without manage-page access', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'db-root-page',
      title: 'Nested database',
      slugId: 'nested-database',
      content: { type: 'doc', content: [] },
      spaceId: 'space-1',
      workspaceId: 'ws-1',
      parentPageId: 'parent-page',
      deletedAt: null,
    });
    spaceAbility.createForUser.mockResolvedValueOnce({
      cannot: () => true,
    } as any);

    await expect(
      service.exportDatabase(
        'db-1',
        DatabaseExportFormat.Markdown,
        user,
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(exportService.exportPages).not.toHaveBeenCalled();
    expect(exportService.exportDatabaseArchive).not.toHaveBeenCalled();
  });

  it.each(['owner', 'admin'])(
    'allows workspace %s to export without a space membership',
    async (role) => {
      await service.exportDatabase(
        'db-1',
        DatabaseExportFormat.Markdown,
        { ...user, role } as any,
        'ws-1',
      );

      expect(spaceAbility.createForUser).not.toHaveBeenCalled();
      expect(spaceAbility.assertHasFullSpaceAccess).toHaveBeenCalledWith(
        expect.objectContaining({ role }),
        'space-1',
      );
      expect(exportService.exportPages).toHaveBeenCalled();
    },
  );

  it('rejects export when the canonical database page is missing', async () => {
    pageRepo.findById.mockResolvedValue(null);

    await expect(
      service.exportDatabase(
        'db-1',
        DatabaseExportFormat.Markdown,
        user,
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(spaceAbility.assertHasFullSpaceAccess).not.toHaveBeenCalled();
    expect(exportService.exportPages).not.toHaveBeenCalled();
  });

  it('renders stored checkbox encodings consistently in Markdown and CSV', async () => {
    const no = '\u043d\u0435\u0442';
    const cases: Array<[string, unknown, boolean]> = [
      ['false', false, false],
      ['no', no, false],
      ['quoted', JSON.stringify(no), false],
      ['nested', JSON.stringify(JSON.stringify(no)), false],
      ['wrapper', { value: no, rawValueBeforeTypeChange: 'old' }, false],
      ['empty', '', false],
      ['null', null, false],
      ['unknown', 'old-token', true],
      ['yes', '\u0434\u0430', true],
      ['true', true, true],
    ];
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'flag', name: 'Flag', type: 'checkbox' },
    ]);
    givenViewRows(
      cases.map(([title, value]) => ({
        pageId: title,
        pageTitle: title,
        cells: [{ propertyId: 'flag', value }],
      })),
    );
    const markdown = await service.buildDatabaseMarkdown('db-1', user, 'ws-1');
    const file = await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.CSV,
      user,
      'ws-1',
    );
    const csv = (
      await streamToBuffer(file.fileStream as NodeJS.ReadableStream)
    ).toString('utf8');
    for (const [title, , expected] of cases) {
      expect(markdown).toContain('| ' + title + ' | ' + expected + ' |');
      expect(csv).toContain('"' + title + '","' + expected + '"');
    }
  });

  it('renders readable table values in database summary PDF html', async () => {
    const assigneeId = '019c8501-f413-737d-8d18-536a9f78d347';
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      {
        id: 'prop-select',
        name: 'Status',
        type: 'select',
        settings: {
          options: [{ value: 'in_progress', label: 'In progress' }],
        },
      },
      { id: 'prop-user', name: 'Assignee', type: 'user', settings: {} },
      { id: 'prop-checkbox', name: 'Done', type: 'checkbox', settings: {} },
    ]);
    givenViewRows([
      {
        id: 'row-1',
        pageTitle: 'Task 1',
        cells: [
          { propertyId: 'prop-select', value: 'in_progress' },
          { propertyId: 'prop-user', value: { id: assigneeId } },
          { propertyId: 'prop-checkbox', value: true },
        ],
      },
    ]);
    userRepo.findByIds.mockResolvedValue([
      { id: assigneeId, name: 'Alice', workspaceId: 'ws-1' },
    ]);

    await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.PDF,
      user,
      'ws-1',
      false,
    );

    const payload = exportService.renderPdfFromHtmlDocument.mock.calls[0][0];
    expect(payload.bodyHtml).toContain('<td>In progress</td>');
    expect(payload.bodyHtml).toContain('<td>Alice</td>');
    expect(payload.bodyHtml).toContain('<td>true</td>');
  });

  it('exports only the filtered, sorted, visible current database view', async () => {
    const codePropertyId = '11111111-1111-4111-8111-111111111111';
    const ownerPropertyId = '22222222-2222-4222-8222-222222222222';
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      {
        id: codePropertyId,
        name: 'Code',
        type: 'multiline_text',
        settings: {},
      },
      {
        id: ownerPropertyId,
        name: 'Owner',
        type: 'multiline_text',
        settings: {},
      },
    ]);
    givenViewRows([
      {
        id: 'row-b',
        pageId: 'row-page-b',
        pageTitle: 'Visible B',
        cells: [
          { propertyId: codePropertyId, value: 'KEEP-B' },
          { propertyId: ownerPropertyId, value: 'Hidden owner B' },
        ],
      },
      {
        id: 'row-a',
        pageId: 'row-page-a',
        pageTitle: 'Visible A',
        cells: [
          { propertyId: codePropertyId, value: 'KEEP-A' },
          { propertyId: ownerPropertyId, value: 'Hidden owner A' },
        ],
      },
    ]);
    allowAllPageIds.add('row-page-hidden');
    databaseRowRepo.findReadableRowPageIds.mockResolvedValue([
      'row-page-a',
      'row-page-b',
      'row-page-hidden',
    ]);
    pageRepo.getPageAndDescendants.mockResolvedValue([
      { id: 'db-root-page', parentPageId: null },
      { id: 'row-page-a', parentPageId: 'db-root-page' },
      { id: 'row-page-a-child', parentPageId: 'row-page-a' },
      { id: 'row-page-hidden', parentPageId: 'row-page-a' },
      { id: 'row-page-b', parentPageId: 'row-page-hidden' },
      { id: 'row-page-hidden-child', parentPageId: 'row-page-hidden' },
    ]);

    await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.PDF,
      user,
      'ws-1',
      true,
      false,
      {
        filters: JSON.stringify([
          {
            propertyId: codePropertyId,
            operator: 'contains',
            value: 'KEEP',
          },
        ]),
        sortPropertyId: codePropertyId,
        sortDirection: 'desc',
        visiblePropertyIds: [codePropertyId],
      },
    );

    expect(listViewRows).toHaveBeenCalledWith(
      expect.objectContaining({
        state: expect.objectContaining({
          filter: expect.objectContaining({
            conditions: [
              expect.objectContaining({
                propertyId: codePropertyId,
                value: 'KEEP',
              }),
            ],
          }),
          sorts: [{ propertyId: codePropertyId, direction: 'desc' }],
        }),
      }),
      {},
    );
    expect(databaseRowRepo.findReadableRowPageIds).toHaveBeenCalledWith(
      'db-1',
      'ws-1',
      'space-1',
      [...allowAllPageIds],
    );
    const payload = exportService.renderPdfFromHtmlDocument.mock.calls[0][0];
    expect(payload.bodyHtml).toContain('<th>Code</th>');
    expect(payload.bodyHtml).not.toContain('<th>Owner</th>');
    expect(payload.bodyHtml).not.toContain('Hidden owner');
    expect(payload.bodyHtml).not.toContain('Filtered out');
    expect(payload.bodyHtml.indexOf('KEEP-B')).toBeLessThan(
      payload.bodyHtml.indexOf('KEEP-A'),
    );

    const allowedPageIds = exportService.exportPages.mock
      .calls[0][7] as Set<string>;
    expect([...allowedPageIds].sort()).toEqual(
      ['db-root-page', 'row-page-a', 'row-page-a-child', 'row-page-b'].sort(),
    );
  });

  it('appends the current database view to the markdown root file', async () => {
    const codePropertyId = '11111111-1111-4111-8111-111111111111';
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      {
        id: codePropertyId,
        name: 'Code',
        type: 'multiline_text',
        settings: {},
      },
    ]);
    givenViewRows([
      {
        id: 'row-a',
        pageId: 'row-page-a',
        pageTitle: 'Visible row',
        cells: [{ propertyId: codePropertyId, value: 'KEEP' }],
      },
    ]);

    const exported = await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.Markdown,
      user,
      'ws-1',
      false,
      false,
      { visiblePropertyIds: [codePropertyId] },
    );
    const zip = await JSZip.loadAsync(
      await streamToBuffer(exported.fileStream as NodeJS.ReadableStream),
    );
    const rootEntry = zip.file('Root.md');
    expect(rootEntry).toBeDefined();
    const rootMarkdown = await rootEntry?.async('text');
    expect(rootMarkdown).toContain(
      '> **Synced block**\n>\n> Materialized shared text',
    );
    expect(rootMarkdown).toContain(
      '## Rows\n\n| Title | Code |\n| --- | --- |\n| Visible row | KEEP |',
    );
  });

  it('keeps pages-like layout and replaces only root pdf when includeChildren=true', async () => {
    databaseRepo.findById.mockResolvedValue({
      id: 'db-1',
      name: 'Main Database',
      spaceId: 'space-1',
      workspaceId: 'ws-1',
      pageId: 'db-root-page',
      creatorId: '794c4fdd-593f-5179-9391-85a7e55d9ad2',
      lastUpdatedById: '84423bb3-fd06-5a18-91ce-0badb5da1139',
    });

    const pagesZip = new JSZip();
    pagesZip.file('Root.pdf', Buffer.from('root-pdf-original'));
    pagesZip.file('rows/Row-1.pdf', Buffer.from('row-pdf'));
    pagesZip.file(
      'docmost-metadata.json',
      JSON.stringify({
        pages: {
          'Root.pdf': {
            pageId: 'db-root-page',
            slugId: 'root-slug',
            parentPath: null,
            icon: null,
            position: 'a1',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          'rows/Row-1.pdf': {
            pageId: 'row-page-1',
            slugId: 'row-1',
            parentPath: 'Root.pdf',
            icon: null,
            position: 'a2',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        },
      }),
    );
    exportService.exportPages.mockResolvedValue(
      pagesZip.generateNodeStream({
        type: 'nodebuffer',
        streamFiles: true,
        compression: 'DEFLATE',
      }),
    );

    const exported = await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.PDF,
      user,
      'ws-1',
      true,
    );

    expect(exportService.exportPages).toHaveBeenCalledWith(
      'db-root-page',
      ExportFormat.PDF,
      false,
      true,
      'ru-RU',
      undefined,
      // Descendant pages must be filtered by page access rules.
      user,
    );
    expect(exportService.renderPdfFromHtmlDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Root',
      }),
    );

    const zipBuffer = await streamToBuffer(
      exported.fileStream as NodeJS.ReadableStream,
    );
    const zip = await JSZip.loadAsync(zipBuffer);

    const rootPdfEntry = zip.file('Root.pdf');
    const childPdfEntry = zip.file('rows/Row-1.pdf');

    expect(zip.file('main-database-table.pdf')).toBeNull();
    expect(rootPdfEntry).toBeDefined();
    expect(childPdfEntry).toBeDefined();
    expect(zip.file('docmost-metadata.json')).toBeDefined();

    if (!rootPdfEntry || !childPdfEntry) {
      throw new Error('Expected root and child PDF entries in the archive');
    }

    const [rootPdfBuffer, childPdfBuffer] = await Promise.all([
      rootPdfEntry.async('nodebuffer'),
      childPdfEntry.async('nodebuffer'),
    ]);

    expect(rootPdfBuffer.toString('utf8')).toContain('%PDF-1.7 mock');
    expect(childPdfBuffer.toString('utf8')).toBe('row-pdf');
  });

  it('forwards includeChildren/includeAttachments for markdown export', async () => {
    const exported = await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.Markdown,
      user,
      'ws-1',
      true,
      true,
    );

    expect(exportService.exportPages).toHaveBeenCalledWith(
      'db-root-page',
      ExportFormat.Markdown,
      true,
      true,
      'ru-RU',
      undefined,
      // Descendant pages must be filtered by page access rules.
      user,
    );
    expect(exported.contentType).toBe('application/zip');
    expect(exported.fileName).toBe('database.zip');
  });

  it('supports html database export via page export pipeline', async () => {
    const exported = await service.exportDatabase(
      'db-1',
      DatabaseExportFormat.HTML,
      user,
      'ws-1',
      false,
      true,
    );

    expect(exportService.exportPages).toHaveBeenCalledWith(
      'db-root-page',
      ExportFormat.HTML,
      true,
      false,
      'ru-RU',
      undefined,
      // Descendant pages must be filtered by page access rules.
      user,
    );
    expect(exported.contentType).toBe('application/zip');
    expect(exported.fileName).toBe('database.zip');

    const zip = await JSZip.loadAsync(
      await streamToBuffer(exported.fileStream as NodeJS.ReadableStream),
    );
    expect(await zip.file('Root.html')?.async('text')).toContain(
      'docmost-database-summary',
    );
  });

  it('renames row, regenerates slug and records rename history event', async () => {
    pageRepo.findById
      .mockResolvedValueOnce({
        id: 'db-root-page',
        workspaceId: 'ws-1',
        spaceId: 'space-1',
        deletedAt: null,
      })
      .mockResolvedValueOnce({
        id: 'row-page-1',
        workspaceId: 'ws-1',
        spaceId: 'space-1',
        deletedAt: null,
      })
      .mockResolvedValueOnce({
        id: 'row-page-1',
        workspaceId: 'ws-1',
        spaceId: 'space-1',
        deletedAt: null,
        title: 'Old row title',
        slugId: 'old-row-slug',
      })
      .mockResolvedValueOnce({
        id: 'row-page-1',
        workspaceId: 'ws-1',
        spaceId: 'space-1',
        deletedAt: null,
        title: 'Renamed row title',
        slugId: 'new-row-slug',
      });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });

    const result = await service.updateRow(
      'db-1',
      'row-page-1',
      { title: 'Renamed row title' } as any,
      user,
      'ws-1',
    );

    expect(pageRepo.updatePage).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Renamed row title',
        lastUpdatedById: '794c4fdd-593f-5179-9391-85a7e55d9ad2',
        workspaceId: 'ws-1',
      }),
      'row-page-1',
    );
    expect(pageRepo.updatePage).toHaveBeenCalledWith(
      expect.objectContaining({
        slugId: expect.any(String),
      }),
      'row-page-1',
    );
    expect(result).toEqual({
      pageId: 'row-page-1',
      title: 'Renamed row title',
      slugId: 'new-row-slug',
    });
    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        changeType: 'database.row.renamed',
      }),
    );
  });

  it('throws when renaming archived row', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: new Date(),
    });

    await expect(
      service.updateRow(
        'db-1',
        'row-page-1',
        { title: 'Renamed row title' } as any,
        user,
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws when renaming non-existing row', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue(null);

    await expect(
      service.updateRow(
        'db-1',
        'row-page-1',
        { title: 'Renamed row title' } as any,
        user,
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('enriches user cells in listRows with user display names', async () => {
    const userId = '019c8501-f413-737d-8d18-536a9f78d347';
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-user', type: 'user' },
    ]);
    givenViewRows([
      {
        id: 'row-1',
        pageId: 'row-page-1',
        cells: [
          {
            propertyId: 'prop-user',
            value: { id: userId },
          },
        ],
      },
    ]);
    userRepo.findByIds.mockResolvedValue([
      {
        id: userId,
        name: 'Jane Doe',
        avatarUrl: '/avatars/jane',
        workspaceId: 'ws-1',
      },
    ]);

    const rows = await service.listRows('db-1', user, 'ws-1');

    expect(rows[0].cells[0].value).toEqual({
      id: userId,
      name: 'Jane Doe',
      avatarUrl: '/avatars/jane',
    });
    expect(userRepo.findByIds).toHaveBeenCalledWith([userId], 'ws-1');
    expect(userRepo.findById).not.toHaveBeenCalled();
  });

  it('loads one hundred distinct user cell references with one repository query', async () => {
    const userIds = Array.from(
      { length: 100 },
      (_, index) =>
        `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    );
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-user', type: 'user' },
    ]);
    givenViewRows(
      userIds.map((id, index) => ({
        id: `row-${index}`,
        pageId: `row-page-${index}`,
        cells: [{ propertyId: 'prop-user', value: { id } }],
      })),
    );
    userRepo.findByIds.mockResolvedValue(
      userIds.map((id, index) => ({
        id,
        name: `User ${index}`,
        workspaceId: 'ws-1',
      })),
    );

    const rows = await service.listRows('db-1', user, 'ws-1');

    expect(rows).toHaveLength(100);
    expect(userRepo.findByIds).toHaveBeenCalledTimes(1);
    expect(userRepo.findByIds).toHaveBeenCalledWith(userIds, 'ws-1');
    expect(userRepo.findById).not.toHaveBeenCalled();
  });

  it('parses serialized user cell value and does not throw on invalid user lookup', async () => {
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-user', type: 'user' },
    ]);
    givenViewRows([
      {
        id: 'row-1',
        pageId: 'row-page-1',
        cells: [
          {
            propertyId: 'prop-user',
            value: '{"id":"019c8501-f413-737d-8d18-536a9f78d347"}',
          },
        ],
      },
    ]);
    userRepo.findByIds.mockRejectedValue(
      new Error('invalid input syntax for type uuid'),
    );

    const rows = await service.listRows('db-1', user, 'ws-1');

    expect(rows[0].cells[0].value).toEqual({
      id: '019c8501-f413-737d-8d18-536a9f78d347',
      name: '019c8501-f413-737d-8d18-536a9f78d347',
      avatarUrl: null,
    });
  });

  it('does not expose a fully deleted workspace user in a saved user cell', async () => {
    const userId = '019c8501-f413-737d-8d18-536a9f78d347';
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-user', type: 'user' },
    ]);
    givenViewRows([
      {
        id: 'row-1',
        pageId: 'row-page-1',
        cells: [{ propertyId: 'prop-user', value: { id: userId } }],
      },
    ]);
    userRepo.findByIds.mockResolvedValue([
      {
        id: userId,
        name: 'Deleted user',
        avatarUrl: null,
        deletedAt: new Date(),
        workspaceId: 'ws-1',
      },
    ]);

    const rows = await service.listRows('db-1', user, 'ws-1');

    expect(rows[0].cells[0].value).toEqual({
      id: userId,
      name: userId,
      avatarUrl: null,
    });
  });

  it('passes legacy filters, sorting and pagination to the registered view query', async () => {
    const propertyId = '11111111-1111-4111-8111-111111111112';
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: propertyId, type: 'multiline_text' },
    ]);
    allowAllPageIds.add('row-page-1');
    const page = {
      items: [{ id: 'row-1', pageId: 'row-page-1', cells: [] }],
      nextCursor: 'cursor-next',
      hasMore: true,
    };
    listViewRows.mockResolvedValue(page);
    const filters = [{ propertyId, operator: 'contains', value: 'hello' }];
    const query = {
      limit: 25,
      cursor: 'cursor-current',
      sortDirection: 'desc' as const,
      sortPropertyId: propertyId,
      filters: JSON.stringify(filters),
    };
    const result = await service.listRows('db-1', user, 'ws-1', query);
    expect(listViewRows).toHaveBeenCalledWith(
      expect.objectContaining({
        databaseId: 'db-1',
        workspaceId: 'ws-1',
        spaceId: 'space-1',
        readablePageIds: [...allowAllPageIds],
        state: expect.objectContaining({
          filter: expect.objectContaining({ conditions: filters }),
          sorts: [{ propertyId, direction: 'desc' }],
        }),
      }),
      query,
    );
    expect(result).toEqual({
      ...page,
      items: [{ ...page.items[0], canWrite: true }],
    });
  });

  it('passes saved view identity, grouping and state on an unpaginated read', async () => {
    const id = '11111111-1111-4111-8111-111111111112';
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id, type: 'checkbox' },
    ]);
    databaseViewRepo.findById.mockResolvedValue({
      id: 'view-1',
      databaseId: 'db-1',
    });
    const query = {
      viewId: 'view-1',
      groupKey: 'false',
      viewState: JSON.stringify({ groupBy: id }),
    };
    await expect(
      service.listRows('db-1', user, 'ws-1', query),
    ).resolves.toEqual([]);
    expect(listViewRows).toHaveBeenCalledWith(
      expect.objectContaining({
        groupKey: 'false',
        viewId: 'view-1',
        state: expect.objectContaining({ groupBy: id }),
      }),
      query,
    );
  });

  it('throws BadRequestException for invalid rows filters', async () => {
    await expect(
      service.listRows('db-1', user, 'ws-1', {
        limit: 20,
        filters: JSON.stringify([
          {
            propertyId: '11111111-1111-4111-8111-111111111112',
            operator: 'invalid',
            value: 'hello',
          },
        ]),
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(databaseRowRepo.findByDatabaseId).not.toHaveBeenCalled();
    expect(listViewRows).not.toHaveBeenCalled();
  });

  it('throws BadRequestException for rows filters with non-uuid propertyId', async () => {
    await expect(
      service.listRows('db-1', user, 'ws-1', {
        limit: 20,
        filters: JSON.stringify([
          {
            propertyId: 'not-a-uuid',
            operator: 'contains',
            value: 'hello',
          },
        ]),
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(databaseRowRepo.findByDatabaseId).not.toHaveBeenCalled();
    expect(listViewRows).not.toHaveBeenCalled();
  });

  it('saves ordered key properties, including an explicit empty layout, under the database lock', async () => {
    databaseRepo.findById.mockResolvedValue({
      id: 'db-1',
      spaceId: 'space-1',
      workspaceId: 'ws-1',
    });
    databaseRepo.updateDatabase.mockResolvedValue({ id: 'db-1' });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'a' },
      { id: 'b' },
    ]);
    for (const keyPropertyIds of [['b', 'a'], [], null]) {
      await service.updateDatabase(
        'db-1',
        { keyPropertyIds, expectedKeyPropertyIds: null },
        user,
        'ws-1',
      );
      expect(databaseRepo.updateDatabase).toHaveBeenLastCalledWith(
        'db-1',
        'ws-1',
        expect.objectContaining({ keyPropertyIds }),
        trx,
      );
    }
    for (const keyPropertyIds of [['a', 'a'], ['foreign']]) {
      await expect(
        service.updateDatabase('db-1', { keyPropertyIds }, user, 'ws-1'),
      ).rejects.toThrow('Invalid key properties');
    }
    await expect(
      service.updateDatabase(
        'db-1',
        { keyPropertyIds: [], expectedKeyPropertyIds: ['a'] },
        user,
        'ws-1',
      ),
    ).rejects.toThrow('Record layout has changed');
  });

  it('keeps linked page slug unchanged when renaming database', async () => {
    databaseRepo.findById.mockResolvedValue({
      id: 'db-1',
      name: 'Old database',
      pageId: 'db-root-page',
      workspaceId: 'ws-1',
    });
    databaseRepo.updateDatabase.mockResolvedValue({
      id: 'db-1',
      name: 'Renamed database',
      pageId: 'db-root-page',
    });
    pageRepo.findById.mockResolvedValue({
      id: 'db-root-page',
      slugId: 'stable-db-slug',
      workspaceId: 'ws-1',
    });

    const result = await service.updateDatabase(
      'db-1',
      { name: 'Renamed database' },
      user,
      'ws-1',
    );

    expect(databaseRepo.updateDatabase).toHaveBeenCalledWith('db-1', 'ws-1', {
      name: 'Renamed database',
      descriptionContent: undefined,
      lastUpdatedById: '794c4fdd-593f-5179-9391-85a7e55d9ad2',
    });
    expect(pageRepo.updatePage).toHaveBeenCalledWith(
      {
        title: 'Renamed database',
        lastUpdatedById: '794c4fdd-593f-5179-9391-85a7e55d9ad2',
        workspaceId: 'ws-1',
      },
      'db-root-page',
    );
    expect(result.pageSlugId).toBe('stable-db-slug');
  });

  it('does not update linked page slug field on database rename', async () => {
    databaseRepo.findById.mockResolvedValue({
      id: 'db-1',
      name: 'Old database',
      pageId: 'db-root-page',
      workspaceId: 'ws-1',
    });
    databaseRepo.updateDatabase.mockResolvedValue({
      id: 'db-1',
      name: 'Renamed database',
      pageId: 'db-root-page',
    });
    pageRepo.findById.mockResolvedValue({
      id: 'db-root-page',
      slugId: 'stable-db-slug',
      workspaceId: 'ws-1',
    });

    await service.updateDatabase(
      'db-1',
      { name: 'Renamed database' },
      user,
      'ws-1',
    );

    expect(pageRepo.updatePage).toHaveBeenCalledWith(
      expect.not.objectContaining({ slugId: expect.any(String) }),
      'db-root-page',
    );
  });

  it('throws when row page is not accessible in current space', async () => {
    pageRepo.findById.mockResolvedValue(null);

    await expect(
      service.deleteRow('db-1', 'row-page-1', user, 'ws-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('archives database descendants and removes root page on database delete', async () => {
    pageRepo.getPageAndDescendants.mockResolvedValue([
      { id: 'db-root-page' },
      { id: 'row-page-1' },
      { id: 'regular-page-under-db' },
    ]);

    await service.deleteDatabase('db-1', user, 'ws-1');

    expect(databaseCellRepo.softDeleteByDatabaseId).toHaveBeenCalledWith(
      'db-1',
      'ws-1',
    );
    expect(databaseViewRepo.softDeleteByDatabaseId).toHaveBeenCalledWith(
      'db-1',
      'ws-1',
    );
    expect(databaseRowRepo.archiveByPageIds).toHaveBeenCalledWith(
      'db-1',
      'ws-1',
      ['db-root-page', 'row-page-1', 'regular-page-under-db'],
    );
    expect(pageRepo.removePage).toHaveBeenCalledWith(
      'db-root-page',
      '84423bb3-fd06-5a18-91ce-0badb5da1139',
      'ws-1',
    );
    expect(databaseRepo.softDeleteDatabase).toHaveBeenCalledWith(
      'db-1',
      'ws-1',
    );
  });

  it('converts database to page without deleting row cell values', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'db-root-page',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });

    await service.convertDatabaseToPage('db-1', user, 'ws-1');

    expect(databaseRowRepo.archiveByDatabaseId).toHaveBeenCalledWith(
      'db-1',
      'ws-1',
      trx,
    );
    expect(databaseCellRepo.softDeleteByDatabaseId).not.toHaveBeenCalled();
    expect(databaseViewRepo.softDeleteByDatabaseId).toHaveBeenCalledWith(
      'db-1',
      'ws-1',
      trx,
    );
    expect(databaseRepo.updateDatabase).toHaveBeenCalled();
    expect(pageHistoryRecorder.recordPageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        pageId: 'db-root-page',
        changeType: 'database.converted.to-page',
      }),
    );
  });

  it('converts checkbox values to multiline text when property type changes', async () => {
    databasePropertyRepo.findById.mockResolvedValue({
      id: 'prop-1',
      databaseId: 'db-1',
      type: 'checkbox',
    });
    databasePropertyRepo.updateProperty.mockResolvedValue({
      id: 'prop-1',
      type: 'multiline_text',
    });
    databaseRowRepo.findByDatabaseId.mockResolvedValue([{ pageId: 'page-1' }]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      { id: 'cell-1', propertyId: 'prop-1', value: true },
    ]);

    await service.updateProperty(
      'db-1',
      'prop-1',
      { type: 'multiline_text' },
      user,
      'ws-1',
    );

    expect(databaseCellRepo.updateCell).toHaveBeenCalledWith(
      'cell-1',
      {
        updatedById: user.id,
        value: {
          value: 'Yes',
          rawValueBeforeTypeChange: true,
          rawTypeBeforeTypeChange: 'checkbox',
        },
      },
      trx,
    );
  });

  it('converts user value to member name when changing user -> multiline_text', async () => {
    databasePropertyRepo.findById.mockResolvedValue({
      id: 'prop-1',
      databaseId: 'db-1',
      type: 'user',
    });
    databasePropertyRepo.updateProperty.mockResolvedValue({
      id: 'prop-1',
      type: 'multiline_text',
    });
    databaseRowRepo.findByDatabaseId.mockResolvedValue([{ pageId: 'page-1' }]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      { id: 'cell-1', propertyId: 'prop-1', value: { id: 'user-42' } },
    ]);
    userRepo.findById.mockResolvedValue({
      id: 'user-42',
      name: 'Jane Doe',
      workspaceId: 'ws-1',
    });

    await service.updateProperty(
      'db-1',
      'prop-1',
      { type: 'multiline_text' },
      user,
      'ws-1',
    );

    expect(databaseCellRepo.updateCell).toHaveBeenCalledWith(
      'cell-1',
      {
        updatedById: user.id,
        value: {
          value: 'Jane Doe',
          rawValueBeforeTypeChange: { id: 'user-42' },
          rawTypeBeforeTypeChange: 'user',
        },
      },
      trx,
    );
  });

  it('stores fallback payload for non-convertible transitions', async () => {
    databasePropertyRepo.findById.mockResolvedValue({
      id: 'prop-1',
      databaseId: 'db-1',
      type: 'text',
    });
    databasePropertyRepo.updateProperty.mockResolvedValue({
      id: 'prop-1',
      type: 'select',
    });
    databaseRowRepo.findByDatabaseId.mockResolvedValue([{ pageId: 'page-1' }]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      { id: 'cell-1', propertyId: 'prop-1', value: 'legacy' },
    ]);

    await service.updateProperty(
      'db-1',
      'prop-1',
      { type: 'select' },
      user,
      'ws-1',
    );

    expect(databaseCellRepo.updateCell).toHaveBeenCalledWith(
      'cell-1',
      {
        updatedById: user.id,
        value: {
          value: null,
          rawValueBeforeTypeChange: 'legacy',
          rawTypeBeforeTypeChange: 'multiline_text',
        },
      },
      trx,
    );
  });

  it('rolls back to source type using preserved fallback value', async () => {
    databasePropertyRepo.findById.mockResolvedValue({
      id: 'prop-1',
      databaseId: 'db-1',
      type: 'select',
    });
    databasePropertyRepo.updateProperty.mockResolvedValue({
      id: 'prop-1',
      type: 'multiline_text',
    });
    databaseRowRepo.findByDatabaseId.mockResolvedValue([{ pageId: 'page-1' }]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      {
        id: 'cell-1',
        propertyId: 'prop-1',
        value: {
          value: null,
          rawValueBeforeTypeChange: 'legacy',
        },
      },
    ]);

    await service.updateProperty(
      'db-1',
      'prop-1',
      { type: 'multiline_text' },
      user,
      'ws-1',
    );

    expect(databaseCellRepo.updateCell).toHaveBeenCalledWith(
      'cell-1',
      {
        updatedById: user.id,
        value: 'legacy',
      },
      trx,
    );
  });

  it('restores original values for every A->B->A type pair before manual edits', async () => {
    const propertyTypes = [
      'checkbox',
      'user',
      'multiline_text',
      'code',
      'select',
      'page_reference',
    ] as const;

    const sampleValueByType: Record<(typeof propertyTypes)[number], unknown> = {
      checkbox: true,
      user: { id: 'user-7' },
      multiline_text: 'legacy text',
      code: 'const x = 1;',
      select: 'in_progress',
      page_reference: 'page-77',
    };

    for (const fromType of propertyTypes) {
      for (const toType of propertyTypes) {
        if (fromType === toType) {
          continue;
        }

        databaseCellRepo.updateCell.mockClear();
        databasePropertyRepo.findById.mockReset();
        databasePropertyRepo.updateProperty.mockReset();
        databaseRowRepo.findByDatabaseId.mockReset();
        databaseCellRepo.findByDatabaseAndPage.mockReset();

        const initialValue = sampleValueByType[fromType];

        databasePropertyRepo.findById
          .mockResolvedValueOnce({
            id: 'prop-1',
            databaseId: 'db-1',
            type: fromType,
          })
          .mockResolvedValueOnce({
            id: 'prop-1',
            databaseId: 'db-1',
            type: toType,
          });

        databasePropertyRepo.updateProperty
          .mockResolvedValueOnce({ id: 'prop-1', type: toType })
          .mockResolvedValueOnce({ id: 'prop-1', type: fromType });

        databaseRowRepo.findByDatabaseId.mockResolvedValue([
          { pageId: 'page-1' },
        ]);

        databaseCellRepo.findByDatabaseAndPage.mockResolvedValueOnce([
          { id: 'cell-1', propertyId: 'prop-1', value: initialValue },
        ]);

        await service.updateProperty(
          'db-1',
          'prop-1',
          { type: toType },
          user,
          'ws-1',
        );

        const firstConvertedValue =
          databaseCellRepo.updateCell.mock.calls[0][1].value;
        databaseCellRepo.findByDatabaseAndPage.mockResolvedValueOnce([
          { id: 'cell-1', propertyId: 'prop-1', value: firstConvertedValue },
        ]);

        await service.updateProperty(
          'db-1',
          'prop-1',
          { type: fromType },
          user,
          'ws-1',
        );

        const rollbackValue =
          databaseCellRepo.updateCell.mock.calls[1][1].value;
        expect(rollbackValue).toEqual(initialValue);
      }
    }
  });

  it('clears rollback payload after manual edit in converted type', async () => {
    databasePropertyRepo.findById.mockResolvedValueOnce({
      id: 'prop-1',
      databaseId: 'db-1',
      type: 'multiline_text',
    });
    databasePropertyRepo.updateProperty.mockResolvedValueOnce({
      id: 'prop-1',
      type: 'select',
    });
    databaseRowRepo.findByDatabaseId.mockResolvedValueOnce([
      { pageId: 'row-page-1' },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValueOnce([
      { id: 'cell-1', propertyId: 'prop-1', value: 'legacy' },
    ]);

    await service.updateProperty(
      'db-1',
      'prop-1',
      { type: 'select' },
      user,
      'ws-1',
    );

    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      {
        id: 'prop-1',
        type: 'select',
        settings: { options: [{ value: 'in_progress', label: 'In progress' }] },
      },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      {
        id: 'cell-1',
        propertyId: 'prop-1',
        value: {
          value: null,
          rawValueBeforeTypeChange: 'legacy',
          rawTypeBeforeTypeChange: 'multiline_text',
        },
      },
    ]);
    databaseCellRepo.upsertCell.mockResolvedValue({
      id: 'cell-1',
      propertyId: 'prop-1',
      value: 'in_progress',
    });

    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      { cells: [{ propertyId: 'prop-1', value: 'in_progress' }] },
      user,
      'ws-1',
    );

    databasePropertyRepo.findById.mockResolvedValueOnce({
      id: 'prop-1',
      databaseId: 'db-1',
      type: 'select',
    });
    databasePropertyRepo.updateProperty.mockResolvedValueOnce({
      id: 'prop-1',
      type: 'multiline_text',
    });
    databaseRowRepo.findByDatabaseId.mockResolvedValueOnce([
      { pageId: 'row-page-1' },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValueOnce([
      { id: 'cell-1', propertyId: 'prop-1', value: 'in_progress' },
    ]);

    await service.updateProperty(
      'db-1',
      'prop-1',
      { type: 'multiline_text' },
      user,
      'ws-1',
    );

    expect(databaseCellRepo.updateCell).toHaveBeenLastCalledWith(
      'cell-1',
      {
        updatedById: user.id,
        value: {
          value: 'in_progress',
          rawValueBeforeTypeChange: 'in_progress',
          rawTypeBeforeTypeChange: 'select',
        },
      },
      trx,
    );
  });

  it('sends notification when user cell assignee changes', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-user', type: 'user' },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      {
        id: 'cell-old',
        propertyId: 'prop-user',
        value: { id: 'fba523af-45bf-54c3-95ee-ad9a278583d1' },
      },
    ]);
    databaseCellRepo.upsertCell.mockResolvedValue({
      id: 'cell-new',
      propertyId: 'prop-user',
      value: { id: 'f511a9bd-3d20-53ad-924f-70916223a92b' },
    });

    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      {
        cells: [
          {
            propertyId: 'prop-user',
            value: { id: 'f511a9bd-3d20-53ad-924f-70916223a92b' },
          },
        ],
      },
      user,
      'ws-1',
    );

    expect(notificationOutbox.enqueueNotificationDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        jobName: 'page-recipient-notification',
        jobData: expect.objectContaining({
          reason: 'database-user-assigned',
          candidateUserIds: ['f511a9bd-3d20-53ad-924f-70916223a92b'],
        }),
      }),
      trx,
    );
    expect(
      isValidUuid(
        notificationOutbox.enqueueNotificationDispatch.mock.calls[0][0].jobData
          .eventId,
      ),
    ).toBe(true);
  });

  it('rejects a new user cell assignment after space membership ends', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-user', type: 'user' },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      { id: 'cell-old', propertyId: 'prop-user', value: null },
    ]);
    pageAccessService.getAssignableSpaceUserIds.mockResolvedValueOnce(
      new Set(),
    );

    await expect(
      service.batchUpdateRowCells(
        'db-1',
        'row-page-1',
        {
          cells: [
            {
              propertyId: 'prop-user',
              value: { id: '9c7101da-738b-4321-9123-70c9d680fc2f' },
            },
          ],
        },
        user,
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(pageAccessService.getAssignableSpaceUserIds).toHaveBeenCalledWith(
      ['9c7101da-738b-4321-9123-70c9d680fc2f'],
      'space-1',
      'ws-1',
    );
    expect(databaseCellRepo.upsertCell).not.toHaveBeenCalled();
  });

  it('does not send duplicate notification when user value remains the same', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-user', type: 'user' },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      {
        id: 'cell-old',
        propertyId: 'prop-user',
        value: { id: 'fba523af-45bf-54c3-95ee-ad9a278583d1' },
      },
    ]);
    databaseCellRepo.upsertCell.mockResolvedValue({
      id: 'cell-new',
      propertyId: 'prop-user',
      value: { id: 'fba523af-45bf-54c3-95ee-ad9a278583d1' },
    });

    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      {
        cells: [
          {
            propertyId: 'prop-user',
            value: { id: 'fba523af-45bf-54c3-95ee-ad9a278583d1' },
          },
        ],
      },
      user,
      'ws-1',
    );

    expect(
      notificationOutbox.enqueueNotificationDispatch,
    ).not.toHaveBeenCalled();
  });

  it('updates checkbox, text, and canonical user cells through the batch endpoint', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-checkbox', type: 'checkbox', name: 'Checkbox' },
      { id: 'prop-text', type: 'multiline_text', name: 'Text' },
      { id: 'prop-object', type: 'user', name: 'User' },
    ]);

    databaseCellRepo.upsertCell
      .mockResolvedValueOnce({
        id: 'cell-bool-true',
        propertyId: 'prop-checkbox',
        value: true,
      })
      .mockResolvedValueOnce({
        id: 'cell-bool-false',
        propertyId: 'prop-checkbox',
        value: false,
      })
      .mockResolvedValueOnce({
        id: 'cell-text',
        propertyId: 'prop-text',
        value: 'plain text value',
      })
      .mockResolvedValueOnce({
        id: 'cell-object',
        propertyId: 'prop-object',
        value: { id: 'd62a47ee-ddba-509e-8d73-e02168c7a35e' },
      });

    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      {
        cells: [
          { propertyId: 'prop-checkbox', value: true },
          { propertyId: 'prop-checkbox', value: false },
          { propertyId: 'prop-text', value: 'plain text value' },
          {
            propertyId: 'prop-object',
            value: { id: 'd62a47ee-ddba-509e-8d73-e02168c7a35e' },
          },
        ],
      },
      user,
      'ws-1',
    );

    expect(databaseCellRepo.upsertCell).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        propertyId: 'prop-checkbox',
        value: true,
      }),
      trx,
    );
    expect(databaseCellRepo.upsertCell).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        propertyId: 'prop-checkbox',
        value: false,
      }),
      trx,
    );
    expect(databaseCellRepo.upsertCell).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        propertyId: 'prop-text',
        value: 'plain text value',
      }),
      trx,
    );
    expect(databaseCellRepo.upsertCell).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        propertyId: 'prop-object',
        value: { id: 'd62a47ee-ddba-509e-8d73-e02168c7a35e' },
      }),
      trx,
    );
  });

  it('soft-deletes cell with null value when operation=delete', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-delete', type: 'multiline_text', name: 'Delete me' },
    ]);
    databaseCellRepo.upsertCell.mockResolvedValue({
      id: 'cell-delete',
      propertyId: 'prop-delete',
      value: null,
    });
    databaseCellRepo.updateCell.mockResolvedValue({
      id: 'cell-delete',
      propertyId: 'prop-delete',
      value: null,
      deletedAt: new Date(),
    });

    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      {
        cells: [{ propertyId: 'prop-delete', operation: 'delete' }],
      },
      user,
      'ws-1',
    );

    expect(databaseCellRepo.upsertCell).toHaveBeenCalledWith(
      expect.objectContaining({
        propertyId: 'prop-delete',
        value: null,
        attachmentId: null,
      }),
      trx,
    );
    expect(databaseCellRepo.updateCell).toHaveBeenCalledWith(
      'cell-delete',
      expect.objectContaining({
        value: null,
        attachmentId: null,
        updatedById: '794c4fdd-593f-5179-9391-85a7e55d9ad2',
      }),
      trx,
    );
  });

  it('records multi-select labels while keeping canonical cell identifiers', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      {
        id: 'prop-tags',
        type: 'multi_select',
        name: 'Tags',
        settings: {
          options: [
            { value: 'a', label: 'Alpha' },
            { value: 'b', label: 'Beta' },
          ],
        },
      },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      { id: 'cell-tags', propertyId: 'prop-tags', value: ['a'] },
    ]);
    databaseCellRepo.upsertCell.mockResolvedValue({
      id: 'cell-tags',
      propertyId: 'prop-tags',
      value: ['b'],
    });
    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      { cells: [{ propertyId: 'prop-tags', value: ['b'] }] },
      user,
      'ws-1',
    );
    expect(databaseCellRepo.upsertCell).toHaveBeenCalledWith(
      expect.objectContaining({ value: ['b'] }),
      trx,
    );
    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        changeData: expect.objectContaining({
          changes: [
            expect.objectContaining({
              oldValue: [{ value: 'a', label: 'Alpha' }],
              newValue: [{ value: 'b', label: 'Beta' }],
            }),
          ],
        }),
      }),
    );
  });

  it('records history for property creation in database and row timelines', async () => {
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([]);
    databasePropertyRepo.insertProperty.mockResolvedValue({
      id: 'prop-1',
      name: 'Status',
      type: 'select',
    });

    await service.createProperty(
      'db-1',
      { name: 'Status', type: 'select' } as any,
      user,
      'ws-1',
    );

    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        changeType: 'database.property.created',
      }),
    );
  });

  it('records history for batch row cell changes', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-text', type: 'multiline_text', name: 'Notes' },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      { id: 'cell-1', propertyId: 'prop-text', value: 'old value' },
    ]);
    databaseCellRepo.upsertCell.mockResolvedValue({
      id: 'cell-1',
      propertyId: 'prop-text',
      value: 'new value',
    });
    databaseRowRepo.findByDatabaseId.mockResolvedValue(
      Array.from({ length: 1_000 }, (_, index) => ({
        pageId: `unrelated-row-page-${index}`,
      })),
    );

    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      { cells: [{ propertyId: 'prop-text', value: 'new value' }] },
      user,
      'ws-1',
    );

    expect(databaseRowRepo.findByDatabaseId).not.toHaveBeenCalled();
    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        pageIds: ['row-page-1'],
        changeType: 'database.row.cells.updated',
        changeData: expect.objectContaining({
          changes: expect.any(Array),
        }),
      }),
    );
    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        pageIds: ['db-root-page'],
        changeType: 'database.row.cells.updated',
        changeData: {
          databaseId: 'db-1',
          rowContext: { rowPageId: 'row-page-1' },
        },
      }),
    );
  });

  it('rejects a cell property from another database before writing anything', async () => {
    pageRepo.findById.mockResolvedValue({
      id: 'row-page-1',
      workspaceId: 'ws-1',
      spaceId: 'space-1',
      deletedAt: null,
    });
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-local', type: 'multiline_text', name: 'Notes' },
    ]);

    await expect(
      service.batchUpdateRowCells(
        'db-1',
        'row-page-1',
        { cells: [{ propertyId: 'prop-foreign', value: 'canary' }] },
        user,
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(databaseCellRepo.upsertCell).not.toHaveBeenCalled();
    expect(databaseCellRepo.updateCell).not.toHaveBeenCalled();
    expect(pageHistoryRecorder.enqueuePageEvents).not.toHaveBeenCalled();
  });

  it('retains cleared file references in transactional row history and queues only a private root summary', async () => {
    const attachmentId = '11111111-1111-4111-8111-111111111111';
    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });
    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      { id: 'prop-file', type: 'file', name: 'Files' },
    ]);
    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      { id: 'cell-file', propertyId: 'prop-file', value: [{ attachmentId }] },
    ]);
    databaseCellRepo.upsertCell.mockResolvedValue({
      id: 'cell-file',
      propertyId: 'prop-file',
      value: [],
    });
    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      {
        contractVersion: 4,
        cells: [{ propertyId: 'prop-file', value: [] }],
      },
      user,
      'ws-1',
    );
    expect(pageHistoryRecorder.recordPageEvents).toHaveBeenCalledWith({
      pageIds: ['row-page-1'],
      actorId: user.id,
      changeType: 'database.row.cells.updated',
      changeData: {
        databaseId: 'db-1',
        changes: [
          expect.objectContaining({
            propertyId: 'prop-file',
            oldValue: [{ attachmentId }],
            newValue: [],
          }),
        ],
      },
      trx,
    });
    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenCalledTimes(1);
    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenCalledWith({
      pageIds: ['db-root-page'],
      actorId: user.id,
      changeType: 'database.row.cells.updated',
      changeData: {
        databaseId: 'db-1',
        rowContext: { rowPageId: 'row-page-1' },
      },
    });
  });

  it('stores readable history payload for select, user, and page reference cells', async () => {
    pageRepo.findById.mockImplementation(async (pageId: string) => {
      const pages: Record<string, any> = {
        'db-root-page': {
          id: 'db-root-page',
          workspaceId: 'ws-1',
          spaceId: 'space-1',
          deletedAt: null,
        },
        'row-page-1': {
          id: 'row-page-1',
          workspaceId: 'ws-1',
          spaceId: 'space-1',
          deletedAt: null,
        },
        '3640ce9f-1277-5710-8198-b173642887bb': {
          id: '3640ce9f-1277-5710-8198-b173642887bb',
          workspaceId: 'ws-1',
          spaceId: 'space-1',
          deletedAt: null,
          title: 'Reference page one',
          slugId: 'ref-page-one',
        },
        '1f7fb9bb-55e6-53e6-ae77-c7db783a756f': {
          id: '1f7fb9bb-55e6-53e6-ae77-c7db783a756f',
          workspaceId: 'ws-1',
          spaceId: 'space-1',
          deletedAt: null,
          title: 'Reference page two',
          slugId: 'ref-page-two',
        },
      };

      return pages[pageId] ?? null;
    });

    databaseRowRepo.findByDatabaseAndPage.mockResolvedValue({
      id: 'row-1',
      databaseId: 'db-1',
      pageId: 'row-page-1',
      archivedAt: null,
    });

    databasePropertyRepo.findByDatabaseId.mockResolvedValue([
      {
        id: 'prop-select',
        type: 'select',
        name: 'Select field',
        settings: {
          options: [
            { value: 'metka-2-r311', label: 'Label 2' },
            { value: 'metka-4-2ejm', label: 'Label 4' },
          ],
        },
      },
      { id: 'prop-user', type: 'user', name: 'User field', settings: {} },
      {
        id: 'prop-page',
        type: 'page_reference',
        name: 'Page field',
        settings: {},
      },
    ]);

    databaseCellRepo.findByDatabaseAndPage.mockResolvedValue([
      { id: 'cell-select', propertyId: 'prop-select', value: 'metka-2-r311' },
      { id: 'cell-user', propertyId: 'prop-user', value: null },
      {
        id: 'cell-page',
        propertyId: 'prop-page',
        value: '3640ce9f-1277-5710-8198-b173642887bb',
      },
    ]);

    databaseCellRepo.upsertCell.mockImplementation(
      async (payload: { propertyId: string }) => {
        const valueByPropertyId: Record<string, unknown> = {
          'prop-select': 'metka-4-2ejm',
          'prop-user': { id: 'f511a9bd-3d20-53ad-924f-70916223a92b' },
          'prop-page': '1f7fb9bb-55e6-53e6-ae77-c7db783a756f',
        };

        return {
          id: `cell-${payload.propertyId}`,
          propertyId: payload.propertyId,
          value: valueByPropertyId[payload.propertyId],
        };
      },
    );

    userRepo.findById.mockImplementation(async (userId: string) => {
      if (userId !== 'f511a9bd-3d20-53ad-924f-70916223a92b') {
        return null;
      }

      return {
        id: 'f511a9bd-3d20-53ad-924f-70916223a92b',
        name: 'Pavel',
        workspaceId: 'ws-1',
      };
    });

    await service.batchUpdateRowCells(
      'db-1',
      'row-page-1',
      {
        cells: [
          { propertyId: 'prop-select', value: 'metka-4-2ejm' },
          {
            propertyId: 'prop-user',
            value: { id: 'f511a9bd-3d20-53ad-924f-70916223a92b' },
          },
          {
            propertyId: 'prop-page',
            value: '1f7fb9bb-55e6-53e6-ae77-c7db783a756f',
          },
        ],
      },
      user,
      'ws-1',
    );

    expect(pageHistoryRecorder.enqueuePageEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        changeType: 'database.row.cells.updated',
        changeData: expect.objectContaining({
          changes: expect.arrayContaining([
            expect.objectContaining({
              propertyId: 'prop-select',
              oldValue: { value: 'metka-2-r311', label: 'Label 2' },
              newValue: { value: 'metka-4-2ejm', label: 'Label 4' },
            }),
            expect.objectContaining({
              propertyId: 'prop-user',
              oldValue: null,
              newValue: {
                id: 'f511a9bd-3d20-53ad-924f-70916223a92b',
                name: 'Pavel',
              },
            }),
            expect.objectContaining({
              propertyId: 'prop-page',
              oldValue: { id: '3640ce9f-1277-5710-8198-b173642887bb' },
              newValue: { id: '1f7fb9bb-55e6-53e6-ae77-c7db783a756f' },
            }),
          ]),
        }),
      }),
    );
  });
});
import { validate as isValidUuid } from 'uuid';
