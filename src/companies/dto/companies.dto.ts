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
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

/** "acme.com", "www.acme.com", "https://acme.com/about": a host with a dot, optional protocol and path. */
export const WEBSITE_RE = /^([a-z][a-z0-9+.-]*:\/\/)?[^\s/?#:]+\.[^\s/?#:]+(:\d+)?([/?#]\S*)?$/i;
const WEBSITE_MESSAGE = 'Enter a website like acme.com';

/** A company's fields. The name and contact person are required; blank strings clear a field. */
export class CreateCompanyDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name: string;

  /** The person to talk to; the phone is theirs. */
  @Transform(trim)
  @IsString()
  @Length(1, 120, { message: 'Enter the contact person' })
  contactName: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  @Matches(WEBSITE_RE, { message: WEBSITE_MESSAGE })
  website?: string;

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

/**
 * A patch. An empty string clears website, email or phone, so validation only
 * runs on a non-empty value.
 */
export class UpdateCompanyDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name?: string;

  /** Can be changed, not cleared. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120, { message: 'Enter the contact person' })
  contactName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  @Matches(new RegExp(`^$|${WEBSITE_RE.source}`, 'i'), { message: WEBSITE_MESSAGE })
  website?: string;

  @IsOptional()
  @Transform(trimLower)
  @IsString()
  @MaxLength(254)
  @Matches(/^$|^\S+@\S+\.\S+$/, { message: 'email must be an email' })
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

/** Bulk delete of selected companies. */
export class DeleteCompaniesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID(undefined, { each: true })
  ids: string[];
}

/** ?page=1&pageSize=100&q=acme: one page of the company's companies. */
export class ListCompaniesQuery {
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

  /** Only the companies one import created. */
  @IsOptional()
  @IsUUID()
  importId?: string;
}

/** ?importId=…: every company id from one import (selection by import). */
export class CompanyIdsQuery {
  @IsUUID()
  importId: string;
}

/** One spreadsheet row. Rows without a name or contact person, or with a bad website or email, are skipped by the service. */
export class ImportCompanyRowDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  contactName?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  website?: string;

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

/** One chunk of a company import (at most 500 rows, the whole-file cap), sent in order. */
export class ImportCompaniesDto {
  @IsUUID()
  importId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ImportCompanyRowDto)
  companies: ImportCompanyRowDto[];
}

/** ?name=Acme&excludeId=…: companies with the same name, for the form's warning. */
export class SimilarCompaniesQuery {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name: string;

  @IsOptional()
  @IsUUID()
  excludeId?: string;
}
