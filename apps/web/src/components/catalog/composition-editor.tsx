'use client';

import { useState, useTransition, type ReactElement } from 'react';
import type { CompositionSaveState, IngredientChoice } from '@/app/catalog/composition-actions';
import { COMPOSITION_LIMITS, type CompositionDraft, type GroupDraft, type IngredientDraft, type OptionDraft } from '@/lib/catalog/composition';
import { UNIT_LABELS, type UnitCode } from '@/lib/catalog/types';
import { uuidv7 } from '@/lib/uuid7';

interface CompositionEditorProps {
  /** The base unit of the product: only a product sold by the piece takes a recipe or options (ADR 0152). */
  unit: UnitCode;
  initial: CompositionDraft;
  /** Only the owner saves, because the options carry prices. */
  canEdit: boolean;
  save: (draft: CompositionDraft) => Promise<CompositionSaveState>;
  findIngredients: (query: string) => Promise<IngredientChoice[]>;
}

/**
 * Edits what a product is made of (F4-13, F4-14, ADR 0152): whether the register rings it up, its recipe of ingredients,
 * and its groups of options with their prices and ingredients. Everything is saved at once.
 *
 * @param props.unit the base unit of the product
 * @param props.initial what the core has now
 * @param props.canEdit whether the person may save
 * @param props.save saves the whole draft
 * @param props.findIngredients finds the products that can be an ingredient
 * @returns the editor
 */
export function CompositionEditor({ unit, initial, canEdit, save, findIngredients }: CompositionEditorProps): ReactElement {
  const [draft, setDraft] = useState(initial);
  const [state, setState] = useState<CompositionSaveState>({ error: null, saved: false });
  const [pending, startTransition] = useTransition();
  const byPiece = unit === 'piece';

  const change = (next: (current: CompositionDraft) => CompositionDraft) => {
    setDraft(next);
    setState({ error: null, saved: false });
  };
  const changeGroup = (groupId: string, next: (group: GroupDraft) => GroupDraft) =>
    change((current) => ({ ...current, groups: current.groups.map((group) => (group.id === groupId ? next(group) : group)) }));
  const changeOption = (groupId: string, optionId: string, next: (option: OptionDraft) => OptionDraft) =>
    changeGroup(groupId, (group) => ({ ...group, options: group.options.map((option) => (option.id === optionId ? next(option) : option)) }));

  const submit = () => {
    startTransition(async () => {
      setState(await save(draft));
    });
  };

  return (
    <div className="stack composition">
      <label className="field field--check">
        <input
          type="checkbox"
          checked={draft.sellable}
          disabled={!canEdit}
          onChange={(event) => {
            const sellable = event.target.checked;
            change((current) => ({ ...current, sellable }));
          }}
        />
        Se vende en caja
        <span className="field__hint">Quítalo a un ingrediente que solo se usa en recetas, como la harina: la caja deja de ofrecerlo.</span>
      </label>

      {!byPiece && <p className="field__hint">Solo un producto que se vende por pieza lleva receta o extras.</p>}

      {byPiece && (
        <>
          <fieldset className="fieldset">
            <legend>Receta (por pieza)</legend>
            <p className="field__hint">Al venderlo, la caja descuenta estos ingredientes y no el producto.</p>
            <IngredientRows
              items={draft.recipe}
              canEdit={canEdit}
              label="receta"
              onChange={(recipe) => change((current) => ({ ...current, recipe }))}
              findIngredients={findIngredients}
            />
          </fieldset>

          <fieldset className="fieldset">
            <legend>Extras</legend>
            {draft.groups.map((group) => (
              <div key={group.id} className="composition__group stack" role="group" aria-label={`Grupo ${group.name || 'nuevo'}`}>
                <div className="form__row form__row--tight">
                  <div className="field">
                    <label htmlFor={`group-${group.id}`}>Nombre del grupo</label>
                    <input id={`group-${group.id}`} value={group.name} disabled={!canEdit} maxLength={60} onChange={(event) => changeGroup(group.id, (current) => ({ ...current, name: event.target.value }))} />
                  </div>
                  <div className="field field--narrow">
                    <label htmlFor={`min-${group.id}`}>Mínimo</label>
                    <input id={`min-${group.id}`} inputMode="numeric" value={group.minSelections} disabled={!canEdit} onChange={(event) => changeGroup(group.id, (current) => ({ ...current, minSelections: event.target.value }))} />
                  </div>
                  <div className="field field--narrow">
                    <label htmlFor={`max-${group.id}`}>Máximo</label>
                    <input id={`max-${group.id}`} inputMode="numeric" value={group.maxSelections} disabled={!canEdit} onChange={(event) => changeGroup(group.id, (current) => ({ ...current, maxSelections: event.target.value }))} />
                  </div>
                  {canEdit && (
                    <button type="button" className="button button--quiet" onClick={() => change((current) => ({ ...current, groups: current.groups.filter((candidate) => candidate.id !== group.id) }))}>
                      Quitar grupo
                    </button>
                  )}
                </div>
                {group.options.map((option) => (
                  <div key={option.id} className="composition__option stack">
                    <div className="form__row form__row--tight">
                      <div className="field">
                        <label htmlFor={`option-${option.id}`}>Opción</label>
                        <input id={`option-${option.id}`} value={option.name} disabled={!canEdit} maxLength={60} onChange={(event) => changeOption(group.id, option.id, (current) => ({ ...current, name: event.target.value }))} />
                      </div>
                      <div className="field field--narrow">
                        <label htmlFor={`price-${option.id}`}>Precio extra (pesos)</label>
                        <input id={`price-${option.id}`} inputMode="decimal" value={option.price} disabled={!canEdit} onChange={(event) => changeOption(group.id, option.id, (current) => ({ ...current, price: event.target.value }))} />
                      </div>
                      {canEdit && (
                        <button type="button" className="button button--quiet" onClick={() => changeGroup(group.id, (current) => ({ ...current, options: current.options.filter((candidate) => candidate.id !== option.id) }))}>
                          Quitar opción
                        </button>
                      )}
                    </div>
                    <IngredientRows
                      items={option.ingredients}
                      canEdit={canEdit}
                      label={option.name || 'la opción'}
                      onChange={(ingredients) => changeOption(group.id, option.id, (current) => ({ ...current, ingredients }))}
                      findIngredients={findIngredients}
                    />
                  </div>
                ))}
                {canEdit && group.options.length < COMPOSITION_LIMITS.options && (
                  <button type="button" className="button button--quiet" onClick={() => changeGroup(group.id, (current) => ({ ...current, options: [...current.options, { id: uuidv7(), name: '', price: '0', ingredients: [] }] }))}>
                    Agregar opción
                  </button>
                )}
              </div>
            ))}
            {canEdit && draft.groups.length < COMPOSITION_LIMITS.groups && (
              <button
                type="button"
                className="button"
                onClick={() => change((current) => ({ ...current, groups: [...current.groups, { id: uuidv7(), name: '', minSelections: '0', maxSelections: '1', options: [{ id: uuidv7(), name: '', price: '0', ingredients: [] }] }] }))}
              >
                Agregar grupo de extras
              </button>
            )}
          </fieldset>
        </>
      )}

      {canEdit && (
        <div className="form__actions">
          <button type="button" className="button button--primary" onClick={submit} disabled={pending}>
            {pending ? 'Guardando…' : 'Guardar receta y extras'}
          </button>
        </div>
      )}
      {state.error && (
        <p className="field__error" role="alert">
          {state.error}
        </p>
      )}
      {state.saved && (
        <p className="notice notice--ok" role="status">
          Receta y extras guardados. Las cajas los reciben en su siguiente sincronización.
        </p>
      )}
    </div>
  );
}

interface IngredientRowsProps {
  items: IngredientDraft[];
  canEdit: boolean;
  /** What the rows belong to, for the labels: «receta», «Nutella». */
  label: string;
  onChange: (items: IngredientDraft[]) => void;
  findIngredients: (query: string) => Promise<IngredientChoice[]>;
}

/** The ingredients of a recipe or of an option, with a search to add one. */
function IngredientRows({ items, canEdit, label, onChange, findIngredients }: IngredientRowsProps): ReactElement {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<IngredientChoice[]>([]);
  const [searching, startSearch] = useTransition();

  const search = (text: string) => {
    setQuery(text);
    startSearch(async () => {
      setFound(await findIngredients(text));
    });
  };

  return (
    <div className="stack composition__ingredients">
      {items.length > 0 && (
        <ul className="composition__list" aria-label={`Ingredientes de ${label}`}>
          {items.map((item) => (
            <li key={item.ingredientId} className="form__row form__row--tight">
              <span>{item.name}</span>
              <input
                aria-label={`Cantidad de ${item.name}`}
                inputMode="decimal"
                value={item.quantity}
                disabled={!canEdit}
                onChange={(event) => onChange(items.map((candidate) => (candidate.ingredientId === item.ingredientId ? { ...candidate, quantity: event.target.value } : candidate)))}
              />
              <span>{UNIT_LABELS[item.unit]?.toLowerCase() ?? item.unit}</span>
              {canEdit && (
                <button type="button" className="button button--quiet" onClick={() => onChange(items.filter((candidate) => candidate.ingredientId !== item.ingredientId))}>
                  Quitar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && items.length < COMPOSITION_LIMITS.ingredients && (
        <div className="field">
          <input aria-label={`Buscar ingrediente para ${label}`} placeholder="Buscar ingrediente…" value={query} onChange={(event) => search(event.target.value)} />
          {query.trim().length >= 2 && !searching && found.length === 0 && <span className="field__hint">Sin resultados.</span>}
          {found.length > 0 && (
            <ul className="composition__found">
              {found
                .filter((choice) => !items.some((item) => item.ingredientId === choice.id))
                .map((choice) => (
                  <li key={choice.id}>
                    <button
                      type="button"
                      className="button button--quiet"
                      onClick={() => {
                        onChange([...items, { ingredientId: choice.id, name: choice.name, unit: choice.unit, quantity: choice.unit === 'piece' ? '1' : '' }]);
                        setQuery('');
                        setFound([]);
                      }}
                    >
                      Agregar {choice.name} ({UNIT_LABELS[choice.unit]?.toLowerCase() ?? choice.unit})
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
