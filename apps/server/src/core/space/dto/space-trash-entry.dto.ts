import { IsISO8601 } from 'class-validator';

export class SpaceTrashEntryDto {
  @IsISO8601({ strict: true })
  deletedAt: string;
}
