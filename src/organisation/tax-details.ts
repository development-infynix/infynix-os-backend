import { BadRequestException } from '@nestjs/common';
import { gstinProblem, INDIAN_STATES } from './organisation.rules.js';

export interface TaxDetails {
  gstin: string | null;
  stateCode: string | null;
}

/**
 * A customer's GSTIN and state, checked together. A missing field keeps the
 * current value; blank clears it. A GSTIN starts with its state's code, so it
 * fills in a state that wasn't given.
 */
export function taxDetails(
  input: { gstin?: string; stateCode?: string },
  current: TaxDetails = { gstin: null, stateCode: null },
): TaxDetails {
  const gstin = input.gstin === undefined ? current.gstin : input.gstin.trim().toUpperCase() || null;
  let stateCode = input.stateCode === undefined ? current.stateCode : input.stateCode || null;
  if (gstin && (!stateCode || (input.stateCode === undefined && gstin !== current.gstin))) stateCode = gstin.slice(0, 2);
  if (stateCode && !INDIAN_STATES[stateCode]) {
    throw new BadRequestException(gstin ? 'A GSTIN is 15 characters, like 32ABCDE1234F1Z5.' : 'Choose a state from the list.');
  }
  const problem = gstin && gstinProblem(gstin, stateCode!);
  if (problem) throw new BadRequestException(problem);
  return { gstin, stateCode };
}
