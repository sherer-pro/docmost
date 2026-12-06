import {
  ArrayMaxSize,
  ArrayUnique,
  Max,
  MaxLength,
  Min,
  IsBoolean,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
} from 'class-validator';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  builtInTagValues,
  type BuiltInTagValue,
} from '@docmost/editor-ext/server';

function parseOptionalBoolean(value: unknown): unknown {
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }

  return value;
}

function parsePaginationNumber({ value }: TransformFnParams): unknown {
  return typeof value === 'string' && value.trim() !== ''
    ? Number(value)
    : value;
}

export const BUILT_IN_SEARCH_TAGS = builtInTagValues;
export type BuiltInSearchTag = BuiltInTagValue;

function hasDocumentFilter(dto: SearchDTO): boolean {
  return Boolean(
    dto.labelId ||
      dto.labelIds?.length ||
      dto.creatorId ||
      dto.tag ||
      dto.tags?.length,
  );
}

export class SearchDTO {
  @ValidateIf((dto: SearchDTO) =>
    typeof dto.query === 'string'
      ? dto.query.trim().length > 0 || !hasDocumentFilter(dto)
      : !hasDocumentFilter(dto),
  )
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @IsString()
  @MaxLength(512)
  query?: string;

  @IsOptional()
  @IsUUID()
  spaceId: string;

  @IsOptional()
  @IsString()
  shareId?: string;

  @IsOptional()
  @IsUUID()
  creatorId?: string;

  @IsOptional()
  @IsUUID()
  labelId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  labelIds?: string[];

  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  titleOnly?: boolean;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @Matches(/^[a-z][a-z0-9_-]{0,31}$/)
  tag?: string;

  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((tag) =>
          typeof tag === 'string' ? tag.trim().toLowerCase() : tag,
        )
      : value,
  )
  @IsArray()
  @ArrayMaxSize(BUILT_IN_SEARCH_TAGS.length)
  @ArrayUnique()
  @IsIn(BUILT_IN_SEARCH_TAGS, { each: true })
  tags?: BuiltInSearchTag[];

  @IsOptional()
  @Transform(parsePaginationNumber)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Transform(parsePaginationNumber)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class SearchShareDTO extends SearchDTO {
  @IsNotEmpty()
  @IsString()
  shareId: string;

  @IsOptional()
  @IsUUID()
  spaceId: string;
}

export class DictionarySearchDTO {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @IsString()
  @MaxLength(512)
  query: string;

  @IsOptional()
  @IsUUID()
  spaceId?: string;

  @IsOptional()
  @Transform(parsePaginationNumber)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Transform(parsePaginationNumber)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class SearchTagFacetDTO {
  @IsOptional()
  @IsUUID()
  spaceId?: string;
}

export class SearchSuggestionDTO {
  @IsNotEmpty()
  @IsString()
  @MaxLength(512)
  query: string;

  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  includeUsers?: boolean;

  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  includeGroups?: boolean;

  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  includePages?: boolean;

  @IsOptional()
  @IsString()
  spaceId?: string;

  @IsOptional()
  @Transform(parsePaginationNumber)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
