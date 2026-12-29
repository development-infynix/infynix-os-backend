import { Policy } from '@nestjs/authorization';
import { AccessService } from '../access/access.service.js';
import type { Actor } from '../tenancy/tenancy.types.js';

/**
 * Who may use each part of the Payments API (docs/payments-module.md §3).
 * Owners always can. Deal and pipeline visibility are checked again by the
 * service (own deals only, pipeline access).
 */
@Policy()
export class PaymentPolicy {
  constructor(private readonly access: AccessService) {}

  /** The Payments page: ledger, totals, rules list. */
  use(a: Actor | null) {
    return this.has(a, 'payments');
  }

  /** A deal's Payments tab and a pipeline's rule: anyone in the Pipeline menu. */
  pipeline(a: Actor | null) {
    return this.has(a, 'crm');
  }

  /** Actions › Payment actions: set, change or archive a pipeline's rule. */
  rules(a: Actor | null) {
    return this.has(a, 'crm', 'crm.actions', 'crm.payment_rules');
  }

  /** Record a payment on a deal. */
  record(a: Actor | null) {
    return this.has(a, 'crm', 'payments', 'payments.record');
  }

  /** Void a payment recorded by mistake. */
  void(a: Actor | null) {
    return this.has(a, 'payments', 'payments.void');
  }

  private async has(a: Actor | null, ...keys: string[]): Promise<boolean> {
    if (!a) return false;
    if (a.user.role === 'owner') return true;
    const held = new Set(await this.access.keysFor(a.user));
    return keys.every((key) => held.has(key));
  }
}
