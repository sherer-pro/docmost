import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsBoolean,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
} from 'class-validator';
import {
  DATABASE_PROPERTY_TYPES,
  DatabaseExportFormat,
  type DatabaseExportViewSnapshot,
  type DatabasePropertyType,
  type DatabasePropertySettings,
  type DatabaseViewState,
} from '@docmost/api-contract';
import type { JsonValue } from '../../../database/types/db';

export { DatabaseExportFormat } from '@docmost/api-contract';

const MAX_SELECT_PROPERTY_OPTIONS = 100;
const MAX_DATABASE_BATCH_CELLS = 200;
const MAX_DATABASE_BATCH_ROWS = 200;
const MAX_DATABASE_CELL_VALUE_BYTES = 20_000;
const MAX_DATABASE_VIEW_CONFIG_BYTES = 50_000;
const MAX_DATABASE_VIEW_CONFIG_DEPTH = 12;
const MAX_DATABASE_EXPORT_PROPERTIES = 500;

function getJsonStringifiedLength(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function exceedsJsonDepth(value: unknown, maxDepth: number): boolean {
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }

    if (current.depth > maxDepth) {
      return true;
    }

    if (current.value === null || typeof current.value !== 'object') {
      continue;
    }

    const nextDepth = current.depth + 1;
    if (nextDepth > maxDepth) {
      return true;
    }

    const children = Array.isArray(current.value)
      ? current.value
      : Object.values(current.value as Record<string, unknown>);

    for (const child of children) {
      stack.push({ value: child, depth: nextDepth });
    }
  }

  return false;
}

function MaxJsonStringifiedLength(
  maxBytes: number,
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'maxJsonStringifiedLength',
      target: object.constructor,
      propertyName,
      constraints: [maxBytes],
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (typeof value === 'undefined') {
            return true;
          }

          return getJsonStringifiedLength(value) <= maxBytes;
        },
        defaultMessage(args: ValidationArguments) {
          return `${args.property} JSON payload must not exceed ${args.constraints[0]} bytes`;
        },
      },
    });
  };
}

function MaxJsonDepth(maxDepth: number, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'maxJsonDepth',
      target: object.constructor,
      propertyName,
      constraints: [maxDepth],
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (typeof value === 'undefined') {
            return true;
          }

          return !exceedsJsonDepth(value, maxDepth);
        },
        defaultMessage(args: ValidationArguments) {
          return `${args.property} JSON depth must not exceed ${args.constraints[0]}`;
        },
      },
    });
  };
}

/**
 * DTO for creating a database within a space.
 */
export class CreateDatabaseDto {
  @IsUUID()
  spaceId: string;

  /**
   * ID of the parent page in the tree.
   *
   * If passed, the database node will be created as a child of this page.
   * If not passed, the base is created at the root of the space.
   */
  @IsOptional()
  @IsUUID()
  parentPageId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  /**
   * Rich-text description content in JSON format (Tiptap/ProseMirror).
   */
  @IsOptional()
  descriptionContent?: JsonValue;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  icon?: string;
}

/**
 * DTO for updating database metadata.
 */
export class UpdateDatabaseDto {
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsUUID('all', { each: true })
  keyPropertyIds?: string[] | null;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsUUID('all', { each: true })
  expectedKeyPropertyIds?: string[] | null;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  /**
   * Rich-text description content in JSON format (Tiptap/ProseMirror).
   */
  @IsOptional()
  descriptionContent?: JsonValue;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  icon?: string;
}

/**
 * DTO query parameters for filtering by space.
 */
export class ListDatabasesQueryDto {
  @IsUUID()
  spaceId: string;
}

export class ListDatabaseRowsQueryDto {
  @IsOptional()
  @IsUUID()
  neighborOf?: string;

  @IsOptional()
  @IsIn(['previous', 'next'])
  neighborDirection?: 'previous' | 'next';
  @IsOptional()
  @IsUUID()
  viewId?: string;
  @IsOptional()
  @IsString()
  @MaxLength(MAX_DATABASE_VIEW_CONFIG_BYTES)
  viewState?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  groupKey?: string;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  cursor?: string;

  @IsOptional()
  @IsIn(['position', 'title'])
  sortField?: 'position' | 'title';

  @IsOptional()
  @IsUUID()
  sortPropertyId?: string;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortDirection?: 'asc' | 'desc';

  @IsOptional()
  @IsString()
  filters?: string;
}

class SelectPropertyOptionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  label: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  value: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  color?: string;
}

class DatabasePropertySettingsDto {
  @IsOptional()
  @IsIn([1])
  languageVersion?: 1;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  expression?: string;

  @IsOptional()
  @IsIn(['number', 'text', 'date', 'checkbox'])
  resultType?: 'number' | 'text' | 'date' | 'checkbox';
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SELECT_PROPERTY_OPTIONS)
  @ArrayUnique((option: SelectPropertyOptionDto) => option.value)
  @ValidateNested({ each: true })
  @Type(() => SelectPropertyOptionDto)
  options?: SelectPropertyOptionDto[];

  @IsOptional()
  @IsIn(['number', 'percent', 'currency'])
  format?: 'number' | 'percent' | 'currency';

  @IsOptional()
  @IsString()
  @MaxLength(3)
  currency?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  precision?: number;
}

/**
 * DTO for creating a property (column) in the database.
 */
export class CreateDatabasePropertyDto {
  @IsOptional()
  @IsIn([4])
  contractVersion?: 4;
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @IsIn(DATABASE_PROPERTY_TYPES)
  type: DatabasePropertyType;

  @IsOptional()
  @MaxJsonStringifiedLength(MAX_DATABASE_CELL_VALUE_BYTES)
  @ValidateNested()
  @Type(() => DatabasePropertySettingsDto)
  settings?: DatabasePropertySettings;
}

/**
 * DTO for updating a database property.
 */
export class UpdateDatabasePropertyDto {
  @IsOptional()
  @IsIn([4])
  contractVersion?: 4;
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @IsIn(DATABASE_PROPERTY_TYPES)
  type?: DatabasePropertyType;

  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;

  @IsOptional()
  @MaxJsonStringifiedLength(MAX_DATABASE_CELL_VALUE_BYTES)
  @ValidateNested()
  @Type(() => DatabasePropertySettingsDto)
  settings?: DatabasePropertySettings;
}

class InitialDatabaseGroupDto {
  @IsUUID()
  propertyId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  value: string;
}

/**
 * DTO to create a new database row.
 */
export class CreateDatabaseRowDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  icon?: string;

  @IsOptional()
  @IsUUID()
  parentPageId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => InitialDatabaseGroupDto)
  initialGroup?: InitialDatabaseGroupDto;
}

/**
 * DTO to rename an existing database row.
 */
export class UpdateDatabaseRowDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;
}

export class BatchUpdateDatabaseCellValueDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedRevision?: number;
  @IsUUID()
  propertyId: string;

  @IsOptional()
  @MaxJsonStringifiedLength(MAX_DATABASE_CELL_VALUE_BYTES)
  value?: unknown;

  @IsOptional()
  @IsUUID()
  attachmentId?: string;

  @IsOptional()
  @IsIn(['upsert', 'delete'])
  operation?: 'upsert' | 'delete';
}

/**
 * DTO for batch updating row cells.
 */
export class BatchUpdateDatabaseCellsDto {
  @IsOptional()
  @IsIn([4])
  contractVersion?: 4;
  @IsArray()
  @ArrayMaxSize(MAX_DATABASE_BATCH_CELLS)
  @ValidateNested({ each: true })
  @Type(() => BatchUpdateDatabaseCellValueDto)
  cells: BatchUpdateDatabaseCellValueDto[];
}

export class BatchUpdateDatabaseRowDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsIn(['upsert_cells', 'delete_row'])
  operation?: 'upsert_cells' | 'delete_row';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_DATABASE_BATCH_CELLS)
  @ValidateNested({ each: true })
  @Type(() => BatchUpdateDatabaseCellValueDto)
  cells?: BatchUpdateDatabaseCellValueDto[];
}

export class BatchUpdateDatabaseRowsDto {
  @IsOptional()
  @IsIn([4])
  contractVersion?: 4;
  @IsArray()
  @ArrayMaxSize(MAX_DATABASE_BATCH_ROWS)
  @ValidateNested({ each: true })
  @Type(() => BatchUpdateDatabaseRowDto)
  rows: BatchUpdateDatabaseRowDto[];
}

/**
 * DTO to create a new database view.
 */
export class CreateDatabaseViewDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @IsIn(['table', 'kanban'])
  type: string;

  @IsOptional()
  @MaxJsonStringifiedLength(MAX_DATABASE_VIEW_CONFIG_BYTES)
  @MaxJsonDepth(MAX_DATABASE_VIEW_CONFIG_DEPTH)
  config?: unknown;
}

/**
 * DTO for updating the database view.
 */
export class UpdateDatabaseViewDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedRevision?: number;
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @IsIn(['table', 'kanban'])
  type?: string;

  @IsOptional()
  @MaxJsonStringifiedLength(MAX_DATABASE_VIEW_CONFIG_BYTES)
  @MaxJsonDepth(MAX_DATABASE_VIEW_CONFIG_DEPTH)
  config?: unknown;
}

export class DatabaseRowPageIdDto {
  @IsUUID()
  pageId: string;
}

export class MoveDatabaseViewRowDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsUUID()
  beforePageId?: string;

  @IsInt()
  @Min(1)
  expectedViewRevision: number;

  @IsString()
  @MaxLength(1024)
  expectedPosition: string;
}

export class DatabaseExportViewSnapshotDto
  implements DatabaseExportViewSnapshot
{
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  groupKey?: string;
  @IsOptional()
  @IsUUID()
  viewId?: string;
  @IsOptional()
  @MaxJsonStringifiedLength(MAX_DATABASE_VIEW_CONFIG_BYTES)
  @MaxJsonDepth(MAX_DATABASE_VIEW_CONFIG_DEPTH)
  viewState?: DatabaseViewState;
  @IsOptional()
  @IsString()
  @MaxLength(MAX_DATABASE_VIEW_CONFIG_BYTES)
  filters?: string;

  @IsOptional()
  @IsUUID()
  sortPropertyId?: string;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortDirection?: 'asc' | 'desc';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_DATABASE_EXPORT_PROPERTIES)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  visiblePropertyIds?: string[];
}

/**
 * DTO for exporting a database to a file.
 */
export class ExportDatabaseDto {
  @IsString()
  @IsIn(['docmost', 'markdown', 'html', 'pdf', 'csv'])
  format: DatabaseExportFormat;

  @IsOptional()
  @IsBoolean()
  includeChildren?: boolean;

  @IsOptional()
  @IsBoolean()
  includeAttachments?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => DatabaseExportViewSnapshotDto)
  currentView?: DatabaseExportViewSnapshotDto;
}
