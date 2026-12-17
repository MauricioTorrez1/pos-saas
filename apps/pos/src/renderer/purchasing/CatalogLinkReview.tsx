import type { TaxRate } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import { onlyItemOf, takesListCostByDefault, type ApplyLinksResult, type CatalogLinkReviewApi, type LinkCandidate, type LinkDecision } from '../../shared/catalog-link-review';
import { costWithTaxE6 } from '../../shared/pricing';
import { formatUnitCost } from '../../shared/product-admin';
import { milliText, percentText, shareBp, type CatalogItem } from '../../shared/supplier-catalog';
import { listDateText } from '../products/catalog-match';
import { unitLabel } from '../sale/format';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Message, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';

/** What the owner chose for one product: the item, if any yet, and whether its cost replaces the product's. */
interface Choice {
  readonly itemId: string | null;
  readonly takeCost: boolean;
}

/** A cost before VAT with the VAT of the product, in millionths of a peso, the same figure the question of E1-66 shows. */
function withVatE6(costE6: number, taxRate: TaxRate): number {
  return costWithTaxE6(costE6, taxRate);
}

/** «+$12.50 (+6.3 %)» or «−$3.00 (−1.2 %)»: how much more the list costs than today, both with VAT. */
function differenceText(listE6: number, currentE6: number | null): string {
  if (currentE6 === null) {
    return 'Hoy no tiene costo';
  }
  const difference = listE6 - currentE6;
  if (difference === 0) {
    return 'Igual';
  }
  const share = shareBp(difference, currentE6);
  const sign = difference > 0 ? '+' : '−';
  return `${sign}${formatUnitCost(Math.abs(difference))}${share === null ? '' : ` (${sign}${percentText(Math.abs(share))})`}`;
}

function itemLabel(item: CatalogItem): string {
  const pack = item.piecesPerUnitMilli === 1000 ? '' : ` · ${item.purchaseUnit ?? 'presentación'} de ${milliText(item.piecesPerUnitMilli)}`;
  return `«${item.description}» · ${item.supplierName} (código ${item.supplierCode}, lista del ${listDateText(item.listDate)})${pack}`;
}

function describeApplied(result: ApplyLinksResult): string {
  const linked = `${result.linkedCount} producto${result.linkedCount === 1 ? '' : 's'} vinculado${result.linkedCount === 1 ? '' : 's'}`;
  const costs = result.costChangedCount === 0 ? 'ningún costo cambió' : `cambió el costo de ${result.costChangedCount}`;
  const gone = result.goneCount === 0 ? '' : ` ${result.goneCount} ya no se pudo vincular porque la lista o el producto cambió; ya no aparece${result.goneCount === 1 ? '' : 'n'} aquí.`;
  return `Listo: ${linked}, ${costs}. Quedó anotado en la bitácora con tu nombre.${gone}`;
}

interface CatalogLinkReviewProps {
  readonly api: CatalogLinkReviewApi;
  /** The id of the heading, which labels the dialog the screen is in. */
  readonly titleId: string;
  readonly onBack: () => void;
}

/**
 * The review of the products that already exist against the supplier price lists (E1-79, ADR 0113): every product for sale
 * whose code a list has without being linked to it, with its cost today and the cost of the list, both with VAT. The owner
 * links or declines each one, or links every one that has a single list with «Vincular todos» after a confirmation that says
 * how many costs change. A product whose code is in several lists waits until the owner chooses one, and one that already
 * has a supplier keeps its cost unless the owner checks «Usar el costo de la lista».
 *
 * @param props.api bridge of the review
 * @param props.titleId the id for the heading
 * @param props.onBack called to leave the screen
 * @returns the screen, to put inside a dialog
 */
export function CatalogLinkReview({ api, titleId, onBack }: CatalogLinkReviewProps): ReactElement {
  const [candidates, setCandidates] = useState<readonly LinkCandidate[] | null>(null);
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const [note, setNote] = useState<string | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const { isBusy, message, run } = useAction();

  const load = async (): Promise<void> => {
    const found = await api.listLinkCandidates();
    setCandidates(found);
    setChoices(new Map(found.map((candidate) => [candidate.productId, { itemId: onlyItemOf(candidate)?.id ?? null, takeCost: takesListCostByDefault(candidate) }])));
  };

  // The products are read once, when the screen opens, and again after each change.
  useEffect(() => {
    run(load);
  }, []);

  const choose = (productId: string, patch: Partial<Choice>): void => {
    setChoices((previous) => {
      const next = new Map(previous);
      const current = previous.get(productId) ?? { itemId: null, takeCost: false };
      next.set(productId, { ...current, ...patch });
      return next;
    });
  };

  const decisionOf = (candidate: LinkCandidate): LinkDecision | null => {
    const choice = choices.get(candidate.productId);
    return choice?.itemId == null ? null : { productId: candidate.productId, itemId: choice.itemId, takeCost: choice.takeCost };
  };

  const ready = (candidates ?? []).flatMap((candidate) => {
    const decision = decisionOf(candidate);
    return decision === null ? [] : [{ candidate, decision }];
  });
  const waitingCount = (candidates?.length ?? 0) - ready.length;
  const costChangeCount = ready.filter(({ candidate, decision }) => {
    const item = candidate.items.find((option) => option.id === decision.itemId);
    return decision.takeCost && item !== undefined && item.baseUnitCostE6 !== candidate.currentCostE6;
  }).length;

  const apply = (decisions: readonly LinkDecision[]): void => {
    setIsConfirming(false);
    run(async () => {
      const result = await api.applyLinks({ decisions });
      setNote(describeApplied(result));
      await load();
    });
  };

  const decline = (candidate: LinkCandidate): void =>
    run(async () => {
      await api.dismissLinkCandidates({ productId: candidate.productId, itemIds: candidate.items.map((item) => item.id) });
      setNote(`«${candidate.productName}» se queda sin vincular con esa lista y no se vuelve a proponer.`);
      await load();
    });

  const askLinkAll = ready.length === 0 ? undefined : (): void => setIsConfirming(true);
  useWindowKeys({ F2: askLinkAll, Escape: onBack }, isBusy || isConfirming);

  return (
    <>
      <h2 id={titleId}>Vincular productos con las listas</h2>
      <p>
        Estos productos de tu catálogo tienen un código igual al de un artículo de la lista de un proveedor, pero no están vinculados. Revisa el costo antes de
        vincular: los costos van con IVA y por unidad del producto.
      </p>
      {note !== null && (
        <p className="notice notice-info" role="status">
          {note}
        </p>
      )}
      <Message text={message} />
      {candidates !== null && candidates.length === 0 && <p>No hay productos por vincular: los que tienen el código de una lista ya están vinculados.</p>}
      {candidates !== null && candidates.length > 0 && (
        <>
          <p aria-label="Resumen de la revisión">
            {ready.length} listo{ready.length === 1 ? '' : 's'} para vincular
            {waitingCount > 0 && ` · ${waitingCount} con varias listas: elige una`}
          </p>
          <table className="order-lines link-review" aria-label="Productos por vincular">
            <thead>
              <tr>
                <th scope="col">Producto</th>
                <th scope="col">Costo hoy</th>
                <th scope="col">Artículo de la lista</th>
                <th scope="col">Costo de la lista</th>
                <th scope="col">Diferencia</th>
                <th scope="col"></th>
              </tr>
            </thead>
            <tbody>
              {candidates.map((candidate) => (
                <CandidateRow
                  key={candidate.productId}
                  candidate={candidate}
                  choice={choices.get(candidate.productId) ?? { itemId: null, takeCost: false }}
                  isBusy={isBusy}
                  onChoose={(patch) => choose(candidate.productId, patch)}
                  onLink={(decision) => apply([decision])}
                  onDecline={() => decline(candidate)}
                />
              ))}
            </tbody>
          </table>
        </>
      )}
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        {askLinkAll !== undefined && (
          <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy} onClick={askLinkAll}>
            Vincular todos <kbd>F2</kbd>
          </button>
        )}
      </div>
      {isConfirming && (
        <ConfirmDialog
          title={`¿Vincular ${ready.length} producto${ready.length === 1 ? '' : 's'}?`}
          confirmLabel="Sí, vincular"
          onConfirm={() => apply(ready.map(({ decision }) => decision))}
          onCancel={() => setIsConfirming(false)}
        >
          <p>
            {costChangeCount === 0
              ? 'Ningún costo cambia: solo quedan ligados a su proveedor.'
              : `A ${costChangeCount} se le${costChangeCount === 1 ? '' : 's'} pone el costo de la lista, como se ve en la tabla.`}
            {waitingCount > 0 && ` ${waitingCount} con varias listas se quedan aquí hasta que elijas una.`} Queda anotado en la bitácora.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

interface CandidateRowProps {
  readonly candidate: LinkCandidate;
  readonly choice: Choice;
  readonly isBusy: boolean;
  readonly onChoose: (patch: Partial<Choice>) => void;
  readonly onLink: (decision: LinkDecision) => void;
  readonly onDecline: () => void;
}

/** One product of the review, with its list or the lists to choose from. */
function CandidateRow({ candidate, choice, isBusy, onChoose, onLink, onDecline }: CandidateRowProps): ReactElement {
  const currentE6 = candidate.currentCostE6 === null ? null : withVatE6(candidate.currentCostE6, candidate.taxRate);
  const chosen = candidate.items.find((item) => item.id === choice.itemId) ?? null;
  const chosenE6 = chosen === null ? null : withVatE6(chosen.baseUnitCostE6, candidate.taxRate);
  const isSingle = candidate.items.length === 1;
  return (
    <tr aria-label={candidate.productName}>
      <td>
        <strong>{candidate.productName}</strong>
        <br />
        <small>
          Código {candidate.matchedCodes.join(', ')} · por {unitLabel(candidate.unit)}
          {candidate.linkedSuppliers.length > 0 && ` · ya tiene proveedor: ${candidate.linkedSuppliers.join(', ')}`}
        </small>
      </td>
      <td>{currentE6 === null ? 'Sin costo' : formatUnitCost(currentE6)}</td>
      <td>
        {isSingle && chosen !== null ? (
          itemLabel(chosen)
        ) : (
          <ul className="catalog-matches" aria-label={`Listas con el código de ${candidate.productName}`}>
            {candidate.items.map((item) => (
              <li key={item.id}>
                <label>
                  <input type="radio" name={`link-${candidate.productId}`} checked={item.id === choice.itemId} onChange={() => onChoose({ itemId: item.id })} />
                  {itemLabel(item)} · {formatUnitCost(withVatE6(item.baseUnitCostE6, candidate.taxRate))}
                </label>
              </li>
            ))}
          </ul>
        )}
      </td>
      <td>{chosenE6 === null ? 'Elige una lista' : formatUnitCost(chosenE6)}</td>
      <td>{chosenE6 === null ? '' : differenceText(chosenE6, currentE6)}</td>
      <td>
        <label className="payment-check">
          <input type="checkbox" checked={choice.takeCost} onChange={(event) => onChoose({ takeCost: event.target.checked })} />
          <span>Usar el costo de la lista</span>
        </label>
        <div className="link-review-actions">
          <button
            type="button"
            className="button button-primary"
            tabIndex={-1}
            disabled={isBusy || chosen === null}
            onClick={() => chosen !== null && onLink({ productId: candidate.productId, itemId: chosen.id, takeCost: choice.takeCost })}
          >
            Vincular
          </button>
          <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={onDecline}>
            No vincular
          </button>
        </div>
      </td>
    </tr>
  );
}
