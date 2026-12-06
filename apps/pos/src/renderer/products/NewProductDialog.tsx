import { useEffect, useRef, useState, type ReactElement } from 'react';

import type { PosApi } from '../../shared/pos-api';
import type { CreateProductResult, ProductAdminApi, ProductDetail } from '../../shared/product-admin';
import type { CatalogItem, SupplierCatalogApi } from '../../shared/supplier-catalog';
import { Field, Message, useAction } from '../ui/form-parts';
import { ModalDialog } from '../ui/ModalDialog';
import { useWindowKeys } from '../ui/use-window-keys';
import { CatalogMatchDialog } from './CatalogMatchDialog';
import { formPatchForCatalogItem, listDateText } from './catalog-match';
import { ProductFields } from './ProductFields';
import { readNewProductForm, taxRateOfKey, type ProductFormProblems, type ProductFormValues } from './product-form';

/** What to tell the person for each way adding a product can be refused. The `created` case is not here: it closes the dialog. */
function describeRefusal(result: Exclude<CreateProductResult, { status: 'created' }>): string {
  switch (result.status) {
    case 'duplicate_code':
      return `El código ${result.code} ya lo usa «${result.productName}». Quítalo de la lista o corrige ese producto.`;
    case 'authorization_required':
      return 'Pídele al dueño que escriba su PIN.';
    case 'wrong_pin':
      return `PIN del dueño incorrecto. Quedan ${result.attemptsLeft} intentos. Quedó anotado en la bitácora.`;
    case 'locked':
      return 'Demasiados intentos con el PIN del dueño. Espera unos minutos. Quedó anotado en la bitácora.';
    case 'catalog_item_gone':
      return 'La lista de ese proveedor cambió y ya no se puede vincular. Quita el vínculo y guarda, o vuelve a escanear el código.';
  }
}

/** A code of the new product that the price lists have, waiting for the owner's answer. */
interface CatalogOffer {
  readonly code: string;
  readonly items: readonly CatalogItem[];
}

interface NewProductDialogProps {
  readonly posApi: PosApi;
  readonly productApi: ProductAdminApi;
  /** The owner needs no PIN, and a cashier has to type the one of an owner. */
  readonly isOwner: boolean;
  /** What the boxes hold when the dialog opens, such as the code that was just scanned. */
  readonly initialValues: ProductFormValues;
  /** Called after the product was created, with the product as it is now. */
  readonly onCreated: (product: ProductDetail) => void;
  readonly onCancel: () => void;
  /** The price lists of the suppliers, to offer linking a code they have (E1-66). Only the owner gets them. */
  readonly catalogApi?: Pick<SupplierCatalogApi, 'findCodeMatches'>;
}

/**
 * Adds a product that is not in the catalog (E1-42), such as something a customer brings that the import from Eleventa did
 * not have. The form checks what it can, and the main process checks it again. F2 saves and Esc cancels, like every dialog
 * of the register. A cashier has to type the PIN of the owner, and every refused attempt stays in the audit log.
 *
 * @param props.posApi bridge to the main process, to look for codes that are already taken
 * @param props.productApi bridge that adds the product
 * @param props.isOwner whether the person at the register is the owner
 * @param props.initialValues what the boxes hold at the start
 * @param props.onCreated called once the product is saved
 * @param props.onCancel called when the person gives up
 * @param props.catalogApi the price lists, to offer linking a code they have
 * @returns the dialog
 */
export function NewProductDialog({ posApi, productApi, isOwner, initialValues, onCreated, onCancel, catalogApi }: NewProductDialogProps): ReactElement {
  const [values, setValues] = useState<ProductFormValues>(initialValues);
  const [problems, setProblems] = useState<ProductFormProblems>({});
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();
  const [offer, setOffer] = useState<CatalogOffer | null>(null);
  const [link, setLink] = useState<CatalogItem | null>(null);
  // The cost box keeps what it shows, so it starts again when a link fills the cost.
  const [fieldsKey, setFieldsKey] = useState(0);
  const askedCodes = useRef(new Set<string>());

  // Each code of the product is looked up once in the lists, the scanned one too, until one is linked (E1-66).
  useEffect(() => {
    if (catalogApi === undefined || link !== null || offer !== null) {
      return;
    }
    const code = values.barcodes.find((candidate) => !askedCodes.current.has(candidate));
    if (code === undefined) {
      return;
    }
    askedCodes.current.add(code);
    catalogApi
      .findCodeMatches(code)
      .then((items) => {
        if (items.length > 0) {
          setOffer({ code, items });
        }
      })
      // The offer is a help: when the lists cannot be read, the product is still added by hand.
      .catch(() => undefined);
  }, [catalogApi, values.barcodes, link, offer]);


  const change = (patch: Partial<ProductFormValues>): void => {
    setValues((previous) => ({ ...previous, ...patch }));
    setProblems((previous) => withoutBoxes(previous, patch));
    setMessage(null);
  };

  const findCodeOwner = async (code: string): Promise<string | null> => (await posApi.findProductByCode(code))?.name ?? null;

  const acceptOffer = (item: CatalogItem): void => {
    change(formPatchForCatalogItem(values, item));
    setLink(item);
    setOffer(null);
    setFieldsKey((key) => key + 1);
  };

  const save = (): void => {
    const reading = readNewProductForm(values);
    if (!reading.ok) {
      setProblems(reading.problems);
      setMessage('Revisa lo marcado en rojo.');
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await productApi.createProduct({
        ...reading.request,
        ...(isOwner ? {} : { ownerPin: pin }),
        ...(link === null ? {} : { catalogItemId: link.id }),
      });
      if (result.status === 'created') {
        onCreated(result.product);
        return;
      }
      setPin('');
      setMessage(describeRefusal(result));
    });
  };

  useWindowKeys({ F2: save, Escape: onCancel }, isBusy || offer !== null);

  return (
    <ModalDialog titleId="new-product-title" className="cash">
      <h2 id="new-product-title">Producto nuevo</h2>
      <p>Da de alta lo que no está en el catálogo. Queda guardado con tu nombre y se puede vender de inmediato, aunque no haya internet.</p>
      <ProductFields key={fieldsKey} values={values} problems={problems} onChange={change} findCodeOwner={findCodeOwner} />
      {link !== null && (
        <p className="catalog-link">
          Vinculado con «{link.description}» de {link.supplierName} (código {link.supplierCode}, lista del {listDateText(link.listDate)}).{' '}
          <button type="button" className="button" tabIndex={-1} onClick={() => setLink(null)}>
            Quitar vínculo
          </button>
        </p>
      )}
      {!isOwner && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} />}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onCancel}>
          Cancelar <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy} onClick={save}>
          Guardar producto <kbd>F2</kbd>
        </button>
      </div>
      {offer !== null && (
        <CatalogMatchDialog code={offer.code} items={offer.items} taxRate={taxRateOfKey(values.taxKey)} onLink={acceptOffer} onDecline={() => setOffer(null)} />
      )}
    </ModalDialog>
  );
}

/** Clears the problem of every box the person just touched. Changing the unit also clears the stock, which depends on it. */
function withoutBoxes(problems: ProductFormProblems, patch: Partial<ProductFormValues>): ProductFormProblems {
  const kept: { -readonly [Box in keyof ProductFormProblems]: ProductFormProblems[Box] } = { ...problems };
  for (const box of Object.keys(patch)) {
    delete kept[(box === 'unit' ? 'stock' : box) as keyof ProductFormProblems];
  }
  return kept;
}
