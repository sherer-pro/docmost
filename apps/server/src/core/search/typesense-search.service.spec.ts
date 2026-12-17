import { SearchService } from './search.service';
import {
  isTypesenseAvailabilityError,
  TypesenseSearchService,
} from './typesense-search.service';

describe('TypesenseSearchService', () => {
  it('authorizes only distinct attachment pages and applies offset after ACLs in hit order', async () => {
    const user = { id: 'user', workspaceId: 'workspace' };
    const access = {
      getSidebarAccessSnapshot: jest.fn(),
      getEffectiveAccessForPages: jest.fn(
        async () =>
          new Map([
            ['public', { capabilities: { canRead: true } }],
            ['private', { capabilities: { canRead: false } }],
          ]),
      ),
    };
    const rows = ['public', 'private', 'public'].map((pageId, i) => ({
      id: String(i),
      pageId,
      page: { id: pageId },
      space: { id: 'space' },
      fileName: 'match.txt',
      textContent: 'match',
    }));
    const index = {
      searchAttachments: async () => ({
        hits: ['1', 'missing', '2', '0'].map((id) => ({ document: { id } })),
      }),
    };
    const search = new SearchService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      access as any,
      {} as any,
    );
    const service = new TypesenseSearchService(
      {} as any,
      index as any,
      {} as any,
      {} as any,
      {} as any,
      { findById: async () => user } as any,
      access as any,
      search,
    );
    jest.spyOn(service as any, 'loadAttachments').mockResolvedValue(rows);
    const result = await service.searchAttachments(
      { query: 'match', spaceId: 'space', offset: 1, limit: 1 },
      { userId: user.id, workspaceId: user.workspaceId },
    );
    expect(result.items.map((row) => row.id)).toEqual(['0']);
    expect(access.getSidebarAccessSnapshot).not.toHaveBeenCalled();
    expect(access.getEffectiveAccessForPages).toHaveBeenCalledTimes(1);
    expect(access.getEffectiveAccessForPages).toHaveBeenCalledWith(
      ['public', 'private'].map((id) => ({
        id,
        spaceId: 'space',
        workspaceId: user.workspaceId,
      })),
      user,
    );
  });

  it('keeps creator filtering and shared breadcrumb enrichment consistent', async () => {
    const typesenseIndexService = {
      searchPages: jest.fn().mockResolvedValue({
        hits: [
          {
            document: { id: 'page-1' },
            text_match: 10,
            highlight: { content: { snippet: '<mark>result</mark>' } },
          },
        ],
      }),
    };
    const searchService = {
      attachBreadcrumbsToResults: jest
        .fn()
        .mockImplementation(async (items) =>
          items.map((item: any) => ({ ...item, breadcrumbs: [] })),
        ),
    };
    const service = new TypesenseSearchService(
      {} as any,
      typesenseIndexService as any,
      {} as any,
      {} as any,
      {} as any,
      { findById: jest.fn().mockResolvedValue({ id: 'user-1' }) } as any,
      {} as any,
      searchService as any,
    );
    jest.spyOn(service as any, 'loadPages').mockResolvedValue([
      {
        id: 'page-1',
        title: 'Result',
        textContent: 'Current result content',
        spaceId: 'space-1',
      },
    ]);
    jest.spyOn(service as any, 'canReadPage').mockResolvedValue(true);

    const result = await service.searchPages(
      {
        query: 'result',
        creatorId: '11111111-1111-4111-8111-111111111111',
      } as any,
      {
        userId: 'user-1',
        workspaceId: '22222222-2222-4222-8222-222222222222',
      },
    );

    expect(typesenseIndexService.searchPages).toHaveBeenCalledWith(
      expect.objectContaining({
        filter_by: expect.stringContaining(
          'creatorId:=`11111111-1111-4111-8111-111111111111`',
        ),
      }),
    );
    expect(searchService.attachBreadcrumbsToResults).toHaveBeenCalledTimes(1);
    expect(result.items[0]).toMatchObject({
      id: 'page-1',
      highlight: 'Current <mark>result</mark> content',
      breadcrumbs: [],
    });
    expect(result.items[0]).not.toHaveProperty('textContent');
  });

  it('omits space metadata from anonymous share results', async () => {
    const typesenseIndexService = {
      searchPages: jest.fn().mockResolvedValue({
        hits: [{ document: { id: 'page-1' }, text_match: 10 }],
      }),
    };
    const searchService = {
      attachBreadcrumbsToResults: jest
        .fn()
        .mockImplementation(async (items) => items),
      projectPublicShareResults: jest.fn().mockImplementation((items) =>
        items.map(({ id, slugId, title, icon, rank, highlight }: any) => ({
          id,
          slugId,
          title,
          icon,
          rank,
          highlight,
        })),
      ),
    };
    const service = new TypesenseSearchService(
      {} as any,
      typesenseIndexService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      searchService as any,
    );
    jest.spyOn(service as any, 'resolvePublicShare').mockResolvedValue({
      pageIds: new Set(['page-1']),
      spaceId: 'space-1',
    });
    jest.spyOn(service as any, 'loadPages').mockResolvedValue([
      {
        id: 'page-1',
        slugId: 'result-page',
        title: 'Result',
        textContent: 'Current result content',
        creatorId: 'private-user-id',
        parentPageId: 'private-parent-id',
        createdAt: new Date(),
        updatedAt: new Date(),
        spaceId: 'space-1',
        space: { id: 'space-1', name: 'Private space', slug: 'private' },
      },
    ]);

    const result = await service.searchPages(
      { query: 'result', shareId: 'share-1' } as any,
      { workspaceId: '22222222-2222-4222-8222-222222222222' },
    );

    expect(result.items[0].space).toBeUndefined();
    expect(result.items[0]).not.toHaveProperty('creatorId');
    expect(result.items[0]).not.toHaveProperty('parentPageId');
    expect(result.items[0]).not.toHaveProperty('breadcrumbs');
  });

  it('never returns a stale Typesense content snippet', () => {
    const service = new TypesenseSearchService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    expect(
      (service as any).buildAuthoritativeHighlight('secret', [
        'Current public text',
      ]),
    ).toBe('');
  });

  it('escapes markup around the highlighted match', () => {
    const service = new TypesenseSearchService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    expect(
      (service as any).buildAuthoritativeHighlight('token', [
        '<img src=x onerror=alert(1)> token </script>',
      ]),
    ).toBe(
      '&lt;img src=x onerror=alert(1)&gt; <mark>token</mark> &lt;/script&gt;',
    );
  });
});

describe('isTypesenseAvailabilityError', () => {
  it.each([404, 408, 429, 500, 503])(
    'classifies HTTP %s as an availability failure',
    (httpStatus) => {
      expect(isTypesenseAvailabilityError({ httpStatus })).toBe(true);
    },
  );

  it.each([400, 401, 422])(
    'does not mask HTTP %s request or schema failures',
    (httpStatus) => {
      expect(isTypesenseAvailabilityError({ httpStatus })).toBe(false);
    },
  );

  it('classifies network failures without logging query text', () => {
    expect(isTypesenseAvailabilityError({ code: 'ECONNREFUSED' })).toBe(true);
  });
});
