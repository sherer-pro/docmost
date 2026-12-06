import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  MAX_PAGE_LIST_LABELS,
  MAX_PAGE_LIST_LIMIT,
} from '@docmost/editor-ext/server';

export class UpdateSpaceHomeDto {
  @ValidateIf((_object, value) => value !== null)
  @IsUUID()
  pageId: string | null;
}

export class SpaceHomeCandidatesDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  query?: string;
}

export class ReadPageListDto {
  @IsIn(['labels', 'recent'])
  kind: 'labels' | 'recent';

  @IsArray()
  @ArrayMaxSize(MAX_PAGE_LIST_LABELS)
  @IsUUID(undefined, { each: true })
  labelIds: string[];

  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_LIST_LIMIT)
  limit: number;
}
