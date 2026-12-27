import type { StatementSync } from 'node:sqlite';

import type { TaxFactor, Unit } from '@pos-saas/money';

import type { ModifierGroup, ModifierOption, RecipeIngredient } from '../../shared/composition';
import type { ProductPackaging } from '../../shared/packaging';
import type { CatalogProduct } from '../../shared/pos-api';
import type { LocalStore } from './local-store';

const PRODUCT_COLUMNS = `
  product.id, product.name, product.base_unit, product.unit_price_e4, product.tax_factor, product.tax_rate_bp,
  product.stock_tracking, product.age_restricted, product.prescription, product.sellable,
  EXISTS (SELECT 1 FROM product_recipe_item r WHERE r.tenant_id = product.tenant_id AND r.product_id = product.id) AS has_recipe,
  EXISTS (SELECT 1 FROM product_modifier_group g WHERE g.tenant_id = product.tenant_id AND g.product_id = product.id) AS has_modifiers`;

/** A word needs a letter or a digit, because the search index ignores everything else. */
const SEARCHABLE_WORD = /[\p{L}\p{N}]/u;

interface ProductRow {
  readonly id: string;
  readonly name: string;
  readonly base_unit: Unit;
  readonly unit_price_e4: number;
  readonly tax_factor: TaxFactor;
  readonly tax_rate_bp: number;
  readonly stock_tracking: 'none' | 'lot' | 'serial';
  readonly age_restricted: number;
  readonly prescription: 'none' | 'required' | 'retained';
  readonly sellable: number;
  readonly has_recipe: number;
  readonly has_modifiers: number;
}

/** How a lookup treats the products that were given up. */
export interface LookupOptions {
  /** Also finds the products with `is_active = 0`. The sale never asks for them. */
  readonly includeInactive?: boolean;
  /**
   * Leaves out the ingredients that are never rung up (F4-13, ADR 0152). Only the sale screen asks for it: inventory,
   * purchases and receiving still find them.
   */
  readonly forSale?: boolean;
}

/**
 * Looks up the products of one business in the local database. Both lookups run on prepared statements, because
 * they run in the main process and a slow one would freeze the window (ADR 0021).
 */
export class ProductCatalog {
  readonly #tenantId: string;
  readonly #findById: StatementSync;
  readonly #findByCode: StatementSync;
  readonly #searchByName: StatementSync;
  readonly #findByIdAny: StatementSync;
  readonly #findByCodeAny: StatementSync;
  readonly #searchByNameAny: StatementSync;
  readonly #updatePrice: StatementSync;
  readonly #idsThatHadCode: StatementSync;
  readonly #packagingsOf: StatementSync;
  readonly #packagingByCode: StatementSync;
  readonly #recipeOf: StatementSync;
  readonly #groupsOf: StatementSync;
  readonly #optionsOf: StatementSync;
  readonly #optionIngredientsOf: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business whose products this catalog sees
   */
  constructor(store: LocalStore, tenantId: string) {
    this.#tenantId = tenantId;
    // A product that was given up (is_active = 0) is not sold or found by the sale screen, but the product screens still see it.
    const byId = `SELECT ${PRODUCT_COLUMNS} FROM product WHERE product.tenant_id = ? AND product.id = ?`;
    const byCode = `
      SELECT ${PRODUCT_COLUMNS}
      FROM product_barcode
      JOIN product ON product.id = product_barcode.product_id AND product.tenant_id = product_barcode.tenant_id
      WHERE product_barcode.tenant_id = ? AND product_barcode.code = ?
    `;
    const byName = `
      SELECT ${PRODUCT_COLUMNS}
      FROM product_search
      JOIN product ON product.local_rowid = product_search.rowid
      WHERE product_search MATCH ? AND product.tenant_id = ?
    `;
    const nameOrder = 'ORDER BY product_search.rank, product.name LIMIT ?';
    this.#findById = store.prepare(`${byId} AND product.is_active = 1`);
    this.#findByIdAny = store.prepare(byId);
    this.#findByCode = store.prepare(`${byCode} AND product.is_active = 1`);
    this.#findByCodeAny = store.prepare(byCode);
    this.#searchByName = store.prepare(`${byName} AND product.is_active = 1 ${nameOrder}`);
    this.#searchByNameAny = store.prepare(`${byName} ${nameOrder}`);
    // The product that has the code now, and every product that released it when it was given up (ADR 0084).
    this.#idsThatHadCode = store.prepare(`
      SELECT product_id FROM product_barcode WHERE tenant_id = ?1 AND code = ?2
      UNION
      SELECT product_id FROM product_code_history WHERE tenant_id = ?1 AND code = ?2
    `);
    this.#packagingsOf = store.prepare(`
      SELECT ${PACKAGING_COLUMNS} FROM product_packaging WHERE tenant_id = ? AND product_id = ? ORDER BY units_milli, name
    `);
    // Since E1-85 several packagings of one product may share a code, smallest first like the picker shows them.
    this.#packagingByCode = store.prepare(`SELECT ${PACKAGING_COLUMNS} FROM product_packaging WHERE tenant_id = ? AND barcode = ? ORDER BY units_milli, name`);
    this.#recipeOf = store.prepare(`
      SELECT ingredient_id, unit, quantity_milli FROM product_recipe_item WHERE tenant_id = ? AND product_id = ? ORDER BY position
    `);
    this.#groupsOf = store.prepare(`
      SELECT id, name, min_selections, max_selections FROM product_modifier_group WHERE tenant_id = ? AND product_id = ? ORDER BY position
    `);
    this.#optionsOf = store.prepare(`
      SELECT o.group_id, o.id, o.name, o.price_cents FROM product_modifier_option o
      JOIN product_modifier_group g ON g.id = o.group_id
      WHERE g.tenant_id = ? AND g.product_id = ? ORDER BY o.position
    `);
    this.#optionIngredientsOf = store.prepare(`
      SELECT i.option_id, i.ingredient_id, i.unit, i.quantity_milli FROM product_modifier_option_ingredient i
      JOIN product_modifier_option o ON o.id = i.option_id
      JOIN product_modifier_group g ON g.id = o.group_id
      WHERE g.tenant_id = ? AND g.product_id = ? ORDER BY i.position
    `);
    this.#updatePrice = store.prepare('UPDATE product SET unit_price_e4 = ? WHERE tenant_id = ? AND id = ? AND unit_price_e4 = ?');
  }

  /**
   * Replaces the price of a product, but only if it still has the price the caller saw, so two changes never overwrite each
   * other without anyone noticing. It does not open a transaction: the caller writes the audit entry and the operation to
   * send in the same one.
   *
   * @param id the UUIDv7 of the product
   * @param expectedUnitPriceE4 the price the caller believes the product has
   * @param newUnitPriceE4 the new price with VAT included, in ten-thousandths of a peso
   * @returns true if the product had that price and now has the new one
   */
  replaceUnitPrice(id: string, expectedUnitPriceE4: number, newUnitPriceE4: number): boolean {
    return Number(this.#updatePrice.run(newUnitPriceE4, this.#tenantId, id, expectedUnitPriceE4).changes) === 1;
  }

  /**
   * Finds a product by its id, to price a sale with the catalog instead of with what the screen says.
   *
   * @param id the UUIDv7 of the product
   * @param options `includeInactive` also finds a product that was given up, for the product screens
   * @returns the product, or null if this business has no product with that id, or it was given up and the options do not ask for it
   */
  findById(id: string, options: LookupOptions = {}): CatalogProduct | null {
    const statement = options.includeInactive === true ? this.#findByIdAny : this.#findById;
    const row = statement.get(this.#tenantId, id) as unknown as ProductRow | undefined;
    if (row === undefined || !sellableEnough(row, options)) {
      return null;
    }
    return this.#withComposition(row, this.#withPackagings(toCatalogProduct(row)));
  }

  /**
   * Lists the packagings of a product (E1-71).
   *
   * @param productId the UUIDv7 of the product
   * @returns its packagings, smallest first, or an empty list
   */
  packagingsOf(productId: string): ProductPackaging[] {
    return (this.#packagingsOf.all(this.#tenantId, productId) as unknown as PackagingRow[]).map(toPackaging);
  }

  /**
   * Finds the packaging that has exactly this barcode (E1-71).
   *
   * @param code the barcode. Spaces around it are ignored.
   * @returns the packaging, or null if none has it
   */
  packagingByCode(code: string): ProductPackaging | null {
    return this.packagingsByCode(code)[0] ?? null;
  }

  /**
   * Finds every packaging that has exactly this barcode (E1-85). They all belong to one product: a code never crosses
   * products, but a product may give the same code to several of its presentations.
   *
   * @param code the barcode. Spaces around it are ignored.
   * @returns the packagings, smallest first, or an empty list
   */
  packagingsByCode(code: string): ProductPackaging[] {
    return (this.#packagingByCode.all(this.#tenantId, code.trim()) as unknown as PackagingRow[]).map(toPackaging);
  }

  /** A product with its packagings, which only carries the field when it has some. */
  /** Adds the recipe and the groups of options of a product of the ice-cream shop; nothing for any other (ADR 0152). */
  #withComposition(row: ProductRow, product: CatalogProduct): CatalogProduct {
    const recipe =
      row.has_recipe === 1
        ? (this.#recipeOf.all(this.#tenantId, row.id) as unknown as IngredientRow[]).map(toIngredient)
        : [];
    if (row.has_modifiers !== 1) {
      return recipe.length === 0 ? product : { ...product, recipe };
    }
    const ingredients = new Map<string, RecipeIngredient[]>();
    for (const ingredient of this.#optionIngredientsOf.all(this.#tenantId, row.id) as unknown as (IngredientRow & { option_id: string })[]) {
      ingredients.set(ingredient.option_id, [...(ingredients.get(ingredient.option_id) ?? []), toIngredient(ingredient)]);
    }
    const options = new Map<string, ModifierOption[]>();
    for (const option of this.#optionsOf.all(this.#tenantId, row.id) as unknown as OptionRow[]) {
      const value: ModifierOption = { id: option.id, name: option.name, priceCents: option.price_cents, ingredients: ingredients.get(option.id) ?? [] };
      options.set(option.group_id, [...(options.get(option.group_id) ?? []), value]);
    }
    const modifierGroups = (this.#groupsOf.all(this.#tenantId, row.id) as unknown as GroupRow[]).map(
      (group): ModifierGroup => ({
        id: group.id,
        name: group.name,
        minSelections: group.min_selections,
        maxSelections: group.max_selections,
        options: options.get(group.id) ?? [],
      }),
    );
    return { ...product, ...(recipe.length === 0 ? {} : { recipe }), modifierGroups };
  }

  #withPackagings(product: CatalogProduct): CatalogProduct {
    const packagings = this.packagingsOf(product.id);
    return packagings.length === 0 ? product : { ...product, packagings };
  }

  /**
   * Finds the product that has exactly this barcode.
   *
   * @param code the barcode. Spaces around it are ignored.
   * @param options `includeInactive` also finds a product that was given up, for the product screens
   * @returns the product, or null if no product of this business has that code. The code of a packaging finds its product,
   * with `scannedPackagingId` set.
   */
  findByCode(code: string, options: LookupOptions = {}): CatalogProduct | null {
    const statement = options.includeInactive === true ? this.#findByCodeAny : this.#findByCode;
    const row = statement.get(this.#tenantId, code.trim()) as unknown as ProductRow | undefined;
    const packagings = this.packagingsByCode(code);
    if (row !== undefined && sellableEnough(row, options)) {
      const product = this.#withComposition(row, this.#withPackagings(toCatalogProduct(row)));
      const sharing = packagings.filter((packaging) => packaging.productId === product.id);
      // A packaging with the product's own code makes the scan ask which one, the base unit first (E1-85).
      return sharing.length === 0 ? product : { ...product, scannedChoices: { includesBase: true, packagingIds: sharing.map(({ id }) => id) } };
    }
    const first = packagings[0];
    const product = first === undefined ? null : this.findById(first.productId, options);
    if (product === null || first === undefined) {
      return null;
    }
    const ofProduct = packagings.filter((packaging) => packaging.productId === product.id);
    // The code of a single package adds the package itself, without asking which one (E1-71).
    return ofProduct.length === 1
      ? { ...product, scannedPackagingId: first.id }
      : { ...product, scannedChoices: { includesBase: false, packagingIds: ofProduct.map(({ id }) => id) } };
  }

  /**
   * Lists every product that has or ever had a barcode: the one that uses it now and the ones that released it when they
   * were given up, so a code still finds the sales of a product that no longer has it.
   *
   * @param code the barcode. Spaces around it are ignored.
   * @returns the UUIDv7 of each product, in no particular order, or an empty list if no product ever had the code
   */
  productIdsThatHadCode(code: string): string[] {
    const rows = this.#idsThatHadCode.all(this.#tenantId, code.trim()) as unknown as { product_id: string }[];
    return rows.map((row) => row.product_id);
  }

  /**
   * Finds products whose names contain words that start with each word of the text.
   *
   * @param text what the cashier typed
   * @param limit the most products to return
   * @param options `includeInactive` also lists the products that were given up, for the product screens
   * @returns the best matches first, or an empty list if the text has nothing to search for
   */
  search(text: string, limit: number, options: LookupOptions = {}): CatalogProduct[] {
    const query = toPrefixQuery(text);
    if (query === null) {
      return [];
    }
    const statement = options.includeInactive === true ? this.#searchByNameAny : this.#searchByName;
    const rows = statement.all(query, this.#tenantId, limit) as unknown as ProductRow[];
    return rows.filter((row) => sellableEnough(row, options)).map((row) => this.#withComposition(row, this.#withPackagings(toCatalogProduct(row))));
  }
}

/**
 * Turns typed text into an FTS5 query. Quoting each word keeps what the cashier types from being read as FTS5
 * syntax: `1/2"` or `AND` are only text to look for.
 */
export function toPrefixQuery(text: string): string | null {
  const words = text.split(/\s+/u).filter((word) => SEARCHABLE_WORD.test(word));
  if (words.length === 0) {
    return null;
  }
  return words.map((word) => `"${word.replaceAll('"', '""')}"*`).join(' ');
}

const PACKAGING_COLUMNS = 'id, product_id, name, units_milli, barcode, package_price_cents';

interface PackagingRow {
  readonly id: string;
  readonly product_id: string;
  readonly name: string;
  readonly units_milli: number;
  readonly barcode: string | null;
  readonly package_price_cents: number | null;
}

function toPackaging(row: PackagingRow): ProductPackaging {
  return {
    id: row.id,
    productId: row.product_id,
    name: row.name,
    unitsMilli: row.units_milli,
    barcode: row.barcode,
    packagePriceCents: row.package_price_cents,
  };
}

/** Whether a lookup may return the product: an ingredient never rung up is left out of the sale screen only. */
function sellableEnough(row: ProductRow, options: LookupOptions): boolean {
  return options.forSale !== true || row.sellable === 1;
}

interface IngredientRow {
  readonly ingredient_id: string;
  readonly unit: Unit;
  readonly quantity_milli: number;
}

interface OptionRow {
  readonly group_id: string;
  readonly id: string;
  readonly name: string;
  readonly price_cents: number;
}

interface GroupRow {
  readonly id: string;
  readonly name: string;
  readonly min_selections: number;
  readonly max_selections: number;
}

function toIngredient(row: IngredientRow): RecipeIngredient {
  return { ingredientId: row.ingredient_id, unit: row.unit, quantityMilli: row.quantity_milli };
}

function toCatalogProduct(row: ProductRow): CatalogProduct {
  return {
    id: row.id,
    name: row.name,
    unit: row.base_unit,
    unitPriceE4: row.unit_price_e4,
    taxRate: { factor: row.tax_factor, rateBp: row.tax_rate_bp },
    // Only a controlled product carries its flags, so every other product reads exactly as before (ADR 0148).
    ...(row.stock_tracking === 'none' ? {} : { tracking: row.stock_tracking }),
    ...(row.age_restricted === 1 ? { ageRestricted: true } : {}),
    // Only a product that asks for the prescription carries it (F4-21, ADR 0157).
    ...(row.prescription === 'none' ? {} : { prescription: row.prescription }),
  };
}
