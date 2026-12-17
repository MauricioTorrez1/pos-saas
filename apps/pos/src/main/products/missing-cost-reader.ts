import type { StatementSync } from 'node:sqlite';

import type { TaxFactor, Unit } from '@pos-saas/money';

import { MISC_PRODUCT_ID } from '../../shared/miscellaneous';
import { RECENT_SALES_DAYS, type CostSuggestion, type MissingCostProduct } from '../../shared/missing-costs';
import type { LocalStore } from '../local-store/local-store';
import { ITEM_SELECT, toCatalogItem, type ItemRow } from '../purchasing/supplier-catalog-service';

const DAY_MS = 86_400_000;

/** No cost typed by the owner and none in the ledger: the rule of «Sin costo» in the product panel (`ProductReader`). */
const WITHOUT_COST = `
  product.unit_cost_e6 IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM stock_movement AS costed
    WHERE costed.tenant_id = product.tenant_id AND costed.product_id = product.id AND costed.unit_cost_e6 IS NOT NULL
  )`;

interface MissingCostRow {
  readonly id: string;
  readonly name: string;
  readonly base_unit: Unit;
  readonly tax_factor: TaxFactor;
  readonly tax_rate_bp: number;
  readonly stock_milli: number;
  readonly recent_sale_count: number;
}

/**
 * Lists the active products that have no cost, for the walk-through that fills it (E1-76, ADR 0110). It only reads: the
 * cost is saved by `ProductService.update`, the same path as the product panel, so the audit log, the outbox and the
 * revision lock are the ones of F10.
 */
export class MissingCostReader {
  readonly #tenantId: string;
  readonly #products: StatementSync;
  readonly #linkedItems: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   */
  constructor(store: LocalStore, tenantId: string) {
    this.#tenantId = tenantId;
    this.#products = store.prepare(`
      SELECT product.id, product.name, product.base_unit, product.tax_factor, product.tax_rate_bp,
        (SELECT coalesce(sum(quantity_milli), 0) FROM stock_movement
         WHERE tenant_id = product.tenant_id AND product_id = product.id) AS stock_milli,
        (SELECT count(*) FROM stock_movement
         WHERE tenant_id = product.tenant_id AND product_id = product.id AND type = 'sale' AND occurred_at >= ?) AS recent_sale_count
      FROM product
      WHERE product.tenant_id = ? AND product.is_active = 1 AND product.id <> ? AND ${WITHOUT_COST}
      ORDER BY recent_sale_count DESC, stock_milli > 0 DESC, product.name COLLATE NOCASE, product.id
    `);
    this.#linkedItems = store.prepare(`
      ${ITEM_SELECT}
      WHERE item.tenant_id = ? AND item.product_id IS NOT NULL AND supplier.is_active = 1 AND product.is_active = 1 AND ${WITHOUT_COST}
    `);
  }

  /**
   * Lists the active products without cost, with the cheapest linked supplier price as a suggestion.
   *
   * @param now the moment the recent sales are counted back from
   * @returns the products sold lately first, then the ones with stock, then by name
   */
  list(now: Date = new Date()): MissingCostProduct[] {
    const since = new Date(now.getTime() - RECENT_SALES_DAYS * DAY_MS).toISOString();
    const rows = this.#products.all(since, this.#tenantId, MISC_PRODUCT_ID) as unknown as MissingCostRow[];
    const suggestions = this.#suggestions();
    return rows.map((row) => ({
      productId: row.id,
      name: row.name,
      unit: row.base_unit,
      taxRate: { factor: row.tax_factor, rateBp: row.tax_rate_bp },
      stockMilli: row.stock_milli,
      recentSaleCount: row.recent_sale_count,
      suggestion: suggestions.get(row.id) ?? null,
    }));
  }

  /** The cheapest base-unit cost of the price lists linked to each product without cost. */
  #suggestions(): Map<string, CostSuggestion> {
    const cheapest = new Map<string, CostSuggestion>();
    for (const row of this.#linkedItems.all(this.#tenantId) as unknown as ItemRow[]) {
      const item = toCatalogItem(row);
      const current = cheapest.get(row.product_id!);
      if (current === undefined || item.baseUnitCostE6 < current.costE6) {
        cheapest.set(row.product_id!, { supplierName: item.supplierName, supplierCode: item.supplierCode, costE6: item.baseUnitCostE6, listDate: item.listDate });
      }
    }
    return cheapest;
  }
}
