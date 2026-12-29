import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { CRM_PIPELINE_KINDS, CRM_STATUS_CHOICES, type CrmDealStatusChoice, type CrmPipelineKind } from '../../db/schema.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const trimLower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class CreatePipelineDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name: string;

  /** Who the deals are for: clients (default) or companies (opportunities). Part 7. */
  @IsOptional()
  @IsIn(CRM_PIPELINE_KINDS)
  kind?: CrmPipelineKind;

  /** The wizard's stages in board order. Defaults to a standard Sales board. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @Length(1, 80, { each: true })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((stage) => (typeof stage === 'string' ? stage.trim() : stage))
      : value,
  )
  stages?: string[];

  /**
   * Pipeline access: people with the CRM menu grant who may see and work in
   * this pipeline. Owners are never listed (they see every pipeline).
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  userIds?: string[];
}

export class UpdatePipelineDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name?: string;

  /** Only while the pipeline has no deals. */
  @IsOptional()
  @IsIn(CRM_PIPELINE_KINDS)
  kind?: CrmPipelineKind;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class CreateStageDto {
  @Transform(trim)
  @IsString()
  @Length(1, 80)
  name: string;
}

export class UpdateStageDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 80)
  name?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

/** All of a pipeline's stage ids, in their new left-to-right order. */
export class ReorderStagesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID(undefined, { each: true })
  stageIds: string[];
}

/**
 * Creates a deal in a pipeline. Either point at an existing client, or send
 * the add-client form's fields and the service creates the client first —
 * both in one transaction.
 */
export class CreateDealDto {
  @IsUUID()
  pipelineId: string;

  /** Defaults to the pipeline's first stage. */
  @IsOptional()
  @IsUUID()
  stageId?: string;

  /** An existing client, for a Clients pipeline. */
  @IsOptional()
  @IsUUID()
  clientId?: string;

  /** An existing company, for a Companies pipeline. */
  @IsOptional()
  @IsUUID()
  companyId?: string;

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

  /** A new company's contact person (Companies pipelines only; required there). */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  contactName?: string;

  /** A new company's website (Companies pipelines only). */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  website?: string;

  @IsOptional()
  @IsObject()
  customDetails?: Record<string, unknown>;
}

export class MoveDealDto {
  @IsUUID()
  stageId: string;

  /** Defaults to the end of the target stage. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

/** ?pipelineId=...&q=acme&limit=20: search by client name, email or phone. */
export class ListDealsQuery {
  @IsUUID()
  pipelineId: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

/** ?limit=100: cards loaded per column on the board. */
export class BoardQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 100;
}

/** ?offset=100&limit=100: the next cards of one board column, in board order. */
export class StageDealsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit: number = 100;
}

/** Bulk add from the Clients page: up to 500 existing clients per request. */
export class AddDealsDto {
  @IsUUID()
  pipelineId: string;

  /** Where the deals land; defaults to the pipeline's first stage. */
  @IsOptional()
  @IsUUID()
  stageId?: string;

  /** Clients, for a Clients pipeline. Give this or `companyIds`. */
  @ValidateIf((o: AddDealsDto) => o.companyIds === undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  clientIds?: string[];

  /** Companies, for a Companies pipeline (Part 7). */
  @ValidateIf((o: AddDealsDto) => o.clientIds === undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  companyIds?: string[];

  /** For the deals' history: picked on the Clients page (default) or added from an import. */
  @IsOptional()
  @IsIn(['clients', 'companies', 'import'])
  origin?: 'clients' | 'companies' | 'import';
}

/** PATCH deals/:id/remarks: the new remarks; empty or null clears them. */
export class UpdateDealRemarksDto {
  @ValidateIf((_o, value) => value !== null)
  @IsString()
  @MaxLength(2000, { message: 'Remarks can be at most 2000 characters.' })
  remarks!: string | null;
}

/**
 * PATCH deals/:id/status: a status chosen by hand, or `reopen` for a closed
 * deal (docs/crm-statuses.md). A reason is required for
 * lost and disqualified, optional for reopen, and refused otherwise.
 */
export class UpdateDealStatusDto {
  @IsIn(CRM_STATUS_CHOICES)
  status!: CrmDealStatusChoice;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'The reason can be at most 500 characters.' })
  reason?: string;
}

/** ?cursor=: where the next page of a deal's history starts (the previous page's nextCursor). */
export const DEAL_HISTORY_FILTERS = ['payments', 'updates'] as const;
export type DealHistoryFilter = (typeof DEAL_HISTORY_FILTERS)[number];

export class DealHistoryQuery {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  cursor?: string;

  /** Only payments (recorded, voided) or only updates (remarks); all entries when absent. */
  @IsOptional()
  @IsIn(DEAL_HISTORY_FILTERS)
  filter?: DealHistoryFilter;
}
