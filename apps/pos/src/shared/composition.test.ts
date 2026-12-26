import { describe, expect, it } from 'vitest';

import { isComposed, lineIngredientsOf, modifiersE4, returnedIngredientsOf, selectModifiers, type ModifierGroup } from './composition';

const FLOUR = '0194f000-0000-7000-8000-00000000f001';
const MILK = '0194f000-0000-7000-8000-00000000f002';
const NUTELLA_JAR = '0194f000-0000-7000-8000-00000000f003';
const NUTELLA = '0194f000-0000-7000-8000-00000000a001';
const CHAMOY = '0194f000-0000-7000-8000-00000000a002';
const SMALL = '0194f000-0000-7000-8000-00000000a003';
const LARGE = '0194f000-0000-7000-8000-00000000a004';

const TOPPINGS: ModifierGroup = {
  id: '0194f000-0000-7000-8000-00000000g001',
  name: 'Toppings',
  minSelections: 0,
  maxSelections: 2,
  options: [
    { id: NUTELLA, name: 'Nutella', priceCents: 1_500, ingredients: [{ ingredientId: NUTELLA_JAR, unit: 'kilogram', quantityMilli: 30 }] },
    { id: CHAMOY, name: 'Chamoy', priceCents: 0, ingredients: [] },
  ],
};
const SIZE: ModifierGroup = {
  id: '0194f000-0000-7000-8000-00000000g002',
  name: 'Tamaño',
  minSelections: 1,
  maxSelections: 1,
  options: [
    { id: SMALL, name: 'Chico', priceCents: 0, ingredients: [] },
    { id: LARGE, name: 'Grande', priceCents: 1_000, ingredients: [{ ingredientId: MILK, unit: 'liter', quantityMilli: 100 }] },
  ],
};

describe('selectModifiers (F4-14)', () => {
  it('keeps the order of the groups and options of the product, whatever order the cashier chose them in', () => {
    const result = selectModifiers([SIZE, TOPPINGS], [CHAMOY, NUTELLA, LARGE]);

    expect(result).toEqual({
      modifiers: [
        { optionId: LARGE, groupName: 'Tamaño', optionName: 'Grande', priceCents: 1_000 },
        { optionId: NUTELLA, groupName: 'Toppings', optionName: 'Nutella', priceCents: 1_500 },
        { optionId: CHAMOY, groupName: 'Toppings', optionName: 'Chamoy', priceCents: 0 },
      ],
    });
  });

  it('refuses a repeated option, one the product does not have, too few and too many', () => {
    expect(selectModifiers([TOPPINGS], [NUTELLA, NUTELLA])).toEqual({ problem: { kind: 'repeated_option', optionId: NUTELLA } });
    expect(selectModifiers([TOPPINGS], [SMALL])).toEqual({ problem: { kind: 'unknown_option', optionId: SMALL } });
    expect(selectModifiers([SIZE], [])).toEqual({ problem: { kind: 'too_few', groupName: 'Tamaño', minSelections: 1 } });
    expect(selectModifiers([SIZE], [SMALL, LARGE])).toEqual({ problem: { kind: 'too_many', groupName: 'Tamaño', maxSelections: 1 } });
  });

  it('accepts no options for a group that asks for none', () => {
    expect(selectModifiers([TOPPINGS], [])).toEqual({ modifiers: [] });
  });
});

describe('modifiersE4', () => {
  it('adds the prices of the options in the scale of a unit price', () => {
    expect(modifiersE4([{ optionId: NUTELLA, groupName: 'Toppings', optionName: 'Nutella', priceCents: 1_500 }])).toBe(150_000);
    expect(modifiersE4(undefined)).toBe(0);
  });
});

describe('lineIngredientsOf (F4-13)', () => {
  it('adds the recipe and the options per ingredient and multiplies them by the pieces of the line', () => {
    const recipe = [
      { ingredientId: FLOUR, unit: 'kilogram' as const, quantityMilli: 80 },
      { ingredientId: MILK, unit: 'liter' as const, quantityMilli: 150 },
    ];

    expect(lineIngredientsOf(recipe, [TOPPINGS.options[0]!, SIZE.options[1]!], 3_000)).toEqual([
      { productId: FLOUR, unit: 'kilogram', quantityMilli: 240 },
      { productId: MILK, unit: 'liter', quantityMilli: 750 },
      { productId: NUTELLA_JAR, unit: 'kilogram', quantityMilli: 90 },
    ]);
  });

  it('takes nothing for a product without recipe or options with ingredients', () => {
    expect(lineIngredientsOf([], [TOPPINGS.options[1]!], 1_000)).toEqual([]);
  });
});

describe('returnedIngredientsOf (F4-13)', () => {
  it('never gives back more than the line took over several partial returns', () => {
    const taken = [{ productId: FLOUR, unit: 'kilogram' as const, quantityMilli: 100 }];
    const first = returnedIngredientsOf(taken, 3_000, 0, 1_000);
    const second = returnedIngredientsOf(taken, 3_000, 1_000, 1_000);
    const third = returnedIngredientsOf(taken, 3_000, 2_000, 1_000);

    expect([first, second, third].map((items) => items[0]?.quantityMilli ?? 0)).toEqual([33, 33, 34]);
  });

  it('leaves out an ingredient whose share rounds to nothing', () => {
    expect(returnedIngredientsOf([{ productId: FLOUR, unit: 'kilogram', quantityMilli: 1 }], 3_000, 0, 1_000)).toEqual([]);
  });
});

describe('isComposed', () => {
  it('tells a product with a recipe or options from a plain one', () => {
    expect(isComposed({ recipe: [{}] })).toBe(true);
    expect(isComposed({ modifierGroups: [{}] })).toBe(true);
    expect(isComposed({ recipe: [], modifierGroups: [] })).toBe(false);
    expect(isComposed({})).toBe(false);
  });
});
