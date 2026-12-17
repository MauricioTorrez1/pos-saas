import type { StatementSync } from 'node:sqlite';

import type { TaxFactor, Unit } from '@pos-saas/money';

import {
  MAX_LINK_CANDIDATES,
  type ApplyLinksResult,
  type DismissLinkRequest,
  type LinkCandidate,
  type LinkDecision,
  type LinkReviewNotice,
} from '../../shared/catalog-link-review';
import type { CatalogItem } from '../../shared/supplier-catalog';
import type { LocalStore } from '../local-store/local-store';
import type { ProductService } from '../products/product-service';
import type { SupplierCatalogService } from './supplier-catalog-service';

/** The row of `register_setting` that remembers the review was offered after the upgrade. */
export const LINK_REVIEW_OFFERED_SETTING = 'catalog_link_review_offered_at';

/** A pair of a product for sale and a free item of a list with one of its codes. */
interface MatchRow {
  readonly product_id: string;
  readonly item_id: string;
  readonly code: string;
}

interface ProductRow {
  readonly name: string;
  readonly base_unit: Unit;
  readonly tax_factor: TaxFactor;
  readonly tax_rate_bp: number;
  readonly current_cost_e6: number | null;
}

/**
 * Finds the products for sale whose codes are in a supplier's list without being linked to it, and links the ones the
 * owner approves (E1-79, ADR 0113). Only exact codes: a barcode or internal code of the product against the supplier code
 * (without caring about capitals) or the barcode of the item. The names that look alike are the business of E1-63.
 */
export class CatalogLinkReviewService {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #catalog: Pick<SupplierCatalogService, 'offerableItem'>;
  readonly #products: Pick<ProductService, 'linkToCatalogItem'>;
  readonly #matches: StatementSync;
  readonly #productOf: StatementSync;
  readonly #suppliersOf: StatementSync;
  readonly #dismiss: StatementSync;
  readonly #readSetting: StatementSync;
  readonly #writeSetting: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param catalog reads an item while it can still be linked
   * @param products writes each link with the cost of the product
   */
  constructor(store: LocalStore, tenantId: string, catalog: Pick<SupplierCatalogService, 'offerableItem'>, products: Pick<ProductService, 'linkToCatalogItem'>) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#catalog = catalog;
    this.#products = products;
    // An item is free while no product for sale has it, as E1-66 offers it: one of a given-up product is free again. The
    // supplier code and the barcode are matched apart: with an OR, SQLite looks the code up in the binary key of
    // product_barcode and loses the comparison without capitals of the supplier code.
    this.#matches = store.prepare(`
      WITH matched (product_id, item_id, code) AS (
        SELECT code.product_id, item.id, code.code FROM product_barcode AS code
        JOIN supplier_catalog_item AS item ON item.tenant_id = code.tenant_id AND item.supplier_code = code.code
        WHERE code.tenant_id = ?1
        UNION
        SELECT code.product_id, item.id, code.code FROM product_barcode AS code
        JOIN supplier_catalog_item AS item ON item.tenant_id = code.tenant_id AND item.barcode = code.code
        WHERE code.tenant_id = ?1
      )
      SELECT matched.product_id, matched.item_id, matched.code
      FROM matched
      JOIN product ON product.id = matched.product_id AND product.is_active = 1
      JOIN supplier_catalog_item AS item ON item.id = matched.item_id
      JOIN supplier ON supplier.id = item.supplier_id AND supplier.is_active = 1
      LEFT JOIN product AS holder ON holder.id = item.product_id
      WHERE (item.product_id IS NULL OR holder.is_active = 0)
        AND NOT EXISTS (
          SELECT 1 FROM supplier_catalog_link_dismissal AS dismissal
          WHERE dismissal.tenant_id = ?1 AND dismissal.product_id = product.id
            AND dismissal.supplier_id = item.supplier_id AND dismissal.supplier_code = item.supplier_code
        )
      ORDER BY product.name COLLATE NOCASE, product.id, supplier.name COLLATE NOCASE, item.description COLLATE NOCASE
    `);
    this.#productOf = store.prepare(`
      SELECT product.name, product.base_unit, product.tax_factor, product.tax_rate_bp,
        coalesce(product.unit_cost_e6, (
          SELECT movement.unit_cost_e6 FROM stock_movement AS movement
          WHERE movement.tenant_id = product.tenant_id AND movement.product_id = product.id AND movement.unit_cost_e6 IS NOT NULL
          ORDER BY movement.rowid DESC LIMIT 1
        )) AS current_cost_e6
      FROM product WHERE tenant_id = ? AND id = ?
    `);
    // A supplier the product already has: an item of its list tied to it, or a code typed in the supplier screen (E1-44).
    this.#suppliersOf = store.prepare(`
      SELECT supplier.name FROM supplier
      WHERE supplier.tenant_id = ?1 AND supplier.is_active = 1 AND (
        EXISTS (SELECT 1 FROM supplier_catalog_item AS item WHERE item.tenant_id = ?1 AND item.supplier_id = supplier.id AND item.product_id = ?2)
        OR EXISTS (SELECT 1 FROM supplier_product_code AS code WHERE code.tenant_id = ?1 AND code.supplier_id = supplier.id AND code.product_id = ?2)
      )
      ORDER BY supplier.name COLLATE NOCASE
    `);
    this.#dismiss = store.prepare(`
      INSERT INTO supplier_catalog_link_dismissal (tenant_id, product_id, supplier_id, supplier_code, dismissed_by, dismissed_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING
    `);
    this.#readSetting = store.prepare('SELECT value FROM register_setting WHERE tenant_id = ? AND name = ?');
    this.#writeSetting = store.prepare(`
      INSERT INTO register_setting (tenant_id, name, value) VALUES (?, ?, ?)
      ON CONFLICT (tenant_id, name) DO UPDATE SET value = excluded.value
    `);
  }

  /**
   * Lists the products for sale that a list has by one of their codes and that are not linked to that item, with their
   * cost today and the suppliers they already have, so the owner sees what each link would change.
   *
   * @returns at most 500 products, by name, each with its free items by supplier
   */
  candidates(): LinkCandidate[] {
    const byProduct = new Map<string, { codes: Set<string>; itemIds: string[] }>();
    for (const row of this.#matches.all(this.#tenantId) as unknown as MatchRow[]) {
      const entry = byProduct.get(row.product_id) ?? (byProduct.size < MAX_LINK_CANDIDATES ? { codes: new Set<string>(), itemIds: [] } : undefined);
      if (entry === undefined) {
        break;
      }
      byProduct.set(row.product_id, entry);
      entry.codes.add(row.code);
      if (!entry.itemIds.includes(row.item_id)) {
        entry.itemIds.push(row.item_id);
      }
    }
    const candidates: LinkCandidate[] = [];
    for (const [productId, { codes, itemIds }] of byProduct) {
      const candidate = this.#candidateOf(productId, [...codes], itemIds);
      if (candidate !== null) {
        candidates.push(candidate);
      }
    }
    return candidates;
  }

  /**
   * Links what the owner approved, one transaction per product, so a link whose item or product changed since the screen
   * read it is left out without stopping the rest.
   *
   * @param decisions the links, each with the item chosen and whether its cost replaces the product's
   * @returns how many were linked, how many changed their cost, and how many could not be linked anymore
   */
  apply(decisions: readonly LinkDecision[]): ApplyLinksResult {
    let linkedCount = 0;
    let costChangedCount = 0;
    let goneCount = 0;
    for (const decision of decisions) {
      const result = this.#products.linkToCatalogItem(decision.productId, decision.itemId, decision.takeCost);
      if (result.status === 'linked') {
        linkedCount += 1;
        costChangedCount += result.costChanged ? 1 : 0;
      } else {
        goneCount += 1;
      }
    }
    return { status: 'applied', linkedCount, costChangedCount, goneCount };
  }

  /**
   * Remembers that the owner does not want these items linked to the product, by supplier and supplier code, so the next
   * list of the same supplier does not offer them again either. Nothing of the product changes, so it is not audited.
   *
   * @param request the product and the items it was offered
   * @param userId who said «No vincular»
   */
  dismiss({ productId, itemIds }: DismissLinkRequest, userId: string): void {
    const items = itemIds.map((itemId) => this.#catalog.offerableItem(itemId)).filter((item): item is CatalogItem => item !== null);
    const dismissedAt = new Date().toISOString();
    this.#store.transaction(() => {
      for (const item of items) {
        this.#dismiss.run(this.#tenantId, productId, item.supplierId, item.supplierCode, userId, dismissedAt);
      }
    });
  }

  /**
   * Says whether to offer the review once after the upgrade: how many products wait, or none once it was offered.
   *
   * @returns the count, zero when it was already offered or nothing waits
   */
  notice(): LinkReviewNotice {
    if (this.#readSetting.get(this.#tenantId, LINK_REVIEW_OFFERED_SETTING) !== undefined) {
      return { candidateCount: 0 };
    }
    return { candidateCount: this.candidates().length };
  }

  /** Remembers that the notice was shown, so the review is offered only once; afterwards it opens from «Proveedores». */
  markOffered(): void {
    this.#writeSetting.run(this.#tenantId, LINK_REVIEW_OFFERED_SETTING, new Date().toISOString());
  }

  #candidateOf(productId: string, matchedCodes: string[], itemIds: readonly string[]): LinkCandidate | null {
    const product = this.#productOf.get(this.#tenantId, productId) as unknown as ProductRow | undefined;
    const items = itemIds.map((itemId) => this.#catalog.offerableItem(itemId)).filter((item): item is CatalogItem => item !== null);
    if (product === undefined || items.length === 0) {
      return null;
    }
    const suppliers = this.#suppliersOf.all(this.#tenantId, productId) as unknown as { name: string }[];
    return {
      productId,
      productName: product.name,
      unit: product.base_unit,
      taxRate: { factor: product.tax_factor, rateBp: product.tax_rate_bp },
      currentCostE6: product.current_cost_e6,
      matchedCodes: matchedCodes.sort(),
      linkedSuppliers: suppliers.map((supplier) => supplier.name),
      items,
    };
  }
}
