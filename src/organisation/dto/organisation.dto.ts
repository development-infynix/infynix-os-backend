import { IsOptional, IsString, Length, MaxLength, ValidateIf } from 'class-validator';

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
