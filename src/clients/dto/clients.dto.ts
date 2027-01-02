import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  ValidateNested,
  type ValidationArguments,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

const hasContact = (dto: { email?: string; phone?: string }) =>
  [dto.email, dto.phone].some(
    (value) => typeof value === 'string' && value.trim().length > 0,
  );

/**
 * A client needs a way to reach them. Registered on the class against a
 * synthetic property so `@IsOptional()` on email and phone cannot skip it.
 */
function HasContact(): ClassDecorator {
  return (target) =>
    registerDecorator({
      name: 'hasContact',
      target,
      propertyName: 'contact',
      validator: {
        validate: (_value: unknown, args: ValidationArguments) =>
          hasContact(args.object as { email?: string; phone?: string }),
        defaultMessage: () => 'Provide an email or a phone number',
      },
    });
}

@HasContact()
export class CreateClientDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name: string;

  @IsOptional()
  @Transform(trimLower)
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  phone?: string;

  /** Pre-fills quotes and proposals; checked with its state by the service. Blank clears it. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(15)
  gstin?: string;

  /** GST state code, two digits. Blank clears it. */
  @IsOptional()
  @Transform(trim)
  @Matches(/^(\d{2})?$/, { message: 'Choose a state from the list.' })
  stateCode?: string;

  @IsOptional()
  @IsObject()
  customDetails?: Record<string, unknown>;
}

/** On update the service checks the merged email/phone, not just the patch. */
/** Bulk delete: the service chunks the ids 100 at a time. */
export class DeleteClientsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID(undefined, { each: true })
  ids: string[];
}

export class UpdateClientDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name?: string;

  @IsOptional()
  @Transform(trimLower)
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  phone?: string;

  /** Pre-fills quotes and proposals; checked with its state by the service. Blank clears it. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(15)
  gstin?: string;

  /** GST state code, two digits. Blank clears it. */
  @IsOptional()
  @Transform(trim)
  @Matches(/^(\d{2})?$/, { message: 'Choose a state from the list.' })
  stateCode?: string;

  @IsOptional()
  @IsObject()
  customDetails?: Record<string, unknown>;
}

/** ?importId=…: every client id from one import (selection by import). */
export class ClientIdsQuery {
  @IsUUID()
  importId: string;
}

/** ?page=1&pageSize=100&q=acme: one page of the company's clients. */
export class ListClientsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 100;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsUUID()
  importId?: string;
}

/** One row from a spreadsheet. Blank names and bad contacts are skipped by the service. */
export class ImportClientRowDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @Transform(trimLower)
  @IsString()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50)
  phone?: string;

  @IsOptional()
  @IsObject()
  customDetails?: Record<string, unknown>;
}

/**
 * One chunk of an import, at most 500 rows (the whole-file cap). The frontend
 * sizes chunks to stay well under the 1 MB request limit and sends them in order.
 */
export class ImportClientsDto {
  @IsUUID()
  importId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ImportClientRowDto)
  clients: ImportClientRowDto[];
}
