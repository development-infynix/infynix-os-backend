import { IsIn, IsOptional, IsString, Length, MaxLength, ValidateIf } from 'class-validator';
import { ORGANISATION_IMAGE_KINDS, type OrganisationImageKind } from '../../db/schema.js';

/**
 * The whole profile, sent by Save. Empty or null clears an optional field.
 * Format rules (GSTIN, PIN, document prefix, state) are checked by OrganisationService,
 * which gives the friendlier message.
 */
export class UpdateOrganisationDto {
  @IsString()
  @Length(1, 120, { message: 'Give the organisation a name (at most 120 characters).' })
  name!: string;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(20)
  gstin?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(10)
  docPrefix?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(500, { message: 'The address can be at most 500 characters.' })
  address?: string | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @MaxLength(10)
  pinCode?: string | null;

  @IsString()
  @Length(2, 2)
  stateCode!: string;
}

/** The query of an upload: what the image is and what it's called (§4a). */
export class OrganisationImageQueryDto {
  @IsIn(ORGANISATION_IMAGE_KINDS)
  kind!: OrganisationImageKind;

  @IsString()
  @Length(1, 80, { message: 'Give it a title (at most 80 characters).' })
  title!: string;
}

/** Renaming a seal or signature. */
export class RenameOrganisationImageDto {
  @IsString()
  @Length(1, 80, { message: 'Give it a title (at most 80 characters).' })
  title!: string;
}
