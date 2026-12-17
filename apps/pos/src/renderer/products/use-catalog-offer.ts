import { useCallback, useEffect, useRef, useState } from 'react';

import type { CatalogItem, SupplierCatalogApi } from '../../shared/supplier-catalog';

/** A code of the product that the price lists have, waiting for the owner's answer. */
export interface CatalogOffer {
  readonly code: string;
  readonly items: readonly CatalogItem[];
}

export interface CatalogOfferState {
  /** The code to ask about, or null while there is nothing to ask. */
  readonly offer: CatalogOffer | null;
  /** Closes the question, after «Sí» or «No». That code is not asked about again. */
  readonly close: () => void;
  /** Codes not to ask about, such as the ones a product already had when the panel opened. */
  readonly skip: (codes: readonly string[]) => void;
}

/**
 * Looks up each code of a product once in the price lists of the suppliers and offers the first one that a list has, so
 * the owner can link the product to it (E1-66 for a new product, E1-79 in the panel F10). Codes are looked up in the order
 * of the list, one at a time, until one matches; the rest wait for the answer. When the lists cannot be read, nothing is
 * offered and the product is still saved by hand.
 *
 * @param catalogApi the lists, which only the owner gets; without it nothing is offered
 * @param codes every code the product has in the form now
 * @param isPaused true while nothing should be asked, such as once a link was chosen
 * @returns the offer and how to close it
 */
export function useCatalogOffer(catalogApi: Pick<SupplierCatalogApi, 'findCodeMatches'> | undefined, codes: readonly string[], isPaused: boolean): CatalogOfferState {
  const [offer, setOffer] = useState<CatalogOffer | null>(null);
  const askedCodes = useRef(new Set<string>());

  useEffect(() => {
    if (catalogApi === undefined || isPaused || offer !== null) {
      return;
    }
    const pending = codes.filter((code) => !askedCodes.current.has(code));
    if (pending.length === 0) {
      return;
    }
    let isCurrent = true;
    const lookUp = async (): Promise<void> => {
      for (const code of pending) {
        askedCodes.current.add(code);
        const items = await catalogApi.findCodeMatches(code).catch((): CatalogItem[] => []);
        if (!isCurrent) {
          // The codes changed meanwhile: this one is asked again with them.
          askedCodes.current.delete(code);
          return;
        }
        if (items.length > 0) {
          setOffer({ code, items });
          return;
        }
      }
    };
    void lookUp();
    return () => {
      isCurrent = false;
    };
  }, [catalogApi, codes, isPaused, offer]);

  const close = useCallback(() => setOffer(null), []);
  const skip = useCallback((known: readonly string[]) => {
    for (const code of known) {
      askedCodes.current.add(code);
    }
  }, []);

  return { offer, close, skip };
}
