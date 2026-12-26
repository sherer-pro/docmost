import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  BatchUpdateDatabaseCellsDto,
  BatchUpdateDatabaseRowsDto,
  CreateDatabasePropertyDto,
  CreateDatabaseRowDto,
  CreateDatabaseViewDto,
  ExportDatabaseDto,
  UpdateDatabasePropertyDto,
} from './database.dto';

const uuid = '00000000-0000-4000-8000-000000000001';

async function validatePayload<T extends object>(
  dtoClass: new () => T,
  payload: Record<string, unknown>,
) {
  return validate(plainToInstance(dtoClass, payload));
}

describe('database DTO limits', () => {
  it('accepts a plain row or one initial group with an option value', async () => {
    await expect(validatePayload(CreateDatabaseRowDto, {})).resolves.toEqual(
      [],
    );
    await expect(
      validatePayload(CreateDatabaseRowDto, {
        title: 'Review',
        initialGroup: { propertyId: uuid, value: 'todo' },
      }),
    ).resolves.toEqual([]);
  });

  it.each([
    null,
    [],
    [{ propertyId: uuid, value: 'todo' }],
    { propertyId: 'other', value: 'todo' },
    { propertyId: uuid },
    { propertyId: uuid, value: '' },
    { propertyId: uuid, value: ['todo'] },
    { propertyId: uuid, value: 'x'.repeat(256) },
  ])('rejects an invalid initial group %#', async (initialGroup) => {
    await expect(
      validatePayload(CreateDatabaseRowDto, { initialGroup }),
    ).resolves.not.toHaveLength(0);
  });

  it('accepts the complete-view CSV export format', async () => {
    await expect(
      validatePayload(ExportDatabaseDto, { format: 'csv' }),
    ).resolves.toHaveLength(0);
  });
  it('accepts only non-negative integer property positions', async () => {
    await expect(
      validatePayload(UpdateDatabasePropertyDto, { position: 2 }),
    ).resolves.toHaveLength(0);

    const negativeErrors = await validatePayload(UpdateDatabasePropertyDto, {
      position: -1,
    });
    const decimalErrors = await validatePayload(UpdateDatabasePropertyDto, {
      position: 1.5,
    });

    expect(JSON.stringify(negativeErrors)).toContain('min');
    expect(JSON.stringify(decimalErrors)).toContain('isInt');
  });

  it('rejects select settings with too many options', async () => {
    const errors = await validatePayload(CreateDatabasePropertyDto, {
      name: 'Status',
      type: 'select',
      settings: {
        options: Array.from({ length: 101 }, (_, index) => ({
          label: `Option ${index}`,
          value: `option-${index}`,
        })),
      },
    });

    expect(JSON.stringify(errors)).toContain('arrayMaxSize');
  });

  it.each([CreateDatabasePropertyDto, UpdateDatabasePropertyDto])(
    'rejects duplicate select option values in %s',
    async (DtoClass) => {
      const errors = await validatePayload(DtoClass as new () => object, {
        ...(DtoClass === CreateDatabasePropertyDto
          ? { name: 'Status', type: 'select' }
          : {}),
        settings: {
          options: [
            { label: 'First', value: 'duplicate' },
            { label: 'Second', value: 'duplicate' },
          ],
        },
      });

      expect(JSON.stringify(errors)).toContain('arrayUnique');
    },
  );

  it('rejects row cell batch payloads with too many cells', async () => {
    const errors = await validatePayload(BatchUpdateDatabaseCellsDto, {
      cells: Array.from({ length: 201 }, () => ({
        propertyId: uuid,
        value: 'value',
      })),
    });

    expect(JSON.stringify(errors)).toContain('arrayMaxSize');
  });

  it('rejects row batch payloads with too many rows', async () => {
    const errors = await validatePayload(BatchUpdateDatabaseRowsDto, {
      rows: Array.from({ length: 201 }, (_, index) => ({
        pageId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        cells: [],
      })),
    });

    expect(JSON.stringify(errors)).toContain('arrayMaxSize');
  });

  it('rejects view config payloads that exceed the JSON size cap', async () => {
    const errors = await validatePayload(CreateDatabaseViewDto, {
      name: 'Large view',
      type: 'table',
      config: {
        value: 'x'.repeat(50_001),
      },
    });

    expect(JSON.stringify(errors)).toContain('maxJsonStringifiedLength');
  });

  it('rejects view config payloads that exceed the JSON depth cap', async () => {
    let config: Record<string, unknown> = { leaf: true };
    for (let index = 0; index < 13; index += 1) {
      config = { nested: config };
    }

    const errors = await validatePayload(CreateDatabaseViewDto, {
      name: 'Deep view',
      type: 'table',
      config,
    });

    expect(JSON.stringify(errors)).toContain('maxJsonDepth');
  });

  it('validates the nested current view export snapshot', async () => {
    await expect(
      validatePayload(ExportDatabaseDto, {
        format: 'pdf',
        currentView: {
          filters: '[]',
          sortPropertyId: uuid,
          sortDirection: 'desc',
          visiblePropertyIds: [uuid],
        },
      }),
    ).resolves.toHaveLength(0);

    const errors = await validatePayload(ExportDatabaseDto, {
      format: 'pdf',
      currentView: {
        sortPropertyId: 'not-a-uuid',
        sortDirection: 'sideways',
        visiblePropertyIds: [uuid, uuid],
      },
    });

    const serializedErrors = JSON.stringify(errors);
    expect(serializedErrors).toContain('isUuid');
    expect(serializedErrors).toContain('isIn');
    expect(serializedErrors).toContain('arrayUnique');
  });
});
