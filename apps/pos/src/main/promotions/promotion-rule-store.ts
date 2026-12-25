import type { LocalStore } from '../local-store/local-store';
import type { StoredPromotionRule } from '../../shared/promotions';

/**
 * Reads the promotion rules this register keeps, as the core relayed them (F3-10, ADR 0141), ready for
 * `evaluatePromotions`. Nothing is filtered here: the evaluator skips paused, expired and unusable rules, so the
 * register and the core decide the same way.
 *
 * @param store the open local database
 * @param tenantId the business of this register
 * @returns every stored rule of the business, ordered by id
 */
export function readStoredPromotionRules(store: LocalStore, tenantId: string): StoredPromotionRule[] {
  const rows = store.prepare('SELECT id, definition FROM promotion_rule WHERE tenant_id = ? ORDER BY id').all(tenantId) as unknown as {
    id: string;
    definition: string;
  }[];
  return rows.map((row) => ({ id: row.id, definition: JSON.parse(row.definition) as unknown }));
}
