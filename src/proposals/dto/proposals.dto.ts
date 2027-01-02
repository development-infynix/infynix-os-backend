import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { PROPOSAL_KINDS, PROPOSAL_STATUSES, type ProposalKind, type ProposalStatus } from '../../db/schema.js';

const trimOrUndefined = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || undefined : value);

export const LIST_STATUSES = [...PROPOSAL_STATUSES, 'expired', 'archived'] as const;

export class CustomerSearchQuery {
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class ListProposalsQuery extends CustomerSearchQuery {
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
  pageSize: number = 25;

  @IsOptional()
  @IsIn(LIST_STATUSES)
  status?: (typeof LIST_STATUSES)[number];

  @IsOptional()
  @IsIn(PROPOSAL_KINDS)
  kind?: ProposalKind;
}

/** Exactly one of the three: a client, a company, or a deal (its customer is used). */
export class CreateProposalDto {
  @IsIn(PROPOSAL_KINDS)
  kind: ProposalKind;

  @IsOptional()
  @IsUUID()
  clientId?: string;

  @IsOptional()
  @IsUUID()
  companyId?: string;

  @IsOptional()
  @IsUUID()
  dealId?: string;
}

export class ProposalStatusDto {
  @IsIn(PROPOSAL_STATUSES)
  status: ProposalStatus;

  /** The revision on screen: what's sent or accepted is what the person saw. */
  @IsInt()
  @Min(1)
  revision: number;
}

export class ArchiveProposalDto {
  @IsBoolean()
  archived: boolean;
}

export class AssignProposalDto {
  @IsUUID()
  ownerId: string;
}
