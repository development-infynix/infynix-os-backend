import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  PAYMENT_METHODS,
  type PaymentMethod,
  type PaymentRuleMethod,
} from '../../db/schema.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** Blank text becomes undefined, so an empty optional field is simply absent. */
const trimOrUndefined = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  return text ? text : undefined;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = { maxDecimalPlaces: 2 };
const MAX_AMOUNT = 9_999_999_999.99;

export const RULE_METHODS: readonly PaymentRuleMethod[] = ['any', ...PAYMENT_METHODS];

/** Payment actions: a pipeline's rule (docs/payments-module.md P1, P2). */
export class SavePaymentRuleDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120, { message: 'Enter what the payment is for (up to 120 characters).' })
  title: string;

  @Type(() => Number)
  @IsNumber(AMOUNT, { message: 'Enter the amount, with at most 2 decimals.' })
  @Min(0.01, { message: 'The amount must be more than 0.' })
  @Max(MAX_AMOUNT)
  amount: number;

  @IsIn(RULE_METHODS)
  method: PaymentRuleMethod;

  /** 1 = one-time; 2-60 = recurring. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60, { message: 'A rule has at most 60 cycles.' })
  cycleCount: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1, { message: 'A cycle is 1 to 365 days.' })
  @Max(365, { message: 'A cycle is 1 to 365 days.' })
  cycleDays: number = 30;

  @Matches(DATE, { message: 'Pick the start date.' })
  startDate: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

/**
 * Record a payment on a deal. Under a rule only the cycle (default: the first
 * unpaid one), the method when the rule takes any, a reference, the date and
 * remarks; with no rule, the free-form title, amount and method (P4).
 */
export class RecordPaymentDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  cycleNo?: number;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @Length(1, 120)
  title?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber(AMOUNT, { message: 'Enter the amount, with at most 2 decimals.' })
  @Min(0.01, { message: 'The amount must be more than 0.' })
  @Max(MAX_AMOUNT)
  amount?: number;

  @IsOptional()
  @IsIn(PAYMENT_METHODS)
  method?: PaymentMethod;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(100)
  reference?: string;

  @IsOptional()
  @Matches(DATE, { message: 'Pick the payment date.' })
  paidOn?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

export class VoidPaymentDto {
  @Transform(trim)
  @IsString()
  @Length(1, 500, { message: 'Enter why this payment is voided.' })
  reason: string;
}

export class ListPaymentsQuery {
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
  @IsUUID()
  pipelineId?: string;

  @IsOptional()
  @IsIn(PAYMENT_METHODS)
  method?: PaymentMethod;

  @IsOptional()
  @IsUUID()
  recordedBy?: string;

  @IsOptional()
  @Matches(DATE)
  from?: string;

  @IsOptional()
  @Matches(DATE)
  to?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export const RULE_LIST_FILTERS = ['all', 'active', 'archived', 'recurring', 'one_time'] as const;
export type RuleListFilter = (typeof RULE_LIST_FILTERS)[number];

/** Payments › Rules filter: all, in use, ended, recurring or one-time. */
export class ListRulesQuery {
  @IsOptional()
  @IsIn(RULE_LIST_FILTERS)
  status: RuleListFilter = 'all';
}

/** The filter lists' search box (pipelines, people). */
export class FilterSearchQuery {
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(100)
  q?: string;
}

/** A deal's payment cycles, 6 a page; without a page, the one holding the first unpaid cycle. */
export class DealPaymentsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  cyclePage?: number;
}

export class RuleHistoryQuery {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  cursor?: string;
}
