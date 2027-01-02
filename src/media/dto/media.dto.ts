import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { MEDIA_FOLDERS, type MediaFolder } from '../../db/schema.js';

export class ListMediaQuery {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsIn(MEDIA_FOLDERS)
  folder?: MediaFolder;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;
}

/** Organisation isn't here: its images are uploaded in Organisation settings. */
export const UPLOAD_FOLDERS = ['proposals', 'quotes'] as const;

/** In the address, so it's checked before the file is read. */
export class UploadMediaQuery {
  @IsIn(UPLOAD_FOLDERS)
  folder: (typeof UPLOAD_FOLDERS)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20_000)
  width?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20_000)
  height?: number;
}

export class ArchiveMediaDto {
  @IsBoolean()
  archived: boolean;
}
