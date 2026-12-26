jest.mock('lib0/decoding.js', () => ({ readVarString: jest.fn() }));

import { DocmostArchiveImportService } from './docmost-archive-import.service';
import {
  remapDatabasePageReference,
  remapDatabaseViewConfig,
} from '../../../core/database/utils/database-copy.utils';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DOCMOST_ARCHIVE_SCHEMA_VERSION } from '@docmost/api-contract';

describe('DocmostArchiveImportService V5 admission', () => {
  const service = new DocmostArchiveImportService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { assertTask: jest.fn() } as any,
  );

  it('maps V5 record layouts to imported property IDs and rejects cross-database keys', async () => {
    const values = jest
      .fn()
      .mockReturnValue({ execute: async () => undefined });
    const params = {
      data: {
        databases: [
          { id: 'd', keyPropertyIds: ['b', 'a'], descriptionContent: null },
          { id: 'legacy' },
        ],
        databaseProperties: ['a', 'b'].map((id) => ({
          id,
          databaseId: 'd',
          type: 'number',
        })),
        databaseRows: [],
        databaseCells: [],
        databaseViews: [],
      },
      databaseIdMap: new Map([
        ['d', 'new'],
        ['legacy', 'old'],
      ]),
      propertyIdMap: new Map([
        ['a', 'one'],
        ['b', 'two'],
      ]),
      fileTask: {},
      trx: { insertInto: () => ({ values }) },
    };
    await (service as any).insertDatabases(params);
    expect(values.mock.calls[0][0].map((db) => db.keyPropertyIds)).toEqual([
      ['two', 'one'],
      null,
    ]);
    params.data.databases[1].keyPropertyIds = ['a'];
    await expect((service as any).insertDatabases(params)).rejects.toThrow(
      'Invalid archive key properties',
    );
  });

  it.each([2, 3, 4, 6])(
    'rejects schema %s again in the worker',
    async (schemaVersion) => {
      const extractDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'docmost-v5-worker-'),
      );
      await fs.writeFile(
        path.join(extractDir, 'docmost-metadata.json'),
        JSON.stringify({
          source: 'docmost',
          schemaVersion,
          scope: 'page',
          dataFile: 'docmost-data.json',
        }),
      );

      try {
        await expect(
          service.process({
            extractDir,
            leaseToken: 'lease-1',
            fileTask: {
              spaceId: 'space-1',
              workspaceId: 'workspace-1',
              creatorId: 'user-1',
            } as any,
          }),
        ).rejects.toThrow(
          schemaVersion > DOCMOST_ARCHIVE_SCHEMA_VERSION
            ? 'newer than supported'
            : `schema ${schemaVersion} is not supported`,
        );
      } finally {
        await fs.rm(extractDir, { recursive: true, force: true });
      }
    },
  );

  it('rejects nested pageEmbed payloads before materialization', async () => {
    const extractDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'docmost-v5-page-embed-'),
    );
    await fs.writeFile(
      path.join(extractDir, 'docmost-metadata.json'),
      JSON.stringify({
        source: 'docmost',
        schemaVersion: DOCMOST_ARCHIVE_SCHEMA_VERSION,
        scope: 'page',
        dataFile: 'docmost-data.json',
      }),
    );
    await fs.writeFile(
      path.join(extractDir, 'docmost-data.json'),
      JSON.stringify({
        schemaVersion: DOCMOST_ARCHIVE_SCHEMA_VERSION,
        scope: 'page',
        malicious: { nested: [{ type: 'pageEmbed' }] },
      }),
    );

    try {
      await expect(
        service.process({
          extractDir,
          leaseToken: 'lease-1',
          fileTask: {
            spaceId: 'space-1',
            workspaceId: 'workspace-1',
            creatorId: 'user-1',
          } as any,
        }),
      ).rejects.toThrow('schema 5 cannot contain pageEmbed nodes');
    } finally {
      await fs.rm(extractDir, { recursive: true, force: true });
    }
  });
});

describe('DocmostArchiveImportService reference rewriting', () => {
  const service = new DocmostArchiveImportService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { assertTask: jest.fn() } as any,
  );

  const report = () => ({
    created: {
      pages: 0,
      databases: 0,
      rows: 0,
      attachments: 0,
      labels: 0,
      dictionaryTerms: 0,
    },
    updated: { dictionaryTerms: 0 },
    skipped: {
      dictionaryTerms: 0,
      userReferences: 0,
      pageReferences: 0,
    },
    warnings: [],
  });

  it('preserves editable diagram nodes while remapping their attachments', () => {
    const oldAttachmentId = '019ed000-0000-7000-8000-000000000001';
    const newAttachmentId = '019ed000-0000-7000-8000-000000000002';
    const content = {
      type: 'doc',
      content: [
        {
          type: 'drawio',
          attrs: {
            attachmentId: oldAttachmentId,
            src: `/api/files/${oldAttachmentId}/diagram.svg`,
          },
        },
        {
          type: 'excalidraw',
          attrs: {
            attachmentId: oldAttachmentId,
            src: `/api/files/${oldAttachmentId}/drawing.svg`,
          },
        },
        {
          type: 'codeBlock',
          attrs: { language: 'mermaid' },
          content: [{ type: 'text', text: 'graph TD; A-->B' }],
        },
      ],
    };

    const rewritten = (service as any).rewritePmNode(content, {
      pageIdMap: new Map(),
      slugIdMap: new Map(),
      databaseIdMap: new Map(),
      attachmentIdMap: new Map([[oldAttachmentId, newAttachmentId]]),
      userIdMap: new Map(),
      transclusionSnapshots: new Map(),
      fallbackUserId: 'user-target',
      report: report(),
    });

    expect(rewritten.content.map((node: any) => node.type)).toEqual([
      'drawio',
      'excalidraw',
      'codeBlock',
    ]);
    expect(rewritten.content[0].attrs).toEqual(
      expect.objectContaining({
        attachmentId: newAttachmentId,
        src: `/api/files/${newAttachmentId}/diagram.svg`,
      }),
    );
    expect(rewritten.content[2].content[0].text).toBe('graph TD; A-->B');
  });

  it('remaps page, user and synced-block references', () => {
    const state = report();
    const rewritten = (service as any).rewritePmNode(
      {
        type: 'doc',
        content: [
          {
            type: 'mention',
            attrs: {
              id: 'mention-old',
              entityType: 'page',
              entityId: 'page-old',
              slugId: 'slug-old',
              creatorId: 'user-old',
              label: 'Page',
            },
          },
          {
            type: 'mention',
            attrs: {
              id: 'mention-user-old',
              entityType: 'user',
              entityId: 'user-old',
              creatorId: 'user-old',
              label: 'User',
            },
          },
          {
            type: 'transclusionReference',
            attrs: {
              sourcePageId: 'page-old',
              transclusionId: 'block-1',
            },
          },
        ],
      },
      {
        pageIdMap: new Map([['page-old', 'page-new']]),
        slugIdMap: new Map([['slug-old', 'slug-new']]),
        databaseIdMap: new Map(),
        attachmentIdMap: new Map(),
        userIdMap: new Map([['user-old', 'user-new']]),
        transclusionSnapshots: new Map(),
        fallbackUserId: 'importer',
        report: state,
      },
    );

    expect(rewritten.content[0].attrs.entityId).toBe('page-new');
    expect(rewritten.content[0].attrs.slugId).toBe('slug-new');
    expect(rewritten.content[0].attrs.creatorId).toBe('user-new');
    expect(rewritten.content[1].attrs.entityId).toBe('user-new');
    expect(rewritten.content[2].attrs.sourcePageId).toBe('page-new');
    expect(state.skipped).toEqual(
      expect.objectContaining({ pageReferences: 0, userReferences: 0 }),
    );
  });

  it('restores external synced blocks as editable unsynced content', () => {
    const rewritten = (service as any).rewritePmNode(
      {
        type: 'doc',
        content: [
          {
            type: 'transclusionReference',
            attrs: {
              sourcePageId: 'external-page',
              transclusionId: 'block-1',
            },
          },
        ],
      },
      {
        pageIdMap: new Map(),
        slugIdMap: new Map(),
        databaseIdMap: new Map(),
        attachmentIdMap: new Map(),
        userIdMap: new Map(),
        transclusionSnapshots: new Map([
          [
            '*::external-page::block-1',
            {
              content: {
                type: 'doc',
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'Snapshot content' }],
                  },
                ],
              },
              attachmentIdMap: new Map(),
            },
          ],
        ]),
        fallbackUserId: 'importer',
        report: report(),
      },
    );

    expect(rewritten.content).toEqual([
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Snapshot content' }],
      },
    ]);
  });

  it('fails closed when rewrite receives a pageEmbed node', () => {
    expect(() =>
      (service as any).rewritePmNode(
        {
          type: 'pageEmbed',
          attrs: { id: 'occurrence', sourcePageId: 'source-page' },
        },
        {
          pageIdMap: new Map(),
          slugIdMap: new Map(),
          databaseIdMap: new Map(),
          attachmentIdMap: new Map(),
          userIdMap: new Map(),
          transclusionSnapshots: new Map(),
          fallbackUserId: 'importer',
          report: report(),
        },
      ),
    ).toThrow('schema 5 cannot contain pageEmbed nodes');
  });

  it('restores external references without snapshots as placeholders', () => {
    const rewritten = (service as any).rewritePmNode(
      {
        type: 'doc',
        content: [
          {
            type: 'transclusionReference',
            attrs: {
              sourcePageId: 'external-page',
              transclusionId: 'block-1',
            },
          },
        ],
      },
      {
        pageIdMap: new Map(),
        slugIdMap: new Map(),
        databaseIdMap: new Map(),
        attachmentIdMap: new Map(),
        userIdMap: new Map(),
        transclusionSnapshots: new Map(),
        fallbackUserId: 'importer',
        report: report(),
      },
    );

    expect(rewritten.content).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '[Synced block unavailable after import]' },
        ],
      },
    ]);
  });

  it('remaps database identifiers embedded in editor JSON', () => {
    const rewritten = (service as any).rewritePmNode(
      {
        type: 'doc',
        content: [
          {
            type: 'database',
            attrs: { databaseId: 'database-old' },
          },
        ],
      },
      {
        pageIdMap: new Map(),
        slugIdMap: new Map(),
        databaseIdMap: new Map([['database-old', 'database-new']]),
        attachmentIdMap: new Map(),
        userIdMap: new Map(),
        transclusionSnapshots: new Map(),
        fallbackUserId: 'importer',
        report: report(),
      },
    );

    expect(rewritten.content[0].attrs.databaseId).toBe('database-new');
  });

  it('remaps property identifiers in database view keys and values', () => {
    const rewritten = remapDatabaseViewConfig(
      {
        'property-old': { propertyId: 'property-old' },
        sortPropertyId: 'property-old',
      },
      new Map([['property-old', 'property-new']]),
    );

    expect(rewritten).toEqual({
      'property-new': { propertyId: 'property-new' },
      sortPropertyId: 'property-new',
    });
  });

  it('remaps object page references and clears unresolved references', () => {
    const pageIdMap = new Map([['page-old', 'page-new']]);

    expect(
      remapDatabasePageReference(
        { id: 'page-old', title: 'Page' },
        'page_reference',
        pageIdMap,
        null,
      ),
    ).toEqual({ id: 'page-new', title: 'Page' });
    expect(
      remapDatabasePageReference(
        { pageId: 'missing-page' },
        'page_reference',
        pageIdMap,
        null,
      ),
    ).toBeNull();
  });

  it('clears a missing user cell instead of preserving a partial object', () => {
    const state = report();
    const value = (service as any).remapDatabaseUserReference(
      { id: 'user-missing', name: 'Former user' },
      new Map(),
      state,
    );

    expect(value).toBeNull();
    expect(state.skipped.userReferences).toBe(1);
  });
});

describe('DocmostArchiveImportService label import', () => {
  it('uses the same canonical label name as the page label API', async () => {
    const insertedLabels: Array<Record<string, unknown>> = [];
    const selectQuery = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue([]),
    };
    const trx = {
      selectFrom: jest.fn().mockReturnValue(selectQuery),
      insertInto: jest.fn((table: string) => {
        const query = {
          values: jest.fn((values: Record<string, unknown>) => {
            if (table === 'labels') insertedLabels.push(values);
            return query;
          }),
          onConflict: jest.fn().mockReturnThis(),
          execute: jest.fn().mockResolvedValue(undefined),
        };
        return query;
      }),
    };
    const service = new DocmostArchiveImportService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertTask: jest.fn() } as any,
    );

    await (service as any).insertLabels({
      data: {
        labels: [
          {
            id: 'source-label',
            name: '  Mixed Case Label  ',
            pageIds: [],
          },
        ],
      },
      fileTask: {
        spaceId: 'space-1',
        workspaceId: 'workspace-1',
      },
      pageIdMap: new Map(),
      report: {
        created: { labels: 0 },
      },
      trx,
    });

    expect(insertedLabels).toHaveLength(1);
    expect(insertedLabels[0]).toEqual(
      expect.objectContaining({ name: 'mixed-case-label' }),
    );
  });
});

describe('DocmostArchiveImportService dictionary import', () => {
  it('applies normalized tag settings without dropping neighboring settings', async () => {
    let updatedSettings: Record<string, unknown> | undefined;
    const spacesQuery = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      executeTakeFirstOrThrow: jest.fn().mockResolvedValue({
        settings: {
          dictionary: { enabled: true },
          customLinks: { links: [{ id: 'link-1' }] },
        },
      }),
    };
    const updateQuery = {
      set: jest.fn((value: { settings: Record<string, unknown> }) => {
        updatedSettings = value.settings;
        return updateQuery;
      }),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    const trx = {
      selectFrom: jest.fn(() => spacesQuery),
      updateTable: jest.fn(() => updateQuery),
    };
    const service = new DocmostArchiveImportService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertTask: jest.fn() } as any,
    );

    await (service as any).applySettingsAndDictionary({
      data: {
        sourceSpace: {
          settings: {
            tags: { disabled: [' Future ', 'pilot', 'future', 'missing'] },
          },
        },
        dictionary: [],
      },
      fileTask: { spaceId: 'space-1' },
      options: {
        applyDictionary: false,
        applyDocumentFields: false,
        applyHeadingNumbering: false,
        applyTags: true,
        cleanupLegacyHeadingNumbers: true,
      },
      report: {},
      trx,
    });

    expect(updatedSettings).toEqual({
      dictionary: { enabled: true },
      customLinks: { links: [{ id: 'link-1' }] },
      tags: { disabled: ['future', 'pilot'] },
    });
  });

  it('deduplicates aliases after Unicode and case normalization', async () => {
    let insertedAliases: Array<Record<string, unknown>> = [];
    const spacesQuery = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      executeTakeFirstOrThrow: jest.fn().mockResolvedValue({ settings: {} }),
    };
    const aliasesQuery = {
      innerJoin: jest.fn().mockReturnThis(),
      selectAll: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue([]),
    };
    const trx = {
      selectFrom: jest.fn((table: string) =>
        table === 'spaces' ? spacesQuery : aliasesQuery,
      ),
      updateTable: jest.fn(() => ({
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue(undefined),
      })),
      insertInto: jest.fn((table: string) => {
        const query = {
          values: jest.fn((values: Array<Record<string, unknown>>) => {
            if (table === 'dictionaryTermAliases') insertedAliases = values;
            return query;
          }),
          execute: jest.fn().mockResolvedValue(undefined),
        };
        return query;
      }),
    };
    const service = new DocmostArchiveImportService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertTask: jest.fn() } as any,
    );

    await (service as any).applySettingsAndDictionary({
      data: {
        sourceSpace: { settings: {} },
        dictionary: [
          {
            term: 'Foo',
            forms: [' foo ', '\uff26\uff4f\uff4f'],
            definitionMarkdown: 'definition',
          },
        ],
      },
      fileTask: {
        spaceId: 'space-1',
        workspaceId: 'workspace-1',
        creatorId: 'user-1',
      },
      options: {
        applyDictionary: true,
        applyDocumentFields: false,
        applyHeadingNumbering: false,
        applyTags: false,
        cleanupLegacyHeadingNumbers: true,
      },
      report: {
        created: { dictionaryTerms: 0 },
        updated: { dictionaryTerms: 0 },
        skipped: { dictionaryTerms: 0 },
        warnings: [],
      },
      trx,
    });

    expect(insertedAliases).toHaveLength(1);
    expect(insertedAliases[0]).toEqual(
      expect.objectContaining({ alias: 'Foo', normalizedAlias: 'foo' }),
    );
  });
});

describe('DocmostArchiveImportService import durability', () => {
  const createArtifactDb = () => {
    const insert: any = {};
    insert.values = jest.fn(() => insert);
    insert.onConflict = jest.fn(() => insert);
    insert.execute = jest.fn(async () => undefined);
    const update: any = {};
    update.set = jest.fn(() => update);
    update.where = jest.fn(() => update);
    update.execute = jest.fn(async () => undefined);
    return {
      insertInto: jest.fn(() => insert),
      updateTable: jest.fn(() => update),
      insert,
      update,
    };
  };

  const createService = (db: any, storageService: any) =>
    new DocmostArchiveImportService(
      db,
      {} as any,
      {} as any,
      storageService,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertTask: jest.fn() } as any,
    );

  const report = {
    created: {
      pages: 1,
      databases: 0,
      rows: 0,
      attachments: 1,
      labels: 0,
      dictionaryTerms: 0,
    },
    updated: { dictionaryTerms: 0 },
    skipped: {
      dictionaryTerms: 0,
      userReferences: 0,
      pageReferences: 0,
    },
    warnings: [],
  };

  it('retries attachment uploads with a fresh stream and succeeds', async () => {
    const extractDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'docmost-attachment-retry-'),
    );
    await fs.mkdir(path.join(extractDir, 'attachments'), { recursive: true });
    await fs.writeFile(
      path.join(extractDir, 'attachments', 'source.bin'),
      'portable attachment',
    );
    let attempts = 0;
    const streams = new Set<unknown>();
    const storageService = {
      uploadStream: jest.fn(async (_filePath: string, stream: any) => {
        streams.add(stream);
        stream.destroy();
        attempts += 1;
        if (attempts < 3) throw new Error('synthetic storage failure');
      }),
      delete: jest.fn(async () => undefined),
    };
    const artifactDb = createArtifactDb();
    const service = createService(artifactDb, storageService);
    jest
      .spyOn(service as any, 'waitForAttachmentRetry')
      .mockResolvedValue(undefined);

    try {
      const staged = await (service as any).stageAttachments({
        extractDir,
        fileTask: {
          id: '10000000-0000-4000-8000-000000000001',
          workspaceId: 'workspace-1',
          spaceId: 'space-1',
          creatorId: 'user-1',
        },
        data: {
          attachments: [
            {
              id: 'attachment-source',
              pageId: 'page-source',
              archivePath: 'attachments/source.bin',
              fileName: 'source.bin',
              fileSize: 19,
              fileExt: 'bin',
              mimeType: 'application/octet-stream',
              type: 'file',
            },
          ],
        },
        pageIdMap: new Map([['page-source', 'page-target']]),
        attachmentIdMap: new Map([['attachment-source', 'attachment-target']]),
        snapshotAttachmentMapsByConsumer: new Map(),
      });

      expect(storageService.uploadStream).toHaveBeenCalledTimes(3);
      expect(streams.size).toBe(3);
      expect(staged).toHaveLength(1);
      expect(storageService.delete).not.toHaveBeenCalled();
      expect(artifactDb.insert.values).toHaveBeenCalledWith(
        expect.objectContaining({
          artifactType: 'attachment',
          attachmentId: 'attachment-target',
          status: 'pending',
        }),
      );
      expect(artifactDb.update.set).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'uploaded' }),
      );
    } finally {
      await fs.rm(extractDir, { recursive: true, force: true });
    }
  });

  it('retains a durable locator after attachment retries are exhausted', async () => {
    const extractDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'docmost-attachment-failure-'),
    );
    await fs.mkdir(path.join(extractDir, 'attachments'), { recursive: true });
    await fs.writeFile(
      path.join(extractDir, 'attachments', 'source.bin'),
      'portable attachment',
    );
    const storageService = {
      uploadStream: jest.fn(async (_filePath: string, stream: any) => {
        stream.destroy();
        throw new Error('synthetic storage failure');
      }),
      delete: jest.fn(async () => undefined),
    };
    const artifactDb = createArtifactDb();
    const service = createService(artifactDb, storageService);
    jest
      .spyOn(service as any, 'waitForAttachmentRetry')
      .mockResolvedValue(undefined);

    try {
      await expect(
        (service as any).stageAttachments({
          extractDir,
          fileTask: {
            id: '10000000-0000-4000-8000-000000000001',
            workspaceId: 'workspace-1',
            spaceId: 'space-1',
            creatorId: 'user-1',
          },
          data: {
            attachments: [
              {
                id: 'attachment-source',
                pageId: 'page-source',
                archivePath: 'attachments/source.bin',
                fileName: 'source.bin',
                fileSize: 19,
                fileExt: 'bin',
                mimeType: 'application/octet-stream',
                type: 'file',
              },
            ],
          },
          pageIdMap: new Map([['page-source', 'page-target']]),
          attachmentIdMap: new Map([
            ['attachment-source', 'attachment-target'],
          ]),
          snapshotAttachmentMapsByConsumer: new Map(),
        }),
      ).rejects.toThrow('synthetic storage failure');
      expect(storageService.uploadStream).toHaveBeenCalledTimes(3);
      expect(storageService.delete).not.toHaveBeenCalled();
      expect(artifactDb.insert.values).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'pending' }),
      );
    } finally {
      await fs.rm(extractDir, { recursive: true, force: true });
    }
  });

  it('marks task success inside the materialization transaction', async () => {
    const executeTakeFirst = jest.fn(async () => ({ numUpdatedRows: 1n }));
    const query: any = { executeTakeFirst };
    query.where = jest.fn(() => query);
    const set = jest.fn(() => query);
    const trx = { updateTable: jest.fn(() => ({ set })) };
    const service = createService({}, {});

    await (service as any).markImportCommitted(
      trx,
      {
        id: 'task-1',
        result: { preview: { displayName: 'Archive' } },
      },
      'lease-1',
      report,
    );

    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'success',
        errorMessage: null,
        result: {
          preview: { displayName: 'Archive' },
          report,
        },
      }),
    );
    expect(query.where).toHaveBeenCalledWith('status', '=', 'processing');
    expect(query.where).toHaveBeenCalledWith('leaseToken', '=', 'lease-1');
  });

  it('aborts materialization when the task state fence is lost', async () => {
    const executeTakeFirst = jest.fn(async () => ({ numUpdatedRows: 0n }));
    const query: any = { executeTakeFirst };
    query.where = jest.fn(() => query);
    const trx = {
      updateTable: jest.fn(() => ({ set: () => query })),
    };
    const service = createService({}, {});

    await expect(
      (service as any).markImportCommitted(
        trx,
        { id: 'task-1', result: null },
        'stale-lease',
        report,
      ),
    ).rejects.toThrow('file_import_lease_lost');
  });
});
