import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  DictionarySearchDTO,
  SearchDTO,
  SearchShareDTO,
  SearchSuggestionDTO,
} from './search.dto';

describe('SearchDTO', () => {
  it('accepts author-only and multiple-label queries and validates title scope', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(
      validateSync(plainToInstance(SearchDTO, { creatorId: id, query: '' })),
    ).toHaveLength(0);
    expect(
      validateSync(plainToInstance(SearchDTO, { labelIds: [id], query: '' })),
    ).toHaveLength(0);
    expect(
      validateSync(
        plainToInstance(SearchDTO, { labelIds: [id, id], query: '' }),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateSync(
        plainToInstance(SearchDTO, { labelIds: ['not-a-uuid'], query: '' }),
      ).length,
    ).toBeGreaterThan(0);
    const title = plainToInstance(SearchDTO, {
      query: 'roadmap',
      titleOnly: 'true',
    });
    expect(title.titleOnly).toBe(true);
    expect(validateSync(title)).toHaveLength(0);
    expect(
      validateSync(
        plainToInstance(SearchDTO, {
          query: 'roadmap',
          titleOnly: 'sometimes',
        }),
      ).length,
    ).toBeGreaterThan(0);
  });
  it('trims a text query before validation', () => {
    const dto = plainToInstance(SearchDTO, { query: '  policy  ' });

    expect(dto.query).toBe('policy');
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('rejects a whitespace-only query without a filter', () => {
    const dto = plainToInstance(SearchDTO, { query: '   ' });

    expect(dto.query).toBe('');
    expect(validateSync(dto).length).toBeGreaterThan(0);
  });

  it('allows a whitespace-only query when a tag filter is present', () => {
    const dto = plainToInstance(SearchDTO, { query: '   ', tag: 'TBD' });

    expect(dto.query).toBe('');
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('accepts done as a safe tag filter', () => {
    const dto = plainToInstance(SearchDTO, {
      query: '',
      tag: 'DONE',
    });

    expect(dto.tag).toBe('done');
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('normalizes and accepts multiple built-in tags without a text query', () => {
    const dto = plainToInstance(SearchDTO, {
      query: '',
      tags: ['TBD', 'todo'],
    });

    expect(dto.tags).toEqual(['tbd', 'todo']);
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('accepts Core, Future, and Pilot filters', () => {
    const dto = plainToInstance(SearchDTO, {
      query: '',
      tags: ['CORE', 'future', 'Pilot'],
    });

    expect(dto.tags).toEqual(['core', 'future', 'pilot']);
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('rejects duplicate, unknown, and oversized built-in tag lists', () => {
    const duplicate = plainToInstance(SearchDTO, {
      query: '',
      tags: ['todo', 'TODO'],
    });
    const unknown = plainToInstance(SearchDTO, {
      query: '',
      tags: ['blocked'],
    });
    const oversized = plainToInstance(SearchDTO, {
      query: '',
      tags: ['tbd', 'todo', 'done', 'core', 'future', 'pilot', 'todo'],
    });

    expect(validateSync(duplicate).length).toBeGreaterThan(0);
    expect(validateSync(unknown).length).toBeGreaterThan(0);
    expect(validateSync(oversized).length).toBeGreaterThan(0);
  });

  it('rejects unsafe tag filter values', () => {
    const dto = plainToInstance(SearchDTO, {
      query: '',
      tag: '../done',
    });

    expect(validateSync(dto).length).toBeGreaterThan(0);
  });

  it('rejects non-string tag filter values', () => {
    const dto = plainToInstance(SearchDTO, {
      query: '',
      tag: 123,
    });

    expect(validateSync(dto).length).toBeGreaterThan(0);
  });
});

describe.each([SearchDTO, SearchShareDTO, DictionarySearchDTO])(
  '%p pagination',
  (dtoType) => {
    const request = { query: 'roadmap', shareId: 'share' };

    it.each([
      { limit: 1, offset: 0 },
      { limit: 100, offset: 10_000 },
      { limit: '100', offset: '0' },
      {},
    ])('accepts %p', (pagination) => {
      expect(
        validateSync(
          plainToInstance<object, object>(dtoType, {
            ...request,
            ...pagination,
          }),
        ),
      ).toHaveLength(0);
    });

    it.each([
      ['limit', 0],
      ['limit', 101],
      ['limit', 1.5],
      ['limit', true],
      ['limit', '1.5'],
      ['offset', -1],
      ['offset', 10_001],
      ['offset', 0.5],
      ['offset', false],
      ['offset', ' '],
    ])('rejects %s=%p', (property, value) => {
      const dto = plainToInstance<object, object>(dtoType, {
        ...request,
        [property]: value,
      });
      expect(validateSync(dto).map((error) => error.property)).toEqual([
        property,
      ]);
    });
  },
);

describe('SearchSuggestionDTO limit', () => {
  it.each(['1', '50'])('accepts and transforms %s', (limit) => {
    const dto = plainToInstance(SearchSuggestionDTO, { query: 'road', limit });
    expect(dto.limit).toBe(Number(limit));
    expect(validateSync(dto)).toHaveLength(0);
  });

  it.each(['0', '51', '1.5', true])('rejects %p', (limit) => {
    const dto = plainToInstance(SearchSuggestionDTO, { query: 'road', limit });
    expect(validateSync(dto).map((error) => error.property)).toEqual(['limit']);
  });
});
