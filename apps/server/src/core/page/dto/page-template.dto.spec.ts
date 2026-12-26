import 'reflect-metadata';
import { validate } from 'class-validator';
import {
  ApplyPageTemplateDto,
  CreateFromTemplateDto,
  PageTemplateDestinationsDto,
  PageTemplateDiscoveryDto,
  PageTemplatePolicyGroupsDto,
} from './page-template.dto';

describe('template preview version', () => {
  it.each([ApplyPageTemplateDto, CreateFromTemplateDto])(
    'keeps old clients compatible but validates a supplied version in %p',
    async (Dto) => {
      const dto = new Dto();
      dto.templatePageId = '019fdaa0-0000-7000-8000-000000000010';
      if (dto instanceof CreateFromTemplateDto)
        dto.spaceId = '019fdaa0-0000-7000-8000-000000000001';
      expect(await validate(dto)).toEqual([]);
      dto.expectedTemplateVersion = 'synced:1:' + 'a'.repeat(64);
      expect(await validate(dto)).toEqual([]);
      for (const value of ['', 'a'.repeat(101), 0]) {
        dto.expectedTemplateVersion = value as string;
        expect(await validate(dto)).toContainEqual(
          expect.objectContaining({ property: 'expectedTemplateVersion' }),
        );
      }
    },
  );
});

describe('PageTemplateDiscoveryDto', () => {
  it('limits collections to favorites or recent', async () => {
    const dto = new PageTemplateDiscoveryDto();
    dto.spaceId = '019fdaa0-0000-7000-8000-000000000001';
    for (const collection of ['favorites', 'recent'] as const) {
      dto.collection = collection;
      expect(await validate(dto)).toEqual([]);
    }
    dto.collection = 'another-user' as never;
    expect(await validate(dto)).toContainEqual(
      expect.objectContaining({ property: 'collection' }),
    );
  });

  it('requires a valid spaceId', async () => {
    const missing = new PageTemplateDiscoveryDto();
    const invalid = new PageTemplateDiscoveryDto();
    invalid.spaceId = 'not-a-uuid';

    expect(
      (await validate(missing)).some((error) => error.property === 'spaceId'),
    ).toBe(true);
    expect(
      (await validate(invalid)).some((error) => error.property === 'spaceId'),
    ).toBe(true);
  });

  it('accepts a valid spaceId', async () => {
    const dto = new PageTemplateDiscoveryDto();
    dto.spaceId = '019fdaa0-0000-7000-8000-000000000001';

    expect(await validate(dto)).toEqual([]);
  });

  it('accepts active and archived states while rejecting unknown values', async () => {
    const active = new PageTemplateDiscoveryDto();
    active.spaceId = '019fdaa0-0000-7000-8000-000000000001';
    active.archiveState = 'active';
    const archived = new PageTemplateDiscoveryDto();
    archived.spaceId = active.spaceId;
    archived.archiveState = 'archived';
    const invalid = new PageTemplateDiscoveryDto();
    invalid.spaceId = active.spaceId;
    invalid.archiveState = 'all' as never;

    expect(await validate(active)).toEqual([]);
    expect(await validate(archived)).toEqual([]);
    expect(
      (await validate(invalid)).some(
        (error) => error.property === 'archiveState',
      ),
    ).toBe(true);
  });
});

describe('PageTemplateDestinationsDto', () => {
  it('defaults to destination and accepts the source purpose', async () => {
    const destination = new PageTemplateDestinationsDto();
    destination.spaceId = '019fdaa0-0000-7000-8000-000000000001';
    const source = new PageTemplateDestinationsDto();
    source.spaceId = destination.spaceId;
    source.purpose = 'source';

    expect(destination.purpose).toBe('destination');
    expect(await validate(destination)).toEqual([]);
    expect(await validate(source)).toEqual([]);
  });

  it('accepts an exact canonical page lookup and rejects invalid IDs', async () => {
    const valid = new PageTemplateDestinationsDto();
    valid.spaceId = '019fdaa0-0000-7000-8000-000000000001';
    valid.purpose = 'source';
    valid.pageId = '019fdaa0-0000-7000-8000-000000000002';
    const invalid = new PageTemplateDestinationsDto();
    invalid.spaceId = valid.spaceId;
    invalid.purpose = 'source';
    invalid.pageId = 'stale-slug';

    expect(await validate(valid)).toEqual([]);
    expect(
      (await validate(invalid)).some((error) => error.property === 'pageId'),
    ).toBe(true);
  });
});

describe('PageTemplatePolicyGroupsDto', () => {
  it('accepts bounded cursor pagination and rejects oversized searches', async () => {
    const valid = new PageTemplatePolicyGroupsDto();
    valid.limit = 50;
    valid.cursor = 'opaque';
    valid.query = 'Design';
    const invalid = new PageTemplatePolicyGroupsDto();
    invalid.limit = 51;
    invalid.query = 'x'.repeat(201);

    expect(await validate(valid)).toEqual([]);
    expect((await validate(invalid)).map((error) => error.property)).toEqual(
      expect.arrayContaining(['limit', 'query']),
    );
  });
});
