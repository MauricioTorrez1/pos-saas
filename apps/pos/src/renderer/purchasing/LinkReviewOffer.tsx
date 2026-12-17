import { useEffect, useState, type ReactElement } from 'react';

import type { CatalogLinkReviewApi } from '../../shared/catalog-link-review';
import { CompactNotice } from '../ui/CompactNotice';
import { ModalDialog } from '../ui/ModalDialog';
import { CatalogLinkReview } from './CatalogLinkReview';

interface LinkReviewOfferProps {
  readonly api: CatalogLinkReviewApi;
  /** Tells the register when the review takes the keyboard, so the keys of the sale wait. */
  readonly onOpenChange: (isOpen: boolean) => void;
}

/**
 * Offers once, after the upgrade, the review of the products that already existed when the supplier lists were imported
 * (E1-79, ADR 0113): a notice for the owner with how many products wait. «Revisar» opens the review and «Ahora no» closes
 * the notice; both mark it as offered, so it does not come back. The review stays in «Proveedores». When the count cannot
 * be read, nothing is offered: the review never stops a sale.
 *
 * @param props.api bridge of the review
 * @param props.onOpenChange called when the review opens or closes
 * @returns the notice and, while it is open, the review
 */
export function LinkReviewOffer({ api, onOpenChange }: LinkReviewOfferProps): ReactElement {
  const [candidateCount, setCandidateCount] = useState(0);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    api.linkReviewNotice().then(
      (notice) => setCandidateCount(notice.candidateCount),
      () => setCandidateCount(0),
    );
  }, [api]);

  const markOffered = (): void => {
    setCandidateCount(0);
    // If it cannot be remembered, the notice only shows again at the next sign-in.
    api.markLinkReviewOffered().catch(() => undefined);
  };
  const open = (): void => {
    markOffered();
    setIsOpen(true);
    onOpenChange(true);
  };
  const close = (): void => {
    setIsOpen(false);
    onOpenChange(false);
  };

  const plural = candidateCount === 1 ? '' : 's';
  return (
    <>
      {candidateCount > 0 && (
        <CompactNotice
          tone="info"
          label="Productos sin vincular"
          text={`${candidateCount} producto${plural} de tu catálogo tiene${candidateCount === 1 ? '' : 'n'} el código de una lista de proveedor y no está${candidateCount === 1 ? '' : 'n'} vinculado${plural}.`}
          details="Revísalos una vez: ves el costo de hoy contra el de la lista antes de vincular. Después la revisión queda en «Pedido a proveedor», «Proveedores»."
          action={{ label: 'Revisar', onClick: open }}
          secondaryAction={{ label: 'Ahora no', onClick: markOffered }}
        />
      )}
      {isOpen && (
        <ModalDialog titleId="link-review-title" className="cash order-dialog">
          <CatalogLinkReview api={api} titleId="link-review-title" onBack={close} />
        </ModalDialog>
      )}
    </>
  );
}
