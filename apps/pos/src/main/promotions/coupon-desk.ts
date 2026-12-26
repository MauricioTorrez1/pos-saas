import type { StatementSync } from 'node:sqlite';

import type { ClaimCouponRequest, ClaimCouponResult, CouponRefusal, HeldCoupon } from '../../shared/pos-api';
import {
  BUSINESS_TIME_ZONE,
  couponPromotionRule,
  isCouponInForce,
  isOfflineEligible,
  normalizeCouponCode,
  parseCoupon,
  parsePromotionRule,
  type CouponDefinition,
  type PromotionRuleRecord,
} from '../../shared/promotions';
import type { SaleCouponToSave } from '../checkout/sale-recorder';
import type { LocalStore } from '../local-store/local-store';
import { uuidV7 } from '../uuid-v7';
import { CouponUnreachableError, type CouponClaim, type CouponClient } from './coupon-client';
import { readStoredPromotionRules } from './promotion-rule-store';

/** How long a coupon validated online may be accepted without internet (ADR 0153). */
export const OFFLINE_VALIDITY_MS = 7 * 24 * 60 * 60 * 1000;

const CODE = /^[A-Z0-9][A-Z0-9-]{2,23}$/;

/** What the cashier reads when a coupon cannot be used. */
export const COUPON_REFUSAL_MESSAGES: Readonly<Record<CouponRefusal, string>> = {
  invalid_code: 'Ese código no es de un cupón: tiene de 3 a 24 letras, números o guiones.',
  coupon_not_found: 'No existe un cupón con ese código.',
  coupon_inactive: 'Ese cupón está pausado.',
  coupon_not_started: 'Ese cupón todavía no está vigente.',
  coupon_expired: 'Ese cupón ya venció.',
  coupon_exhausted: 'Ese cupón ya se usó todas las veces que permite.',
  coupon_buyer_limit: 'Este cliente ya usó ese cupón todas las veces que permite.',
  coupon_customer_required: 'Ese cupón tiene límite por cliente: primero elige al cliente de la venta.',
  coupon_rule_unavailable: 'La promoción de ese cupón ya no está disponible.',
  offline_single_use: 'Sin internet no se puede usar un cupón de un solo uso. Cobra sin cupón o espera a que vuelva la conexión.',
  offline_unavailable: 'Sin internet no se puede validar ese cupón. Cobra sin cupón o espera a que vuelva la conexión.',
};

const CORE_REFUSALS = new Set<string>([
  'coupon_not_found',
  'coupon_inactive',
  'coupon_not_started',
  'coupon_expired',
  'coupon_exhausted',
  'coupon_buyer_limit',
  'coupon_customer_required',
  'coupon_rule_unavailable',
]);

/** What a sale needs from the coupon it carries: what to save, and what to add to its promotions. */
export interface SaleCouponUse {
  readonly coupon: SaleCouponToSave;
  readonly rules: readonly PromotionRuleRecord[];
  readonly unlockedRuleIds: readonly string[];
}

interface CacheRow {
  coupon_id: string;
  revision: number;
  definition: string;
  validated_at: string;
}

/**
 * Holds the coupons of the sales on the screen (F3-15, ADR 0153). With internet the core sets a use aside, which makes
 * the limits hold across every register. Without it, only a coupon of many uses without limits that the core validated
 * in the last seven days is accepted, with the rule it adds; a coupon of one use is refused with a message that says so.
 * Selling never waits on it: a refused coupon leaves the sale as it was.
 */
export class CouponDesk {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #client: () => CouponClient | null;
  readonly #now: () => Date;
  readonly #held = new Map<string, SaleCouponUse & { readonly held: HeldCoupon }>();
  readonly #findCached: StatementSync;
  readonly #saveCached: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business of this register
   * @param client how to reach the core, or null while the register is not connected
   * @param now the clock; only tests pass one
   */
  constructor(store: LocalStore, tenantId: string, client: () => CouponClient | null, now: () => Date = () => new Date()) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#client = client;
    this.#now = now;
    this.#findCached = store.prepare('SELECT coupon_id, revision, definition, validated_at FROM coupon_cache WHERE tenant_id = ? AND code = ?');
    this.#saveCached = store.prepare(
      `INSERT INTO coupon_cache (tenant_id, code, coupon_id, revision, definition, validated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, code) DO UPDATE SET coupon_id = excluded.coupon_id, revision = excluded.revision,
         definition = excluded.definition, validated_at = excluded.validated_at`,
    );
  }

  /**
   * Holds a coupon for the sale on the screen: online when the core answers, from the copy of this register otherwise.
   *
   * @param request the code as the customer said it, and the customer of the sale
   * @returns `held` with what it adds to the sale, or `refused` with why and the message for the cashier
   */
  async claim(request: ClaimCouponRequest): Promise<ClaimCouponResult> {
    const code = normalizeCouponCode(request.code);
    if (!CODE.test(code)) {
      return refused('invalid_code');
    }
    const client = this.#client();
    if (client !== null) {
      const redemptionId = uuidV7();
      try {
        const answer = await client.claim({ redemptionId, code, ...(request.customerId === undefined ? {} : { customerId: request.customerId }) });
        if (answer.status === 'refused') {
          return refused(CORE_REFUSALS.has(answer.code) ? (answer.code as CouponRefusal) : 'coupon_not_found');
        }
        return this.#holdOnline(code, answer.claim);
      } catch (error) {
        if (!(error instanceof CouponUnreachableError)) {
          throw error;
        }
      }
    }
    return this.#holdOffline(code);
  }

  /**
   * Gives back a coupon the sale no longer uses. The core frees its use; a use it never set aside changes nothing.
   *
   * @param redemptionId the use
   */
  async release(redemptionId: string): Promise<void> {
    const entry = this.#held.get(redemptionId);
    this.#held.delete(redemptionId);
    if (entry === undefined || entry.held.offline) {
      return;
    }
    try {
      await this.#client()?.release(redemptionId);
    } catch (error) {
      // The core frees it on its own when the claim expires, so the cashier is never stopped by this.
      console.warn('A coupon could not be given back; the core frees it when it expires', error);
    }
  }

  /**
   * Reads a coupon this register holds, for the sale that uses it.
   *
   * @param redemptionId the use
   * @returns what the sale saves and adds to its promotions, or null when it is not held
   */
  use(redemptionId: string): SaleCouponUse | null {
    const entry = this.#held.get(redemptionId);
    return entry === undefined ? null : { coupon: entry.coupon, rules: entry.rules, unlockedRuleIds: entry.unlockedRuleIds };
  }

  #holdOnline(code: string, claim: CouponClaim): ClaimCouponResult {
    // Every coupon the core validated is kept, so offline the cashier is told why a coupon of one use cannot be used.
    this.#saveCached.run(this.#tenantId, code, claim.couponId, claim.couponRevision, JSON.stringify(claim.definition), this.#now().toISOString());
    return this.#hold(claim.redemptionId, claim.couponId, claim.couponRevision, claim.definition, claim.rules, claim.unlockedRuleIds, false);
  }

  #holdOffline(code: string): ClaimCouponResult {
    const row = this.#findCached.get(this.#tenantId, code) as unknown as CacheRow | undefined;
    if (row === undefined) {
      return refused('offline_unavailable');
    }
    let definition: CouponDefinition;
    try {
      definition = parseCoupon(JSON.parse(row.definition));
    } catch {
      return refused('offline_unavailable');
    }
    if (definition.usage === 'single_use') {
      return refused('offline_single_use');
    }
    const now = this.#now();
    const fresh = now.getTime() - Date.parse(row.validated_at) <= OFFLINE_VALIDITY_MS;
    if (!isOfflineEligible(definition) || !fresh || !isCouponInForce(definition, businessDateOf(now))) {
      return refused('offline_unavailable');
    }
    const synthetic = couponPromotionRule(row.coupon_id, definition);
    if (synthetic !== null) {
      return this.#hold(uuidV7(), row.coupon_id, row.revision, definition, [{ ...synthetic, revision: row.revision }], [], true);
    }
    const ruleId = definition.benefit.kind === 'rule' ? definition.benefit.ruleId : null;
    if (ruleId === null || !this.#keepsCouponOnlyRule(ruleId)) {
      return refused('offline_unavailable');
    }
    return this.#hold(uuidV7(), row.coupon_id, row.revision, definition, [], [ruleId], true);
  }

  /** The rule a coupon unlocks must be one this register keeps, of version 3 and marked `couponOnly`. */
  #keepsCouponOnlyRule(ruleId: string): boolean {
    const rule = readStoredPromotionRules(this.#store, this.#tenantId).find((candidate) => candidate.id === ruleId);
    try {
      return rule !== undefined && parsePromotionRule(rule.definition).couponOnly === true;
    } catch {
      return false;
    }
  }

  #hold(
    redemptionId: string,
    couponId: string,
    couponRevision: number,
    definition: CouponDefinition,
    rules: readonly PromotionRuleRecord[],
    unlockedRuleIds: readonly string[],
    offline: boolean,
  ): ClaimCouponResult {
    const held: HeldCoupon = { redemptionId, code: definition.code, name: definition.name, rules, unlockedRuleIds, offline };
    this.#held.set(redemptionId, {
      held,
      coupon: { redemptionId, couponId, code: definition.code, couponRevision, offline },
      rules,
      unlockedRuleIds,
    });
    return { status: 'held', coupon: held };
  }
}

function refused(reason: CouponRefusal): ClaimCouponResult {
  return { status: 'refused', reason, message: COUPON_REFUSAL_MESSAGES[reason] };
}

/** The day of the business, `YYYY-MM-DD`, at a moment. */
function businessDateOf(moment: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(moment);
}
