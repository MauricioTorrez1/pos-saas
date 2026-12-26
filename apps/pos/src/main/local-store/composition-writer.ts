import type { StatementSync } from 'node:sqlite';

import type { ModifierGroup, RecipeIngredient } from '../../shared/composition';
import type { LocalStore } from './local-store';

/** What the core says a product is made of (F4-13, F4-14, ADR 0152). */
export interface ProductCompositionState {
  readonly sellable: boolean;
  readonly recipe: readonly RecipeIngredient[];
  readonly modifierGroups: readonly ModifierGroup[];
}

/**
 * Writes the recipe and the modifiers of the products as the pull brings them. They are configuration: each pull of a
 * product replaces them whole, and a sale keeps its own copy of what it took, so replacing them never changes a sale.
 */
export class CompositionWriter {
  readonly #tenantId: string;
  readonly #setSellable: StatementSync;
  readonly #clearRecipe: StatementSync;
  readonly #clearGroups: StatementSync;
  readonly #insertRecipe: StatementSync;
  readonly #insertGroup: StatementSync;
  readonly #insertOption: StatementSync;
  readonly #insertOptionIngredient: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business of this register
   */
  constructor(store: LocalStore, tenantId: string) {
    this.#tenantId = tenantId;
    this.#setSellable = store.prepare('UPDATE product SET sellable = ? WHERE tenant_id = ? AND id = ?');
    this.#clearRecipe = store.prepare('DELETE FROM product_recipe_item WHERE tenant_id = ? AND product_id = ?');
    // The options and their ingredients go with their group (ON DELETE CASCADE).
    this.#clearGroups = store.prepare('DELETE FROM product_modifier_group WHERE tenant_id = ? AND product_id = ?');
    this.#insertRecipe = store.prepare(`
      INSERT INTO product_recipe_item (tenant_id, product_id, ingredient_id, position, unit, quantity_milli) VALUES (?, ?, ?, ?, ?, ?)
    `);
    this.#insertGroup = store.prepare(`
      INSERT INTO product_modifier_group (id, tenant_id, product_id, position, name, min_selections, max_selections)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertOption = store.prepare(`
      INSERT INTO product_modifier_option (id, tenant_id, group_id, position, name, price_cents) VALUES (?, ?, ?, ?, ?, ?)
    `);
    this.#insertOptionIngredient = store.prepare(`
      INSERT INTO product_modifier_option_ingredient (option_id, ingredient_id, tenant_id, position, unit, quantity_milli)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
  }

  /**
   * Replaces what a product is made of. Runs inside the transaction that applies the page of the pull.
   *
   * @param productId the product, already saved
   * @param state what the core sent
   */
  replace(productId: string, state: ProductCompositionState): void {
    this.#setSellable.run(state.sellable ? 1 : 0, this.#tenantId, productId);
    this.clear(productId);
    state.recipe.forEach((item, index) => {
      this.#insertRecipe.run(this.#tenantId, productId, item.ingredientId, index + 1, item.unit, item.quantityMilli);
    });
    state.modifierGroups.forEach((group, groupIndex) => {
      this.#insertGroup.run(group.id, this.#tenantId, productId, groupIndex + 1, group.name, group.minSelections, group.maxSelections);
      group.options.forEach((option, optionIndex) => {
        this.#insertOption.run(option.id, this.#tenantId, group.id, optionIndex + 1, option.name, option.priceCents);
        option.ingredients.forEach((item, index) => {
          this.#insertOptionIngredient.run(option.id, item.ingredientId, this.#tenantId, index + 1, item.unit, item.quantityMilli);
        });
      });
    });
  }

  /**
   * Removes the recipe and the groups of a product, such as one the core deleted.
   *
   * @param productId the product
   */
  clear(productId: string): void {
    this.#clearRecipe.run(this.#tenantId, productId);
    this.#clearGroups.run(this.#tenantId, productId);
  }
}
