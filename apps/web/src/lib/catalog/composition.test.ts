import { describe, expect, it } from 'vitest';
import { centsText, draftFromComposition, milliText, requestFromDraft, type CompositionDraft, type CompositionView } from './composition';

const FLOUR = '0194f000-0000-7000-8000-00000000f001';
const JAR = '0194f000-0000-7000-8000-00000000f003';
const CUP = '0194f000-0000-7000-8000-00000000f004';

const VIEW: CompositionView = {
  productId: '0194f000-0000-7000-8000-00000000c002',
  sellable: true,
  recipe: [{ ingredientId: FLOUR, name: 'Harina', unit: 'kilogram', quantityMilli: 80 }],
  modifierGroups: [
    {
      id: '0194f000-0000-7000-8000-00000000b001',
      name: 'Toppings',
      minSelections: 0,
      maxSelections: 2,
      options: [{ id: '0194f000-0000-7000-8000-00000000a001', name: 'Nutella', priceCents: 1_500, ingredients: [{ ingredientId: JAR, name: 'Nutella 3 kg', unit: 'kilogram', quantityMilli: 30 }] }],
    },
  ],
};

describe('the composition editor (F4-13, F4-14)', () => {
  it('writes thousandths and cents as the owner reads them', () => {
    expect([milliText(80), milliText(1_500), milliText(2_000), milliText(125)]).toEqual(['0.08', '1.5', '2', '0.125']);
    expect([centsText(1_500), centsText(5), centsText(0)]).toEqual(['15.00', '0.05', '0.00']);
  });

  it('sends back exactly what it read', () => {
    const result = requestFromDraft(draftFromComposition(VIEW));

    expect(result).toEqual({
      ok: true,
      request: {
        sellable: true,
        recipe: [{ ingredientId: FLOUR, quantityMilli: 80 }],
        modifierGroups: [
          {
            id: VIEW.modifierGroups[0]!.id,
            name: 'Toppings',
            minSelections: 0,
            maxSelections: 2,
            options: [{ id: VIEW.modifierGroups[0]!.options[0]!.id, name: 'Nutella', priceCents: 1_500, ingredients: [{ ingredientId: JAR, quantityMilli: 30 }] }],
          },
        ],
      },
    });
  });

  it('reads what the owner typed without rounding: pesos to cents and decimals to thousandths', () => {
    const draft = draftFromComposition(VIEW);
    draft.recipe[0]!.quantity = '0.075';
    draft.groups[0]!.options[0]!.price = '$12.5';

    const result = requestFromDraft(draft);

    expect(result.ok && result.request.recipe[0]!.quantityMilli).toBe(75);
    expect(result.ok && result.request.modifierGroups[0]!.options[0]!.priceCents).toBe(1_250);
  });

  it('asks to fix a quantity, a piece cut in parts, a repeated ingredient, a group without name and an impossible minimum', () => {
    const base = (): CompositionDraft => draftFromComposition(VIEW);
    const withRecipe = (quantity: string, unit: 'kilogram' | 'piece' = 'kilogram'): CompositionDraft => ({ ...base(), recipe: [{ ingredientId: CUP, name: 'Vaso', unit, quantity }] });

    expect(requestFromDraft(withRecipe('0'))).toMatchObject({ ok: false, error: expect.stringContaining('Vaso') });
    expect(requestFromDraft(withRecipe('0.0001'))).toMatchObject({ ok: false });
    expect(requestFromDraft(withRecipe('0.5', 'piece'))).toMatchObject({ ok: false, error: expect.stringContaining('pieza completa') });
    expect(requestFromDraft({ ...base(), recipe: [...base().recipe, ...base().recipe] })).toMatchObject({ ok: false, error: expect.stringContaining('dos veces') });
    const draft = base();
    draft.groups[0]!.name = ' ';
    expect(requestFromDraft(draft)).toMatchObject({ ok: false, error: expect.stringContaining('nombre') });
    const strict = base();
    strict.groups[0]!.minSelections = '2';
    expect(requestFromDraft(strict)).toMatchObject({ ok: false, error: expect.stringContaining('pide elegir 2') });
  });

  it('takes an empty price as a free option and an empty editor as removing everything', () => {
    const draft = draftFromComposition(VIEW);
    draft.groups[0]!.options[0]!.price = '';
    expect(requestFromDraft(draft)).toMatchObject({ ok: true, request: { modifierGroups: [{ options: [{ priceCents: 0 }] }] } });
    expect(requestFromDraft({ sellable: false, recipe: [], groups: [] })).toEqual({ ok: true, request: { sellable: false, recipe: [], modifierGroups: [] } });
  });
});
