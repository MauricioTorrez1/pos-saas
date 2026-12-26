'use client';

import { useState, useTransition, type KeyboardEvent } from 'react';
import { formatPrice } from '@/lib/catalog/decimal-text';
import { UNIT_LABELS } from '@/lib/catalog/types';
import type { PickedProduct } from '@/lib/promotions/rule-form';

interface ProductPickerProps {
  /** Searches the catalog on the server, as the catalog list does. */
  search: (query: string) => Promise<{ products: PickedProduct[]; error: string | null }>;
  /** Products already chosen; they show as added in the results. */
  chosen: readonly PickedProduct[];
  onPick: (product: PickedProduct) => void;
  /** Label of the search box. */
  label: string;
  id: string;
}

/** Finds products by name or code and adds them with one click; the catalog does the searching. */
export function ProductPicker({ search, chosen, onPick, label, id }: ProductPickerProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PickedProduct[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function run() {
    startTransition(async () => {
      const found = await search(query);
      setResults(found.products);
      setError(found.error);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter searches instead of submitting the whole rule.
    if (event.key === 'Enter') {
      event.preventDefault();
      run();
    }
  }

  return (
    <div className="stack">
      <div className="form__row form__row--tight">
        <div className="field">
          <label htmlFor={id}>{label}</label>
          <input id={id} type="search" value={query} placeholder="Nombre o código" onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} />
        </div>
        <button type="button" className="button button--quiet" onClick={run} disabled={pending || query.trim().length === 0}>
          {pending ? 'Buscando…' : 'Buscar'}
        </button>
      </div>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      {results !== null && results.length === 0 && !error && <p className="field__hint">Ningún producto activo coincide con «{query}».</p>}
      {results !== null && results.length > 0 && (
        <ul className="stack" aria-label="Resultados de la búsqueda">
          {results.map((product) => {
            const added = chosen.some((candidate) => candidate.id === product.id);
            return (
              <li key={product.id} className="form__row form__row--tight">
                <span>
                  {product.name} · {formatPrice(product.unitPrice)} por {UNIT_LABELS[product.unit].toLowerCase()}
                </span>
                <button type="button" className="button button--quiet" onClick={() => onPick(product)} disabled={added} aria-label={`Agregar ${product.name}`}>
                  {added ? 'Agregado' : 'Agregar'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
